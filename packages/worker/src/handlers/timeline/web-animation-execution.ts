// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The `timeline` queue's processor (inner#1711 design §3.5, §5.2, §5.3, §6).
 *
 * A pickup takes the row with a new attempt and fence (claim from queued, retry from running) and never moves the
 * original deadline. The container job is fixed once, in the row's steps, before its first submission, so every
 * attempt submits the same job; each pickup reads the job before deciding to submit it. The job is submitted naming
 * this execution's own queue job as its waiter, with the candidates' model keys sealed for this submission only
 * (#1532 design 4.8). While the job runs the pickup sleeps until its final check; the job's completion messages wake
 * it sooner. At its deadline the Durable Object stops the job itself and drains its model calls for at most twice the
 * job's own `callTimeoutMs`; the task's own end (`webAnimationEndsAt`) lies the report grace past that, so its last
 * read lands after the drained report. A report that has ended settles the row by its own state whenever it is read; a
 * job still going at or past that end ends a running row as expired and a cancelling one as cancelled (#1532 design
 * 4.8 settle table). The task sends a cancel only after a call about a running row still failed (a submit answered
 * 503 started no container and sends none): the row is failed first, then the job is asked once to stop, as a model
 * run's `ai_` instance is terminated once (design 4.7).
 *
 * The job carries provider's plan of where its model calls go (`messagesPlan`, inner#1743), and each call in the
 * report names the upstream that served it and the `Cost` provider's relay read. A terminal report, or the last report
 * of a job still going at the container path's end, settles: the source version (for a done report whose Manifest
 * matches the accepted input), one usage row per priced model call under `timeline:<executionId>:<seq>` and one for
 * the container, then the `billed_at` gate decides whether this writer charges, then the lookups of pending costs are
 * queued, then the terminal transition. The job lock is re-checked before each of those four writes, and the terminal
 * transition also needs this attempt's fence, so a writer that lost the job changes nothing more.
 */

import { DelayedError, type Job } from "bullmq";
import {
  db,
  env,
  getMiniToolsConfig,
  getStorageAdapter,
  getTimelineConfig,
  webAnimationEndsAt,
  getWorkerConfig,
  logger,
  ObjectMissing,
  ObjectTooLarge,
  timelineExecutionRepo,
  type TimelineExecutionEvent,
  type TimelineExecutionJobData,
} from "@breatic/core";
import { costSchema, NoUpstreamAvailable, type Cost } from "@breatic/provider";
import {
  cancelWebAnimationJob,
  containerCostUsd,
  createUsageRecorder,
  creditLotService,
  handOffLookups,
  provider,
  sumCreditsByOperationKeys,
  timelineOperationKey,
  toChargeCredits,
  webAnimationSourceRepo,
  type AwaitedLookup,
} from "@breatic/domain";
import { type TimelineExecution } from "@breatic/shared";
import {
  TimelineExecutionInputSchema,
  WEB_ANIMATION_MANIFEST_MAX_BYTES,
  WebAnimationManifestSchema,
  matchWebAnimationManifest,
  webAnimationDurationFrames,
  type TimelineExecutionInput,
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
import { sealCandidateKeys } from "@worker/handlers/provider-keys.js";
import { StillRunning } from "@worker/handlers/still-running.js";
import { settleChargeLogged } from "@worker/handlers/settle-charge.js";
import { move } from "@worker/handlers/timeline/timeline-transition.js";
import { readWebAnimationJob, submitWebAnimationJob } from "@worker/handlers/timeline/web-animation-ingest.js";

/**
 * The job as the row keeps it: everything but the waiter and the sealed keys, which each submission adds, so no key
 * is ever written to the row.
 */
const storedRequestSchema = webAnimationJobRequestSchema.omit({ waiter: true, sealedKeys: true, retentionMs: true });

/** The job as the row keeps it. */
type StoredRequest = Omit<WebAnimationJobRequest, "waiter" | "sealedKeys" | "retentionMs">;

/** The step that fixes an execution's container job, written before its first submission. */
interface JobStep {
  kind: "container_job";
  /** The job as it is submitted; its `deadlineAt` is the execution's original deadline in epoch ms. */
  request: StoredRequest;
}

/** One pickup's view of the execution it holds. */
interface Pickup {
  job: Pick<Job<TimelineExecutionJobData>, "extendLock" | "id">;
  token: string | undefined;
  row: TimelineExecution;
  step: JobStep;
  /** When the job's last report is due (`webAnimationEndsAt`, from the stored job's own deadline and call limit). */
  endsAt: number;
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
type EndedReport = WebAnimationJobReport & { state: "done" | "failed" | "cancelled" | "expired" | "cancelled_before_submit" };

const ENDED: ReadonlySet<WebAnimationJobReport["state"]> = new Set(["done", "failed", "cancelled", "expired", "cancelled_before_submit"]);

/**
 * Whether a report ended.
 * @param report - The report.
 * @returns True for a terminal state.
 * @throws {never} Never.
 */
function ended(report: WebAnimationJobReport): report is EndedReport {
  return ENDED.has(report.state);
}

/**
 * Whether this attempt still owns the job. A pickup outside the queue (no token) has no rival.
 * @param pickup - The pickup.
 * @returns True when it may write.
 * @throws {Error} When Redis cannot answer; the job's retry owns that.
 */
async function owns(pickup: Pickup): Promise<boolean> {
  if (pickup.token === undefined) return true;
  if ((await pickup.job.extendLock(pickup.token, getWorkerConfig().lock_duration_ms)) === 1) return true;
  logger.error({ executionId: pickup.row.id, attempt: pickup.row.attempt }, "timeline_job_lock_lost_aborting");
  return false;
}

/**
 * The job step a row already holds. Its request is read back through its schema, which also restores the field
 * order jsonb does not keep, so every attempt submits the same bytes. Anything else a stored step carries beside its
 * request is ignored.
 * @param steps - The row's steps.
 * @returns The step, or undefined when none was written yet.
 * @throws {never} Never.
 */
function storedStep(steps: unknown[]): JobStep | undefined {
  for (const step of steps) {
    const candidate = step as Partial<JobStep> | null;
    if (candidate?.kind !== "container_job") continue;
    const request = storedRequestSchema.safeParse(candidate.request);
    if (!request.success) return undefined;
    return { kind: "container_job", request: request.data };
  }
  return undefined;
}

/**
 * The job an execution runs: fixed from its accepted input, the yaml and provider's plan of the attempt that first
 * submits it.
 * @param row - The execution.
 * @param input - Its frozen input.
 * @returns The step.
 * @throws {RangeError} When the input's duration does not make a frame count.
 * @throws {NoUpstreamAvailable} When no upstream of the model takes a Messages call.
 */
function newStep(row: TimelineExecution, input: TimelineExecutionInput): JobStep {
  const config = getTimelineConfig().web_animation;
  const prefix = `web-animation/${row.projectId}/${row.id}`;
  return {
    kind: "container_job",
    // Read through its schema as a stored step is, so the first submission sends the same bytes as every later one.
    request: storedRequestSchema.parse({
      containerClass: WEB_ANIMATION_CONTAINER_CLASS,
      jobId: timelineOperationKey(row.id),
      deadlineAt: Date.parse(row.deadlineAt),
      prompt: input.prompt,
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
      messagesPlan: provider().llm.messagesPlan(config.model),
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
 * Take the row for this pickup: claim a queued one, retry a running one, keep a cancelling one as it is.
 * @param row - The row as read.
 * @returns The row this pickup holds, or null when there is nothing for it to do.
 * @throws {Error} When a write fails.
 */
async function take(row: TimelineExecution): Promise<TimelineExecution | null> {
  if (row.status === "queued") {
    // Never claimed, so never submitted: past its deadline it ends without a job.
    if (Date.parse(row.deadlineAt) <= Date.now()) {
      await move(row, { type: "deadline" });
      return null;
    }
    const claimed = await move(row, { type: "claim" });
    return claimed.applied ? claimed.row : take(claimed.row);
  }
  if (row.status === "running") {
    // A new attempt changes nothing the user sees, so it does not signal the Space; a phase change does.
    const retried = await timelineExecutionRepo.transition({ id: row.id, event: { type: "retry" } });
    return retried.applied ? retried.row : take(retried.row);
  }
  return row.status === "cancelling" ? row : null;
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
 * Charge what the execution's rows add up to, once (inner#1617): the `billed_at` update and the charge request commit
 * together, so only the writer whose update lands records a charge, and a run that spent nothing records none. The
 * request is then settled; a settlement that fails stays pending for the worker sweep and does not stop the run from
 * ending. As with an Agent chat turn nothing was held, and the charge may take the balance below zero.
 * The charge names the upstream that served the run's first served call, as an Agent turn names the one that served it.
 * @param pickup - The pickup.
 * @param report - The terminal report, or the last one of a job still going at the container path's end.
 * @returns Nothing.
 * @throws {Error} When the `billed_at` update or the request cannot be written; neither then commits.
 */
async function bill(pickup: Pickup, report: WebAnimationJobReport): Promise<void> {
  const { row, step } = pickup;
  const sums = await sumCreditsByOperationKeys([timelineOperationKey(row.id)]);
  const amount = toChargeCredits(Number(sums.get(timelineOperationKey(row.id)) ?? 0));
  if (amount <= 0) return;
  const requestId = await db.transaction(async (tx) => {
    if (!(await timelineExecutionRepo.markBilled(row.id, String(amount), tx))) return null;
    return creditLotService.requestCharge(
      {
        kind: "timeline_execution",
        referenceId: row.id,
        actorUserId: row.actorUserId,
        projectId: row.projectId,
        amount,
        description: "timeline_web_animation",
        model: step.request.model,
        provider: report.calls.map(servedBy).find((upstream) => upstream !== "unknown") ?? "unknown",
      },
      tx,
    );
  });
  if (requestId === null) return;
  await settleChargeLogged(requestId, {
    executionId: row.id,
    userId: row.actorUserId,
    projectId: row.projectId,
    amount,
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
  await handOffLookups(lookups, operation, { description: "timeline_web_animation", charge: true });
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
  return settle(pickup, report, { type: "failure", fence, reason });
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
 * server. Any answer the Worker gave
 * (report, disabled, missing) goes back to the caller as that answer.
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
    const ended = await move(pickup.row, { type: "failure", fence: pickup.row.fence, reason: "internal" });
    if (!refused && ended.applied && ended.row.status === "failed") await stopJob(pickup);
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
 * The job as one submission sends it: the stored request, this execution's queue job as the waiter, and the
 * candidates' keys sealed now.
 * @param pickup - The pickup.
 * @returns The request.
 * @throws {NoUpstreamAvailable} When this process holds no key for any candidate.
 */
async function submission(pickup: Pickup): Promise<WebAnimationJobRequest> {
  const { request } = pickup.step;
  const candidates = (request.messagesPlan?.candidates ?? []).map(({ upstream, keyEnv }) => ({ upstream, keyEnv }));
  return {
    ...request,
    waiter: { queue: "timeline", jobId: pickup.job.id ?? pickup.row.id },
    sealedKeys: await sealCandidateKeys(request.model, candidates, provider().keyOf, env.PROVIDER_KEY_SEAL_SECRET),
    retentionMs: getWorkerConfig().completion_retention_ms,
  };
}

/**
 * Read the job, submitting it when the Worker holds none, and settle it once it ends; a call that fails ends the row.
 * @param pickup - The pickup.
 * @returns Nothing.
 * @throws {StillRunning} While the job runs.
 * @throws {Error} When a write fails.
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
    let sent: WebAnimationJobRequest;
    try {
      sent = await submission(pickup);
    } catch (err) {
      if (!(err instanceof NoUpstreamAvailable)) throw err;
      // No candidate's key is held here: a deployment's configuration, not this run's. Nothing was submitted.
      logger.error({ executionId: pickup.row.id, model: err.model, reasons: err.reasons }, "timeline_model_not_configured");
      await move(pickup.row, { type: "failure", fence: pickup.row.fence, reason: "feature_disabled" });
      return;
    }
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
  const input = TimelineExecutionInputSchema.safeParse(row.input);
  if (!input.success) {
    logger.error({ executionId: row.id, issues: input.error.issues }, "timeline_execution_input_unreadable");
    await move(row, { type: "failure", fence: row.fence, reason: "internal" });
    return;
  }
  let step = storedStep(row.steps);
  if (step === undefined) {
    try {
      step = newStep(row, input.data);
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
 * @throws {Error} When a write fails.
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
