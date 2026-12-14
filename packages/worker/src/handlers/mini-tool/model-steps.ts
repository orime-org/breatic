// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The model steps of the planned video tools and the tracking analysis (inner#1306 execution design §11.2–§11.4, with
 * inner#2048 §12.3 and §12.4): each `generate` step is one provider ticket kept on its own step row, run by `runMedia`; a
 * returned link is handed to an ft_ instance that pulls it into the derived key `generate:<itemIndex>:<stepId>`, or into the
 * grant the step was staged into, and the pull loop writes the instance's message on the step (ingest completion design
 * 4.15); a failed step stores the task row code its failure maps to, which every later pickup reads back, and a result that
 * did not land stores `tool_failed`, mapped whenever it is read. A run is one whole (frames-split §7.19): no step of another run is ever reused, and a pickup
 * that may not open new work only recovers what is stored.
 */
import { z } from "zod";
import { env, getNodeTaskConfig, getWorkerConfig, logger } from "@breatic/core";
import {
  appendMiniToolStepDeliveredCosts, clearStepSending, endMiniToolModelStep, getStepTicket, keyOwnerOf, keysById,
  markStepSending, miniToolExecutionService, recordMiniToolStepResult, recordModelStepOutput, recordStepSendNotAccepted, startAigcOutputFetch,
  startDerivedOutputFetch, storeStepTicket, upstreamCloneRepo, upstreamStepRepo, type EndMiniToolModelStepInput, type MiniToolModelRoute,
} from "@breatic/domain";
import { accountKeyFailureIn, costsOf, SendNotAccepted } from "@breatic/provider";
import type { MediaInput } from "@breatic/provider/media";
import {
  completionMessageSchema, INGEST_NO_ANSWER, readTaskFailure, readWorkflowInstanceAtIngest, workflowInstanceId, type WorkflowInstanceReading,
} from "@breatic/shared";
import { trackedMaskTaskRowCode, type TrackedMaskFailureCode } from "@breatic/shared/mini-tools";
import { abortIngest } from "@worker/handlers/abort-ingest.js";
import { UNOPENED, planReportingEnd, type Unopened } from "@worker/handlers/mini-tool/advance-plan-job.js";
import { appendStep, type ContainerRun } from "@worker/handlers/mini-tool/container-steps.js";
import { stateOf } from "@worker/handlers/mini-tool/registered-plan-job.js";
import { modelStepCategory, videoToolFailure, type ModelAsyncRejection, type ModelStepCategory, type VideoModelTool } from "@worker/handlers/mini-tool/run-failure.js";
import { storedKeyFailure } from "@worker/handlers/stored-failure.js";
import { MediaRunFailed, runMedia, type MediaRunDeps, type MediaRunDone } from "@worker/handlers/media-run.js";
import { resumeAtFor } from "@worker/handlers/final-check.js";
import { entryOf } from "@worker/handlers/model-params.js";
import { mediaRunner } from "@worker/handlers/model-task.js";
import { sourceOf } from "@worker/handlers/source-of.js";
import { StillRunning } from "@worker/handlers/still-running.js";

export { modelStepCategory, type ModelAsyncRejection, type ModelStepCategory } from "@worker/handlers/mini-tool/run-failure.js";

/** A tracking analysis's failure as it is stored (execution design §12.3): its code, the task row code and the step. */
export interface TrackedMaskFailure { code: TrackedMaskFailureCode; message: string; step: "prepare" | "track" | "join" }

/** A tracking analysis that ended at a step, carrying what the analysis stores. */
export class TrackedMaskFailed extends Error {
  /**
   * Name the failure.
   * @param failure - Its code, task row code and step.
   */
  constructor(readonly failure: TrackedMaskFailure) { super(`${failure.step}: ${failure.code}`); this.name = "TrackedMaskFailed"; }
}

/**
 * The stored failure of a tracking step (execution design §12.3 code table): a key failure keeps its own code with
 * `keyFailureStored`'s text; a container job's `empty_foreground` or `tracking_output_mismatch` keeps its name and any
 * other job failure is `failed`; the tracker follows `modelStepCategory` with no rejection field.
 * @param step - The step that failed.
 * @param cause - A failed job's reason, or what the step threw.
 * @param keyOwner - The account whose key the analysis ran on, for a failure of that key.
 * @returns The code, the task row code and the step.
 * @throws {never} Never.
 */
export function trackedMaskFailure(step: TrackedMaskFailure["step"], cause: { reason: string } | unknown, keyOwner?: string): TrackedMaskFailure {
  if (cause !== null && typeof cause === "object" && "reason" in cause && typeof cause.reason === "string" && !(cause instanceof Error)) {
    const code = cause.reason === "empty_foreground" || cause.reason === "tracking_output_mismatch" ? cause.reason : "failed";
    return { code, message: trackedMaskTaskRowCode(code), step };
  }
  const keyFailure = storedKeyFailure(cause, keyOwner);
  if (keyFailure !== undefined) return { code: keyFailure.kind, message: keyFailure.message, step };
  const code = modelStepCategory(cause, undefined);
  return { code, message: trackedMaskTaskRowCode(code), step };
}

/**
 * The tracking code of a model step that ended failed: a key failure's own code, read off its stored text, or its category.
 * @param ended - The step's end.
 * @param ended.failed - Its category.
 * @param ended.message - Its stored task row code.
 * @returns The code.
 * @throws {never} Never.
 */
export function trackedCodeOf(ended: { failed: ModelStepCategory; message: string }): TrackedMaskFailureCode {
  const reason = readTaskFailure(ended.message).reason;
  return reason === "account_key_failed" || reason === "account_key_missing" || reason === "upstream_unavailable" ? reason : ended.failed;
}

/** The frozen facts every model step of a run or analysis reads. */
export interface ModelStepRun extends ContainerRun {
  /** The tool whose failure table names the step's task row code; `tracked_mask` for the tracking analysis. */
  tool: VideoModelTool | "tracked_mask";
  /**
   * The payer's media key row the model calls go out on, null on our keys: `tasks.key_id` for a one-model run, the step's own
   * model's frozen key row for a lip-sync run (inner#2047 §13.4).
   */
  keyId: string | null;
}

/** A model step that ended: its object key, or its category and the task row code it stores; `expired` past the deadline. */
export type ModelStepEnded = { key: string } | { failed: ModelStepCategory; message: string; expired?: true };

/** One model step: the catalog model it runs, its identity in the run and its call in our param names. */
export interface GenerateStep {
  /** The catalog model; the step row's endpoint. */
  model: string;
  itemIndex: number;
  /** The step's key, recorded with its result. */
  stepKey: string;
  /** The type the returned object is stored as. */
  contentType: string;
  /** The call in our param names and the prompt, read when the step's ticket is first planned. */
  input: () => Promise<MediaInput>;
  /** The route frozen into the run's plan at admission. */
  route: MiniToolModelRoute;
  /** The model's configured asynchronous rejection, for `modelStepCategory`. */
  rejection?: ModelAsyncRejection;
  /**
   * Where the step's failure is told and whom it is about (a lip-sync track or generation of one person, §13.6); `generate`
   * about no person when absent.
   */
  failure?: { step: string; person?: number };
  /** Work that must exist before the step's first send (an output grant), run once per pickup that would send it. */
  beforeSend?: (stepId: string) => Promise<void>;
  /**
   * The grant a run's product is staged into (a removal's), read off the step; pulled into the derived key
   * `generate:<itemIndex>:<stepId>` when absent.
   */
  stagedInto?: (stepId: string) => Promise<{ storageKey: string; contentType: string }>;
}

type Step = upstreamStepRepo.UpstreamStep;
const objectResult = z.strictObject({ stepKey: z.string().min(1), object: z.string().min(1), providerURL: z.url() });
const stepResult = { kind: "generate" as const, parse: (value: unknown): z.infer<typeof objectResult> => objectResult.parse(value) };
const storedFailure = z.looseObject({ category: z.enum(["model_rejected", "timeout", "failed"]).optional(), message: z.string().min(1).optional() });

/**
 * The end of a model step whose returned link did not land.
 * @param run - The run.
 * @param planned - The step.
 * @returns The failure, with the task row code it maps to.
 */
async function unlandedEnd(run: ModelStepRun, planned: GenerateStep): Promise<ModelStepEnded> {
  return { failed: "failed", message: await failureMessage(run, planned, new Error("The run's link did not land"), "failed") };
}

/**
 * Record a model step whose returned link could not be handed over or pulled as failed, nothing sent again; `retire` names
 * the object it may have half written. The pull loop may write the same step first, so both store the same error.
 * @param run - The run.
 * @param planned - The step.
 * @param stepId - Its row.
 * @param object - The object's key.
 * @param link - The upstream's link.
 * @param retire - Whether the object is retired with the result.
 * @returns The failure.
 * @throws {Error} When recording fails.
 */
async function recordUnlanded(run: ModelStepRun, planned: GenerateStep, stepId: string, object: string, link: string, retire: boolean): Promise<ModelStepEnded> {
  const error = { code: "failed", message: "tool_failed" };
  await recordMiniToolStepResult({ taskId: run.taskId, stepId, identity: { kind: "provider", stepId }, outcome: "failed",
    result: { stepKey: planned.stepKey, object, providerURL: link }, error, ...(retire ? { presentation: { retire: [object] } } : {}) }, stepResult);
  return unlandedEnd(run, planned);
}

/** Where a returned link is pulled to: the step's derived key, or the grant its run's product is staged into. */
interface Landing { kind: "derived" | "staged"; key: string; contentType: string }

/** What a step past the end of its pull's window ends as: the run's budget ended, never a step failure. */
const EXPIRED: ModelStepEnded = { failed: "timeout", message: "expired", expired: true };

/** The mark a step carries once its returned link is with an ft_ instance. */
const HANDOVER = "outputHandover";

/**
 * Where a step's returned link lands.
 * @param planned - The step.
 * @param stepId - Its row.
 * @returns The landing.
 * @throws {Error} When the staged grant cannot be read.
 */
async function landingOf(planned: GenerateStep, stepId: string): Promise<Landing> {
  if (planned.stagedInto === undefined) {
    return { kind: "derived", key: miniToolExecutionService.modelStepObjectKey(planned.itemIndex, stepId), contentType: planned.contentType };
  }
  const grant = await planned.stagedInto(stepId);
  return { kind: "staged", key: grant.storageKey, contentType: grant.contentType };
}

/**
 * End a step whose link did not land: a staged grant is voided first, so nothing registers into it; a derived object is
 * retired with the failure. Past the pull's window nothing is recorded: the run ends expired and its end reclaims the object.
 * @param run - The run.
 * @param planned - The step.
 * @param stepId - Its row.
 * @param landing - Where the link was to land.
 * @param link - The upstream's link.
 * @param expired - Whether the pull's window has closed.
 * @returns The failure.
 * @throws {Error} When the grant or the step cannot be written.
 */
async function unlanded(run: ModelStepRun, planned: GenerateStep, stepId: string, landing: Landing, link: string, expired: boolean): Promise<ModelStepEnded> {
  if (landing.kind === "staged") await abortIngest(landing.key, INGEST_NO_ANSWER);
  if (expired) return EXPIRED;
  return recordUnlanded(run, planned, stepId, landing.key, link, landing.kind === "derived");
}

/**
 * Create the ft_ that pulls a returned link to its landing, naming the step it lands on and the run's job as its waiter,
 * then mark the step handed over and sleep until the step's final check; a repeat under the same key meets the first
 * instance. A create that still fails after the transport's sends ends the step failed.
 * @param run - The run.
 * @param planned - The step.
 * @param step - Its row.
 * @param landing - Where the link lands.
 * @param link - The upstream's link.
 * @param userId - The run's user.
 * @param end - The pull's window end, `planReportingEnd(deadlineAt)`.
 * @returns The failure when the create failed.
 * @throws {StillRunning} Once the instance exists, until the step's final check.
 * @throws {Error} When the step cannot be written.
 */
async function createThenSleep(run: ModelStepRun, planned: GenerateStep, step: Step, landing: Landing, link: string, userId: string, end: number): Promise<ModelStepEnded> {
  const waiter = { queue: "tasks", jobId: run.taskId };
  try {
    if (landing.kind === "derived") {
      await startDerivedOutputFetch({ storageKey: landing.key, contentType: landing.contentType, projectId: run.projectId, userId, deadlineAt: end, waiter,
        stepOutput: { kind: "derived", taskId: run.taskId, stepId: step.id } }, link);
    } else {
      await startAigcOutputFetch({ storageKey: landing.key, contentType: landing.contentType, waiter, deadlineAt: end,
        stepOutput: { kind: "staged", taskId: run.taskId, stepId: step.id } }, link);
    }
  } catch (error) {
    logger.error({ err: error, ctx: { taskId: run.taskId, stepId: step.id, stepKey: planned.stepKey } }, `mini_tool_${run.log}_output_handover_failed`);
    return unlanded(run, planned, step.id, landing, link, false);
  }
  if (step.output[HANDOVER] === undefined) await upstreamStepRepo.recordInline(step.id, { [HANDOVER]: { key: landing.key } }, 0);
  throw new StillRunning(resumeAtFor(end, Date.now()));
}

/**
 * A step's stored end: its object, or the task row code of its failure; null while it has no result.
 * @param run - The run.
 * @param planned - The step.
 * @param step - Its row.
 * @returns The end, or null.
 * @throws {Error} When a stored result is not a model step's.
 */
async function storedEnd(run: ModelStepRun, planned: GenerateStep, step: Step): Promise<ModelStepEnded | null> {
  const state = stateOf(step);
  if (state?.result?.outcome === "done") return { key: objectResult.parse(state.result.result).object };
  if (step.status === "failed" || state?.result?.outcome === "failed") {
    // A task row code the step ended with is read back as it is; a result that did not land is stored as `tool_failed`,
    // the pull loop not knowing the person the step is about, and is mapped here.
    const ended = storedFailure.parse(step.output.modelStepError ?? state?.result?.error ?? {});
    if (step.output.modelStepError === undefined && ended.message === "tool_failed") return unlandedEnd(run, planned);
    return { failed: ended.category ?? "failed", message: ended.message ?? "tool_failed" };
  }
  return null;
}

/**
 * Land a returned link through its ft_ (ingest completion design 4.15, F15), as `runGrantInstance` waits on its grant's
 * instance. A step not yet handed over creates its ft_ directly, never reading it first. A handed-over step waits for the
 * pull loop to write the instance's message on it, reading only its row before its final check; at and after the final
 * check it reads the instance once: complete is written as the pull loop writes it, running is checked again after
 * `poll_interval`, a missing one is created again before the window's end, and errored or unreadable fails the step. Past
 * the window's end only a complete instance lands. A finished answer starts no new upstream work, so the window is the
 * plan's reporting end, and a pickup with `open` false still lands it.
 * @param run - The run.
 * @param planned - The step.
 * @param step - Its row.
 * @param link - The upstream's link.
 * @param userId - The run's user.
 * @param deadlineAt - The run's deadline.
 * @returns The object, or the failure.
 * @throws {StillRunning} While the ft_ runs.
 * @throws {Error} When the step or the grant cannot be read or written.
 */
async function handOver(run: ModelStepRun, planned: GenerateStep, step: Step, link: string, userId: string, deadlineAt: number): Promise<ModelStepEnded> {
  const landing = await landingOf(planned, step.id);
  const end = planReportingEnd(deadlineAt);
  const now = Date.now();
  const pastEnd = now >= end;
  if (step.output[HANDOVER] === undefined) {
    if (pastEnd) return unlanded(run, planned, step.id, landing, link, true);
    return createThenSleep(run, planned, step, landing, link, userId, end);
  }
  // Before the final check only the completion message moves the step; the pull loop writes it on the row read above.
  if (now < end - getNodeTaskConfig().final_check_lead_ms) throw new StillRunning(resumeAtFor(end, now));
  const instanceId = await workflowInstanceId("ft", landing.key);
  let reading: WorkflowInstanceReading;
  try {
    reading = await readWorkflowInstanceAtIngest(env.INGEST_BASE_URL, env.INGEST_SHARED_SECRET, instanceId);
  } catch (error) {
    logger.error({ err: error, ctx: { taskId: run.taskId, stepId: step.id, instanceId } }, `mini_tool_${run.log}_output_instance_read_failed`);
    return unlanded(run, planned, step.id, landing, link, false);
  }
  if (reading.found && reading.status === "complete") {
    const parsed = completionMessageSchema.safeParse(reading.output);
    if (parsed.success && parsed.data.kind === "fetch_finished" && parsed.data.stepOutput !== undefined) {
      await recordModelStepOutput({ ...parsed.data, stepOutput: parsed.data.stepOutput });
      const written = (await upstreamStepRepo.listSteps(run.taskId)).find((candidate) => candidate.id === step.id);
      const ended = written === undefined ? null : await storedEnd(run, planned, written);
      if (ended !== null) return ended;
    }
    logger.error({ ctx: { taskId: run.taskId, stepId: step.id, instanceId } }, `mini_tool_${run.log}_output_instance_unreadable`);
    return unlanded(run, planned, step.id, landing, link, false);
  }
  if (pastEnd) return unlanded(run, planned, step.id, landing, link, true);
  if (!reading.found) return createThenSleep(run, planned, step, landing, link, userId, end);
  if (reading.status === "errored") {
    logger.error({ ctx: { taskId: run.taskId, stepId: step.id, instanceId } }, `mini_tool_${run.log}_output_instance_errored`);
    return unlanded(run, planned, step.id, landing, link, false);
  }
  throw new StillRunning(resumeAtFor(end, now));
}

/**
 * The dependencies `runMedia` reads a model step's run with: the step row holds its ticket and send mark.
 * @param taskId - The run's task.
 * @param deadlineAt - The run's deadline.
 * @param upstream - The upstream of the run's frozen route, recorded with each send mark.
 * @returns The dependencies.
 */
function stepRunDeps(taskId: string, deadlineAt: number, upstream: string): MediaRunDeps {
  return {
    // Built on first use: this process's one runner holds each upstream's concurrency.
    get runner() { return mediaRunner(); },
    tickets: {
      getProviderTicket: (stepId: string) => getStepTicket(taskId, stepId),
      storeTicket: (stepId: string, ticket: { version: number } & Record<string, unknown>) => storeStepTicket(taskId, stepId, ticket),
      markSending: (stepId: string) => markStepSending(taskId, stepId, deadlineAt, upstream),
      clearSending: (stepId: string) => clearStepSending(taskId, stepId),
    },
    clones: upstreamCloneRepo,
    sourceOf,
    // A model step is never a task from before provider.
    legacy: () => Promise.resolve({}),
    pollIntervalMs: getWorkerConfig().poll_interval,
  };
}

/**
 * The task row code a failed model step stores (§12.3): the tool's own row for its step and person, or the tracking table's.
 * @param run - The run.
 * @param planned - The step.
 * @param error - What the step's run threw.
 * @param category - Its category.
 * @returns The code, or a key failure's stored text naming whose key it was.
 * @throws {Error} When the key row's owner cannot be read.
 */
async function failureMessage(run: ModelStepRun, planned: GenerateStep, error: unknown, category: ModelStepCategory): Promise<string> {
  const keyOwner = accountKeyFailureIn(error) === undefined ? undefined : await keyOwnerOf(run.keyId);
  if (run.tool === "tracked_mask") return trackedMaskFailure("track", error, keyOwner).message;
  return videoToolFailure(run.tool, planned.failure?.step ?? "generate", { thrown: error, category }, keyOwner, planned.failure?.person).message;
}

/**
 * End a step failed with its category, costs and task row code.
 * @param run - The run.
 * @param step - Its row.
 * @param category - Its category.
 * @param message - The task row code.
 * @param costs - What its run cost.
 * @param servedBy - The upstream that served it.
 * @returns The failure.
 * @throws {Error} When persistence fails.
 */
async function endFailed(run: ModelStepRun, step: Step, category: ModelStepCategory, message: string,
  costs: EndMiniToolModelStepInput["costs"], servedBy: string | null): Promise<ModelStepEnded> {
  await endMiniToolModelStep({ taskId: run.taskId, stepId: step.id, end: { kind: "failed", category, error: { code: category, message } }, costs, servedBy });
  return { failed: category, message };
}

/**
 * The model's name as the user knows it, for a failure that names it.
 * @param model - The catalog model.
 * @returns Its display name, or the catalog name when the catalog does not list it.
 * @throws {never} Never.
 */
function displayNameOf(model: string): string {
  try {
    const entry = entryOf("video", model);
    return entry.display_name ?? entry.name;
  } catch {
    return model;
  }
}

/**
 * Run a model step's provider ticket against its row until the upstream answered (execution design §11.2): a done run ends
 * the step returned with its link and costs; a failed run ends it failed with its category, costs and task row code; a
 * send the upstream did not take comes back after `job_backoff_delay_ms × 2^n`, and the `job_attempts`th, sent as the last
 * attempt, ends the step: with the key's own failure on an account's keys, `timeout` otherwise; any other throw keeps the
 * costs it handed over on the step and is thrown again, the ticket and send mark kept for the next pickup. The payer's key
 * is read here, only now that `runMedia` is called (§12.4 worker pickup).
 * @param run - The run.
 * @param step - The step's row.
 * @param planned - The step.
 * @param deadlineAt - The run's deadline.
 * @returns The upstream's link, or the failure.
 * @throws {StillRunning} While the run is running upstream or a refused send waits.
 * @throws {AccountKeyFailure} When the run's key row was replaced or deleted; nothing is sent.
 * @throws {Error} When the run threw before ending (the queue retries it) or persistence fails.
 */
async function runStep(run: ModelStepRun, step: Step, planned: GenerateStep, deadlineAt: number): Promise<{ link: string } | ModelStepEnded> {
  const keys = run.keyId === null ? null : await keysById(run.keyId);
  if (step.output.providerTicket === undefined) await planned.beforeSend?.(step.id);
  const ctx = { taskId: run.taskId, stepId: step.id, model: planned.model };
  let done: MediaRunDone;
  try {
    done = await runMedia({
      taskId: step.id, studioId: null, model: planned.model, displayName: displayNameOf(planned.model),
      input: () => planned.input(), route: planned.route, deadlineAt, outputCount: 1,
      lastAttempt: ((step.output.sendNotAccepted as number | undefined) ?? 0) + 1 >= getWorkerConfig().job_attempts,
      ...(keys !== null && { keys: keys.keys }),
      // A clone lives on the upstream account the key belongs to, so the key row names it.
      cloneOwner: run.keyId ?? "deployment",
    }, stepRunDeps(run.taskId, deadlineAt, planned.route.upstream));
  } catch (error) {
    if (error instanceof StillRunning) throw error;
    if (error instanceof MediaRunFailed) {
      const category = modelStepCategory(error, planned.rejection);
      logger.error({ err: error, ctx: { ...ctx, category } }, `mini_tool_${run.log}_provider_failed`);
      // The run went out on its frozen route, so the step names that route's upstream with the costs it billed.
      return endFailed(run, step, category, await failureMessage(run, planned, error, category), error.costs, planned.route.upstream);
    }
    if (error instanceof SendNotAccepted) {
      const refused = await recordStepSendNotAccepted(run.taskId, step.id);
      const { job_attempts: attempts, job_backoff_delay_ms: delay } = getWorkerConfig();
      if (refused < attempts) throw new StillRunning(Date.now() + delay * 2 ** refused);
      logger.error({ err: error, ctx: { ...ctx, refused } }, `mini_tool_${run.log}_send_not_accepted`);
      return endFailed(run, step, "timeout", await failureMessage(run, planned, error, "timeout"), [], null);
    }
    // The run did not end: what it billed stays on the step, which keeps its ticket for the next pickup to recover.
    await appendMiniToolStepDeliveredCosts(run.taskId, step.id, costsOf(error));
    throw error;
  }
  const link = done.outputs.find((output) => output.kind === "url");
  const costs = [...done.costs, ...done.passedOverCosts];
  if (link === undefined || link.kind !== "url") {
    logger.error({ ctx }, `mini_tool_${run.log}_provider_output_unreadable`);
    return endFailed(run, step, "failed", await failureMessage(run, planned, new Error("The run answered no link"), "failed"), costs, done.servedBy);
  }
  await endMiniToolModelStep({ taskId: run.taskId, stepId: step.id, end: { kind: "returned", link: link.url }, costs, servedBy: done.servedBy });
  return { link: link.url };
}

/**
 * Advance a model step (execution design §11.2, §12.4): a done step gives its object again; a failed step gives the task row
 * code of its failure; a returned step is only landed through its ft_; otherwise its ticket is run and the returned link
 * landed. With `open` false only a ticket already stored is recovered and a returned step landed: no step is appended and no new
 * ticket sent.
 * @param run - The run.
 * @param planned - The step.
 * @param userId - The run's user.
 * @param deadlineAt - The task deadline.
 * @param open - Whether new work may start.
 * @returns The object, the failure (`timeout`, marked expired, when the step would open after the deadline or its pull's
 *   window closed), or `UNOPENED`.
 * @throws {StillRunning} While the run is running upstream, a refused send waits, or its ft_ runs.
 * @throws {AccountKeyFailure} When the run's key row was replaced or deleted before the step's send or recovery.
 * @throws {Error} When the run threw before ending (the queue retries it) or persistence fails.
 */
export async function advanceGenerate(run: ModelStepRun, planned: GenerateStep, userId: string, deadlineAt: number, open: boolean): Promise<ModelStepEnded | Unopened> {
  const steps = await upstreamStepRepo.listSteps(run.taskId);
  let step = steps.find((candidate) => candidate.kind === "generate" && candidate.endpoint === planned.model && candidate.itemIndex === planned.itemIndex);
  if (step === undefined) {
    if (!open) return UNOPENED;
    // A call opened after the deadline is never sent, so no step is appended for it: the step ends expired, a timeout.
    if (Date.now() >= deadlineAt) return EXPIRED;
    step = await appendStep(run.taskId, { kind: "generate", endpoint: planned.model, itemIndex: planned.itemIndex });
  }
  const stored = await storedEnd(run, planned, step);
  if (stored !== null) return stored;
  const returned = step.output.providerReturn as { link: string } | undefined;
  if (returned === undefined && step.output.providerTicket === undefined && step.output.providerSendingAt === undefined && !open) return UNOPENED;
  const answered = returned ?? await runStep(run, step, planned, deadlineAt);
  if (!("link" in answered)) return answered;
  return handOver(run, planned, step, answered.link, userId, deadlineAt);
}
