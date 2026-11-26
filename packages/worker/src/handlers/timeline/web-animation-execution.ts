// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The `timeline` queue's processor (inner#1711 design §3.5, §5.2, §5.3, §6; #1490 design §5.2, §6).
 *
 * A create or a modification runs on the creation container: a modification names the package its base result was
 * made from, with that result's frame and length, and the runner starts from it. An export runs its render job
 * (`web-animation-export.ts`).
 *
 * A pickup takes the row with a new attempt and fence (claim from queued, retry from running). The deadline is the one
 * acceptance set, except that a row which waited for a running slot counts its two hours from the claim (inner#1968).
 * The container job is fixed once, in the row's steps, before its first submission, so every
 * attempt submits the same job; each pickup reads the job before deciding to submit it. The job is submitted naming
 * this execution's own queue job as its waiter (#1532 design 4.8). While the job runs the pickup sleeps until its
 * final check; the job's completion messages wake it sooner. At its deadline the Durable Object stops the job itself
 * and drains its model calls for at most twice the job's own `callTimeoutMs`; the task's own end
 * (`webAnimationEndsAt`) lies the report grace past that, so its last read lands after the drained report. A report
 * that has ended settles the row by its own state whenever it is read; a job still going at or past that end ends a
 * running row as expired and a cancelling one as cancelled (#1532 design 4.8 settle table). The task sends a cancel
 * only after a call about a running row still failed (a submit answered 503 started no container and sends none): the
 * row is failed first, then the job is asked once to stop.
 *
 * The job carries provider's plan of where its model calls go (`messagesPlan`, inner#1743), and each call in the
 * report names the upstream that served it and the `Cost` provider's relay read. A terminal report, or the last report
 * of a job still going at the container path's end, settles: the source version (for a done report whose Manifest
 * matches the accepted input), one usage row per priced model call under `timeline:<executionId>:<seq>` and one for
 * the container, then the `billed_at` gate decides whether this writer charges, then the lookups of pending costs are
 * queued, then the terminal transition. The job lock is re-checked before each of those four writes, and the terminal
 * transition also needs this attempt's fence, so a writer that lost the job changes nothing more.
 *
 * An execution accepted on the payer's own OpenRouter key (inner#1953) holds that key row's id, never the key: the job's
 * plan is made on the keys read by the id, its model calls are recorded under the row at no credits and their lookups
 * queued uncharged with it, while the container runs on ours and is charged. A row replaced or deleted before the job
 * is fixed or submitted fails the execution as `account_key_missing`; our key is never used instead. Every submit, on
 * either keys, carries them sealed to the ingest Worker's public key, which only the Worker opens, into the job
 * object's memory; the Worker holds no key of its own.
 */

import { DelayedError, type Job } from "bullmq";
import {
  env,
  getMiniToolsConfig,
  getStorageAdapter,
  getTimelineConfig,
  getWorkerConfig,
  logger,
  ObjectMissing,
  ObjectTooLarge,
  webAnimationEndsAt,
} from "@breatic/core";
import { accountKeyFailureIn, costSchema, NoUpstreamAvailable, type Cost, type KeySet } from "@breatic/provider";
import {
  cancelWebAnimationJob,
  containerCostUsd,
  createUsageRecorder,
  handOffLookups,
  keysById,
  provider,
  timelineOperationKey,
  webAnimationSourceRepo,
  type AwaitedLookup,
  timelineExecutionRepo,
  type TimelineExecutionEvent,
  type TimelineExecutionJobData,
} from "@breatic/domain";
import { t, type TimelineExecution } from "@breatic/shared";
import {
  executionInputOf,
  WEB_ANIMATION_MANIFEST_MAX_BYTES,
  WebAnimationManifestSchema,
  matchWebAnimationManifest,
  sealModelKeys,
  webAnimationDurationFrames,
  type WebAnimationExecutionInput,
  type WebAnimationManifest,
} from "@breatic/shared/space-content";
import {
  WEB_ANIMATION_CONTAINER_CLASS,
  WebAnimationJobError,
  webAnimationJobRequestSchema,
  type WebAnimationJobAnswer,
  type WebAnimationJobReport,
  type WebAnimationJobRequest,
} from "@breatic/shared/web-animation-job";
import { resumeAtFor } from "@worker/handlers/final-check.js";
import { StillRunning } from "@worker/handlers/still-running.js";
import { move } from "@worker/handlers/timeline/timeline-transition.js";
import { runExport } from "@worker/handlers/timeline/web-animation-export.js";
import { chargeExecution, ended, owns, storedStep, take, type Ended, type Held } from "@worker/handlers/timeline/web-animation-pickup.js";
import { readWebAnimationJob, submitWebAnimationJob } from "@worker/handlers/timeline/web-animation-ingest.js";

/**
 * The job as the row keeps it: everything but the waiter, the sealed keys and the message retention, which each
 * submission adds, so no key is ever written to the row.
 */
const storedRequestSchema = webAnimationJobRequestSchema.omit({ waiter: true, sealedKeys: true, retentionMs: true });

/** The job as the row keeps it. */
type StoredRequest = Omit<WebAnimationJobRequest, "waiter" | "sealedKeys" | "retentionMs">;

/** The step that fixes an execution's container job, written before its first submission. */
interface JobStep {
  kind: "container_job";
  /** The job as it is submitted; its `deadlineAt` is the execution's deadline when the job was fixed, in epoch ms. */
  request: StoredRequest;
}

/** One pickup's view of the execution it holds. */
interface Pickup extends Held {
  /** The queue job, whose id the job's completion messages wake. */
  job: Pick<Job<TimelineExecutionJobData>, "extendLock" | "id">;
  step: JobStep;
  /** When the job's last report is due (`webAnimationEndsAt`, from the stored job's own deadline and call limit). */
  endsAt: number;
  /** The account key row its model calls run on, or null on ours (inner#1953). */
  llmKeyId: string | null;
}

/** One file a report says the job wrote. */
type JobOutput = WebAnimationJobReport["outputs"][number];

/** A done report's outputs and Manifest, checked against the accepted job. */
interface ValidResult {
  manifest: WebAnimationManifest;
  pkg: JobOutput;
  man: JobOutput;
}

/** How a settled run ends: a terminal event, or the result a done report's Manifest makes. */
type RunEnd = TimelineExecutionEvent | ({ type: "result" } & ValidResult);

/** One call a report lists. */
type ReportedCall = WebAnimationJobReport["calls"][number];

/** A report that ended; only these settle. */
type EndedReport = Ended<WebAnimationJobReport>;

/**
 * The job an execution runs: fixed from its accepted input, the yaml and provider's plan of the attempt that first
 * submits it. A modification's job names its base package with that result's frame, length and font set.
 * @param row - The execution.
 * @param input - Its frozen input, a create or a modification.
 * @param keys - The account's keys its model calls run on; ours when absent.
 * @returns The step.
 * @throws {RangeError} When the input's duration does not make a frame count.
 * @throws {NoUpstreamAvailable} When no upstream of the model takes a Messages call.
 * @throws {Error} When a modification's base version is gone.
 */
async function newStep(
  row: TimelineExecution,
  input: Exclude<WebAnimationExecutionInput, { kind: "web_animation_export" }>,
  keys: KeySet | undefined,
): Promise<JobStep> {
  const config = getTimelineConfig().web_animation;
  let base: StoredRequest["base"];
  if (input.kind === "web_animation_modify") {
    const version = await webAnimationSourceRepo.findById(input.baseSourceVersionId);
    if (version === undefined) throw new Error(`Base source version ${input.baseSourceVersionId} is gone`);
    base = {
      packageKey: version.packageKey,
      viewport: { width: version.width, height: version.height },
      durationFrames: version.durationFrames,
      fontSetVersion: version.fontSetVersion,
    };
  }
  const prefix = `web-animation/${row.projectId}/${row.id}`;
  return {
    kind: "container_job",
    // Read through its schema as a stored step is, so the first submission sends the same bytes as every later one.
    request: storedRequestSchema.parse({
      containerClass: WEB_ANIMATION_CONTAINER_CLASS,
      jobId: timelineOperationKey(row.id),
      deadlineAt: Date.parse(row.deadlineAt),
      prompt: input.kind === "web_animation_create" ? input.prompt : input.instruction,
      viewport: { ...config.viewports[input.aspect] },
      fps: input.fps,
      durationFrames: webAnimationDurationFrames(input),
      packageKey: `${prefix}/index.html`,
      manifestKey: `${prefix}/manifest.json`,
      fontSetVersion: config.font_set_version,
      maxPackageBytes: config.max_package_bytes,
      maxTokens: config.max_tokens,
      callTimeoutMs: config.call_timeout_ms,
      model: config.model,
      messagesPlan: provider().llm.messagesPlan(config.model, undefined, keys),
      ...(base !== undefined && { base }),
    }),
  };
}

/**
 * Who served a call a Worker deployed before the plan reported (inner#1743): that Worker sends every call to
 * OpenRouter. Remove it with the report's `generationId` and `costUsd`.
 */
const LEGACY_WORKER_UPSTREAM = "openrouter";

/**
 * Who served a call.
 * @param call - The call.
 * @returns Its upstream: the one the report names, that of a Worker deployed before the plan, or `unknown` for a call
 *   that never named one.
 * @throws {never} Never.
 */
function servedBy(call: ReportedCall): string {
  if (call.upstream !== undefined) return call.upstream ?? "unknown";
  return LEGACY_WORKER_UPSTREAM;
}

/**
 * What one call cost, as its report gives it: provider's `Cost`, read back through `costSchema`, or, from a Worker
 * deployed before the plan, a dollar figure. A call with no readable cost is missing and logged for reconciliation.
 * @param row - The execution.
 * @param call - The call.
 * @returns Its cost, with the call's counters when the cost carries none.
 * @throws {never} Never.
 */
function costOfCall(row: TimelineExecution, call: ReportedCall): Cost {
  const tokens = call.tokens === null
    ? undefined
    : { input: call.tokens.input, cachedInput: call.tokens.cacheRead, output: call.tokens.output, reasoning: call.tokens.reasoning };
  const identity = { executionId: row.id, seq: call.seq, messageId: call.messageId ?? call.generationId ?? null, outcome: call.outcome };
  let cost: Cost;
  if (call.cost !== undefined && call.cost !== null) {
    const read = costSchema.safeParse(call.cost);
    if (read.success) {
      cost = read.data;
    } else {
      logger.error({ ...identity, issues: read.error.issues }, "timeline_model_call_cost_unreadable");
      cost = { state: "missing", reason: `the call ${String(call.seq)} reported a cost provider cannot read` };
    }
  } else if (typeof call.costUsd === "number") {
    cost = { state: "known", usd: call.costUsd, source: "reported" };
  } else {
    cost = { state: "missing", reason: `the call ${String(call.seq)} reported no cost` };
  }
  if (cost.state === "missing") logger.error(identity, "timeline_model_call_cost_missing");
  return cost.state !== "pending" && cost.tokens === undefined && tokens !== undefined ? { ...cost, tokens } : cost;
}

/**
 * End the row as not available on this ingest Worker: settle an empty report and fail it (a cancelling row ends
 * cancelled).
 * @param pickup - The pickup.
 * @returns Nothing.
 * @throws {Error} When a write fails.
 */
async function featureDisabled(pickup: Pickup): Promise<void> {
  const empty: EndedReport = { state: "failed", phase: null, steps: [], calls: [], container: null, outputs: [], failureReason: "feature_disabled" };
  await settle(pickup, empty, { type: "failure", fence: pickup.row.fence, reason: "feature_disabled" });
}

/**
 * End the row as not available because this deployment holds no key of ours for any upstream of the job's plan,
 * logging the variables it needs. Nothing was submitted, so nothing is settled.
 * @param pickup - The pickup.
 * @param missing - What is missing.
 * @param missing.model - The plan's model.
 * @param missing.envVars - The variables it needs.
 * @returns Nothing.
 * @throws {Error} When a write fails.
 */
async function notConfigured(pickup: Pickup, missing: { model: string; envVars: string[] }): Promise<void> {
  logger.error(
    {
      executionId: pickup.row.id,
      model: missing.model,
      envVars: missing.envVars,
      reason: t("server.model.not_configured", { model: missing.model, envVars: missing.envVars.join(", ") }),
    },
    "timeline_model_not_configured",
  );
  await move(pickup.row, { type: "failure", fence: pickup.row.fence, reason: "feature_disabled" });
}

/**
 * Read the Manifest a done report wrote and check it, and the outputs, against the accepted job.
 * @param pickup - The pickup.
 * @param report - The done report.
 * @returns The Manifest with the package and Manifest outputs, or why they do not match, or `internal` when storage
 *   could not be read.
 * @throws {never} Never.
 */
async function validated(pickup: Pickup, report: EndedReport): Promise<ValidResult | { reason: string }> {
  const { request } = pickup.step;
  const pkg = report.outputs.find((output) => output.key === request.packageKey);
  const man = report.outputs.find((output) => output.key === request.manifestKey);
  if (pkg === undefined || man === undefined) return { reason: "output_missing" };
  if (pkg.bytes > request.maxPackageBytes) return { reason: "package_too_large" };
  let bytes: Uint8Array;
  try {
    bytes = await (await getStorageAdapter()).read(request.manifestKey, WEB_ANIMATION_MANIFEST_MAX_BYTES);
  } catch (err) {
    if (err instanceof ObjectMissing) return { reason: "output_missing" };
    if (err instanceof ObjectTooLarge) return { reason: "manifest_invalid" };
    // The storage client already retried the read; the run settles as failed and the user runs it again.
    logger.error({ err, executionId: pickup.row.id, key: request.manifestKey }, "web_animation_manifest_read_failed");
    return { reason: "internal" };
  }
  let json: unknown;
  try {
    json = JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    // Not JSON is the same answer as not a Manifest.
    return { reason: "manifest_invalid" };
  }
  const parsed = WebAnimationManifestSchema.safeParse(json);
  if (!parsed.success) return { reason: "manifest_invalid" };
  const mismatch = matchWebAnimationManifest(parsed.data, {
    viewport: request.viewport,
    fps: request.fps,
    durationFrames: request.durationFrames,
    fontSetVersion: request.fontSetVersion,
  });
  return mismatch === null ? { manifest: parsed.data, pkg, man } : { reason: mismatch };
}

/**
 * Record one row per priced model call and one for the container. An upstream error made no generation and writes
 * nothing; a pending cost writes no row and waits for its lookup; a call cut off by a crash is recorded at zero and
 * logged for reconciliation.
 * @param pickup - The pickup.
 * @param report - The terminal report, or the last one of a job still going at the container path's end.
 * @returns The lookups of the pending costs and the operation they belong to, once every row is written.
 * @throws {Error} When a write fails.
 */
async function recordUsage(pickup: Pickup, report: WebAnimationJobReport): Promise<{ lookups: readonly AwaitedLookup[]; operation: ReturnType<typeof createUsageRecorder>["operation"] }> {
  const { row, step } = pickup;
  const recorder = createUsageRecorder({
    operationKey: timelineOperationKey(row.id),
    feature: "timeline_web_animation",
    actorUserId: row.actorUserId,
    projectId: row.projectId,
    // Every call recorded at zero is logged with its identity below.
    onMissingCost: () => {},
    ...(pickup.llmKeyId !== null && { keyId: pickup.llmKeyId }),
  });
  for (const call of report.calls) {
    if (call.outcome === "upstream_error") continue;
    recorder.recordModelCall({
      source: "model",
      model: step.request.model,
      upstream: servedBy(call),
      cost: costOfCall(row, call),
      costIdentity: `${timelineOperationKey(row.id)}:${call.seq}`,
    });
  }
  if (report.container !== null) {
    const config = getTimelineConfig().web_animation;
    recorder.recordServiceCall({
      source: "container",
      service: "cloudflare-container:web_animation",
      provider: "cloudflare",
      requests: 1,
      costUsd: containerCostUsd(report.container, config.container, getMiniToolsConfig().prices),
      costSource: "computed",
    });
  }
  await recorder.settle();
  return { lookups: recorder.awaitingLookup(), operation: recorder.operation };
}

/**
 * Charge the run's use once, naming the model and the upstream that served its first served call, as an Agent turn
 * names the one that served it.
 * @param pickup - The pickup.
 * @param report - The terminal report, or the last one of a job still going at the container path's end.
 * @returns Nothing.
 * @throws {Error} When the charge cannot be written.
 */
async function bill(pickup: Pickup, report: WebAnimationJobReport): Promise<void> {
  await chargeExecution(pickup.row, {
    model: pickup.step.request.model,
    provider: report.calls.map(servedBy).find((upstream) => upstream !== "unknown") ?? "unknown",
  });
}

/**
 * Settle a terminal report and end the row: the source, the usage, the charge and the transition, each behind the
 * job lock.
 * @param pickup - The pickup.
 * @param report - The terminal report, or the last one of a job still going at the container path's end.
 * @param end - The terminal event, or the result to record and succeed with.
 * @returns Nothing.
 * @throws {Error} When a write fails.
 */
async function settle(pickup: Pickup, report: WebAnimationJobReport, end: RunEnd): Promise<void> {
  const { row } = pickup;
  let event: TimelineExecutionEvent;
  if (end.type !== "result") {
    event = end;
  } else {
    const { manifest, pkg, man } = end;
    if (!(await owns(pickup))) return;
    const source = await webAnimationSourceRepo.insert({
      executionId: row.id,
      packageKey: pkg.key,
      manifestKey: man.key,
      packageSha256: pkg.sha256,
      packageBytes: pkg.bytes,
      manifestSha256: man.sha256,
      runtimeVersion: `@hyperframes/core@${manifest.runtime.version}`,
      fontSetVersion: manifest.resources[0]!.version,
      width: manifest.viewport.width,
      height: manifest.viewport.height,
      fpsNum: manifest.fps.num,
      fpsDen: manifest.fps.den,
      durationFrames: manifest.durationFrames,
    });
    event = { type: "success", fence: row.fence, resultSourceVersionId: source.id };
  }
  if (!(await owns(pickup))) return;
  const { lookups, operation } = await recordUsage(pickup, report);
  if (!(await owns(pickup))) return;
  await bill(pickup, report);
  // Queued once the charge is decided, whether or not this writer made it: the charge sums only the rows already
  // written, each lookup charges its own call, and a second hand-off of a call is the same job.
  await handOffLookups(lookups, operation, { description: "timeline_web_animation", charge: true, keyId: pickup.llmKeyId });
  if (!(await owns(pickup))) return;
  await move(row, event);
}

/**
 * Settle a terminal report found by a pickup of a running row, before or past the container path's end.
 * @param pickup - The pickup.
 * @param report - The terminal report.
 * @returns Nothing.
 * @throws {Error} When a write fails.
 */
async function finish(pickup: Pickup, report: EndedReport): Promise<void> {
  const fence = pickup.row.fence;
  if (report.state === "expired") return settle(pickup, report, { type: "deadline" });
  if (report.state === "done") {
    const checked = await validated(pickup, report);
    return settle(pickup, report, "manifest" in checked ? { type: "result", ...checked } : { type: "failure", fence, reason: checked.reason });
  }
  const reason = report.state === "failed" ? (report.failureReason ?? "container_failed") : "container_cancelled";
  // The upstream a refused key named and why, so the page can say whose key failed where and how (inner#1953).
  const upstream = report.state === "failed" ? (report.failureUpstream ?? null) : null;
  const keyReason = report.state === "failed" ? (report.failureKeyReason ?? null) : null;
  return settle(pickup, report, { type: "failure", fence, reason, upstream, keyReason });
}

/**
 * Note a running job's phase and steps on the row, signalling the Space when the phase changed.
 * @param pickup - The pickup.
 * @param report - The running report.
 * @returns Nothing.
 * @throws {Error} When a write fails.
 */
async function noteProgress(pickup: Pickup, report: WebAnimationJobReport): Promise<void> {
  const { row, step } = pickup;
  // The runtime's steps only grow; jsonb does not keep key order, so their count is what is compared.
  if (report.steps.length !== row.steps.length - 1) {
    await timelineExecutionRepo.recordSteps({ id: row.id, fence: row.fence, steps: [step, ...report.steps] });
  }
  if (report.phase !== null && report.phase !== row.phase) await move(row, { type: "progress", fence: row.fence, phase: report.phase });
}

/**
 * Send one call to the ingest Worker about the job. A call that still fails, or that the Worker still answers 503 to
 * (its container could not start), was sent three times by the transport already, so it ends the row as failed (a
 * cancelling row as cancelled) with no queue retry; the user starts the execution again. A running row's job may
 * still be going after such a failure (a 503 to the submit means it never started), so once the row is written
 * failed the job is asked once to stop (#1532 design 4.8); a row written cancelled had its cancel sent by the
 * server. Any answer the Worker gave (report, disabled, missing) goes back to the caller as that answer.
 * @param pickup - The pickup.
 * @param call - Which call: named in the log, and a submit's 503 means the container never started.
 * @param send - Sends it.
 * @returns The answer, or null once the row is ended.
 * @throws {Error} When the row's write fails.
 */
async function callIngest(pickup: Pickup, call: "read" | "submit", send: () => Promise<WebAnimationJobAnswer>): Promise<WebAnimationJobAnswer | null> {
  try {
    return await send();
  } catch (err) {
    // Only the submit route answers 503 for a container that could not start; a 503 on a read came from the platform.
    const refused = call === "submit" && err instanceof WebAnimationJobError && err.status === 503;
    logger.error({ err, executionId: pickup.row.id, call }, refused ? "web_animation_container_start_refused" : "web_animation_call_failed");
    if (!(await owns(pickup))) return null;
    const written = await move(pickup.row, { type: "failure", fence: pickup.row.fence, reason: "internal" });
    if (!refused && written.applied && written.row.status === "failed") await stopJob(pickup);
    return null;
  }
}

/**
 * Ask the job of a row this pickup just failed to stop, once, on the transport's sends; the row's failure stands
 * either way.
 * @param pickup - The pickup.
 * @returns Nothing.
 * @throws {never} Never; a failure is logged.
 */
async function stopJob(pickup: Pickup): Promise<void> {
  const { jobId, deadlineAt } = pickup.step.request;
  try {
    await cancelWebAnimationJob(jobId, { deadlineAt }, pickup.endsAt);
  } catch (err) {
    logger.error({ err, executionId: pickup.row.id }, "web_animation_cancel_send_failed");
  }
}

/**
 * End a running row whose job is still going at the container path's end: the Durable Object stopped it at its
 * deadline and had the drain to end it, so the row settles as expired on what the report lists.
 * @param pickup - The pickup.
 * @param report - The job's report, or null when the Worker answered none.
 * @returns Nothing.
 * @throws {Error} When a write fails.
 */
async function expire(pickup: Pickup, report: WebAnimationJobReport | null): Promise<void> {
  if (report !== null) return settle(pickup, report, { type: "deadline" });
  if (await owns(pickup)) await move(pickup.row, { type: "deadline" });
}

/**
 * Read a cancelling row's job and end the row as cancelled once the job ended. The server sent the cancel once; this
 * pickup only reads, and a job the Worker never held ends the row at once. At or past the container path's end a job
 * still stopping ends the row as cancelled too, on what its report lists: the Durable Object drained it, and the user
 * asked for the cancel.
 * @param pickup - The pickup.
 * @returns Nothing.
 * @throws {StillRunning} While the job is still stopping.
 * @throws {Error} When a write fails.
 */
async function cancelling(pickup: Pickup): Promise<void> {
  const answer = await callIngest(pickup, "read", () => readWebAnimationJob(pickup.step.request.jobId, pickup.endsAt));
  if (answer === null) return;
  if (answer.kind === "disabled") return featureDisabled(pickup);
  if (answer.kind === "missing") {
    // The Worker holds no job, so it never ran and cost nothing.
    if (await owns(pickup)) await move(pickup.row, { type: "cancelAck" });
    return;
  }
  if (ended(answer.report) || Date.now() >= pickup.endsAt) return settle(pickup, answer.report, { type: "cancelAck" });
  // The Durable Object writes a message when the job ends.
  throw new StillRunning(resumeAtFor(pickup.endsAt, Date.now()));
}

/**
 * The account's keys an execution's model calls run on, read by the key row's id before anything is fixed or
 * submitted; a row replaced or deleted since acceptance fails the execution as `account_key_missing`.
 * @param row - The execution, as this pickup holds it.
 * @param llmKeyId - The key row, or null on ours.
 * @returns The keys (undefined on ours), or null once the execution was failed.
 * @throws {Error} When the key cannot be read for another reason, or a write fails; the job's retry picks it up again.
 */
async function accountKeys(row: TimelineExecution, llmKeyId: string | null): Promise<KeySet | undefined | null> {
  if (llmKeyId === null) return undefined;
  try {
    return (await keysById(llmKeyId))?.keys;
  } catch (err) {
    const failure = accountKeyFailureIn(err);
    if (failure?.kind !== "account_key_missing") throw err;
    logger.error({ err, executionId: row.id, llmKeyId }, "timeline_account_key_missing");
    await move(row, { type: "failure", fence: row.fence, reason: "account_key_missing", upstream: failure.upstream ?? null });
    return null;
  }
}

/**
 * The keys a submit carries (inner#1953), sealed to the ingest Worker's public key at every submit and never stored:
 * the payer's own, read by the execution's key row, or ours for the plan's upstreams. A key row replaced or deleted
 * fails the execution as `account_key_missing`; a deployment without the public key, or without a key of ours for any
 * upstream of the plan, fails it as `feature_disabled`, logging what is missing. Our key never stands in for the
 * payer's.
 * @param pickup - The pickup.
 * @param request - The job.
 * @returns The sealed keys, or null once the execution was failed.
 * @throws {Error} When a key cannot be read for another reason, or a write fails; the job's retry picks it up again.
 */
async function sealedKeys(pickup: Pickup, request: StoredRequest): Promise<string | null> {
  const account = await accountKeys(pickup.row, pickup.llmKeyId);
  if (account === null) return null;
  const keys = account ?? provider().deploymentKeys;
  const candidates = request.messagesPlan?.candidates ?? [];
  const found: Record<string, string> = {};
  for (const { upstream } of candidates) {
    const key = keys.keyOf(upstream);
    if (key !== undefined && key !== "") found[upstream] = key;
  }
  if (Object.keys(found).length === 0) {
    if (account !== undefined) {
      logger.error({ executionId: pickup.row.id, llmKeyId: pickup.llmKeyId }, "timeline_account_key_missing");
      await move(pickup.row, { type: "failure", fence: pickup.row.fence, reason: "account_key_missing" });
      return null;
    }
    await notConfigured(pickup, { model: request.model, envVars: candidates.map(({ keyEnv }) => keyEnv) });
    return null;
  }
  if (env.INGEST_KEY_SEAL_PUBLIC_KEY.trim() === "") {
    logger.error({ executionId: pickup.row.id }, "timeline_key_seal_public_key_unset");
    await move(pickup.row, { type: "failure", fence: pickup.row.fence, reason: "feature_disabled" });
    return null;
  }
  return sealModelKeys(found, env.INGEST_KEY_SEAL_PUBLIC_KEY);
}

/**
 * The job as one submission sends it: the stored request, this execution's queue job as the waiter its completion
 * messages wake, the keys sealed for this submission only, and how long the Worker keeps its messages.
 * @param pickup - The pickup.
 * @param sealed - The keys, sealed to the ingest Worker's public key.
 * @returns The request.
 * @throws {never} Never.
 */
function submission(pickup: Pickup, sealed: string): WebAnimationJobRequest {
  return {
    ...pickup.step.request,
    waiter: { queue: "timeline", jobId: pickup.job.id ?? pickup.row.id },
    sealedKeys: sealed,
    retentionMs: getWorkerConfig().completion_retention_ms,
  };
}

/**
 * Read the job, submitting it when the Worker holds none, and settle it once it ends; a call that fails ends the row.
 * @param pickup - The pickup.
 * @returns Nothing.
 * @throws {StillRunning} While the job runs.
 * @throws {Error} When a write fails, or a key cannot be read for a reason other than its row being gone.
 */
async function running(pickup: Pickup): Promise<void> {
  const { step: { request }, endsAt } = pickup;
  let answer = await callIngest(pickup, "read", () => readWebAnimationJob(request.jobId, endsAt));
  if (answer === null) return;
  if (answer.kind === "missing") {
    // The Worker holds no job, so it never ran; past the deadline it is not started.
    if (Date.now() >= request.deadlineAt) {
      if (await owns(pickup)) await move(pickup.row, { type: "deadline" });
      return;
    }
    // A job not submitted yet runs only while its account key row is live.
    const sealed = await sealedKeys(pickup, request);
    if (sealed === null) return;
    const sent = submission(pickup, sealed);
    answer = await callIngest(pickup, "submit", () => submitWebAnimationJob(sent, endsAt));
    if (answer === null) return;
  }
  if (answer.kind === "disabled") return featureDisabled(pickup);
  const report = answer.kind === "report" ? answer.report : null;
  // An ended report is the job's outcome whenever it is read; one still going at the container path's end has run
  // out of time, since the Durable Object stopped it at its deadline and drained its calls.
  if (report !== null && ended(report)) return finish(pickup, report);
  if (Date.now() >= endsAt) return expire(pickup, report);
  if (report !== null) await noteProgress(pickup, report);
  // The user may have cancelled since this pickup read the row; a cancelling row then reads its job's ending now.
  const current = await timelineExecutionRepo.findById(pickup.row.id);
  if (current?.status === "cancelling") return cancelling({ ...pickup, row: current });
  throw new StillRunning(resumeAtFor(endsAt, Date.now()));
}

/**
 * One pickup of an execution.
 * @param job - The job.
 * @param token - This attempt's lock token.
 * @returns Nothing.
 * @throws {StillRunning} While the container job runs.
 * @throws {Error} When a write fails; the job's retry picks it up again.
 */
async function pickUp(job: Job<TimelineExecutionJobData>, token: string | undefined): Promise<void> {
  const read = await timelineExecutionRepo.findById(job.data.executionId);
  if (read === undefined) return;
  const row = await take(read);
  if (row === null) return;
  let input: WebAnimationExecutionInput;
  try {
    input = executionInputOf(row);
  } catch (err) {
    logger.error({ err, executionId: row.id }, "timeline_execution_input_unreadable");
    await move(row, { type: "failure", fence: row.fence, reason: "internal" });
    return;
  }
  // An export runs no model call, so it reads no key row (#1490 design §6.1).
  if (input.kind === "web_animation_export") return runExport({ job, token, row }, input);
  const llmKeyId = await timelineExecutionRepo.llmKeyIdOf(row.id);
  let step = storedStep(row.steps, "container_job", storedRequestSchema);
  if (step === undefined) {
    const keys = await accountKeys(row, llmKeyId);
    if (keys === null) return;
    try {
      step = await newStep(row, input, keys);
    } catch (err) {
      if (!(err instanceof NoUpstreamAvailable)) throw err;
      // No upstream of the model takes a Messages call: a deployment's configuration, not this run's.
      logger.error({ executionId: row.id, model: err.model, reasons: err.reasons }, "timeline_model_not_configured");
      await move(row, { type: "failure", fence: row.fence, reason: "feature_disabled" });
      return;
    }
    if (!(await timelineExecutionRepo.recordSteps({ id: row.id, fence: row.fence, steps: [step, ...row.steps] }))) return;
  }
  const pickup: Pickup = {
    job,
    token,
    row,
    step,
    endsAt: webAnimationEndsAt(step.request.deadlineAt, step.request.callTimeoutMs),
    llmKeyId,
  };
  if (row.status === "cancelling") return cancelling(pickup);
  return running(pickup);
}

/**
 * Process one `timeline` job. While its container job runs, the job goes back to the queue as delayed, spending
 * none of its attempts.
 * @param job - The job.
 * @param token - This attempt's lock token (BullMQ's second processor argument).
 * @returns Nothing once this pickup is done.
 * @throws {DelayedError} When the job went back to the queue.
 * @throws {StillRunning} When it must wait and no token lets it move itself.
 * @throws {Error} When a write or a call fails.
 */
export async function runTimelineExecution(job: Job<TimelineExecutionJobData>, token?: string): Promise<void> {
  try {
    await pickUp(job, token);
  } catch (err) {
    if (err instanceof StillRunning && token !== undefined) {
      await job.moveToDelayed(err.resumeAt, token);
      throw new DelayedError();
    }
    throw err;
  }
}
