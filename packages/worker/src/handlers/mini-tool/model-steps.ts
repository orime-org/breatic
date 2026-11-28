// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The model steps of the planned video tools and the tracking analysis (inner#1306 execution design §11.2–§11.4, with
 * inner#2048 §12.3 and §12.4): each `generate` step is one provider ticket kept on its own step row, run by `runMedia`; a
 * returned link is pulled into the derived key `generate:<itemIndex>:<stepId>`, or landed where the step says; a failed step
 * stores the task row code its failure maps to, which every later pickup reads back. A run is one whole (frames-split
 * §7.19): no step of another run is ever reused, and a pickup that may not open new work only recovers what is stored.
 */
import { z } from "zod";
import { getWorkerConfig, logger } from "@breatic/core";
import {
  appendMiniToolStepDeliveredCosts, backendUploadService, clearStepSending, endMiniToolModelStep, getStepTicket, keyOwnerOf, keysById,
  markStepSending, miniToolExecutionService, recordMiniToolStepResult, recordStepSendNotAccepted, storeStepTicket, upstreamCloneRepo,
  upstreamStepRepo, type EndMiniToolModelStepInput, type MiniToolModelRoute,
} from "@breatic/domain";
import { accountKeyFailureIn, costsOf, SendNotAccepted } from "@breatic/provider";
import type { MediaInput } from "@breatic/provider/media";
import { readTaskFailure } from "@breatic/shared";
import { trackedMaskTaskRowCode, type TrackedMaskFailureCode } from "@breatic/shared/mini-tools";
import { UNOPENED, planReadUntil, type Unopened } from "@worker/handlers/mini-tool/advance-plan-job.js";
import { appendStep, type ContainerRun } from "@worker/handlers/mini-tool/container-steps.js";
import { stateOf } from "@worker/handlers/mini-tool/registered-plan-job.js";
import { modelStepCategory, videoToolFailure, type ModelAsyncRejection, type ModelStepCategory, type VideoModelTool } from "@worker/handlers/mini-tool/run-failure.js";
import { keyFailureStored, MediaRunFailed, runMedia, type MediaRunDeps, type MediaRunDone } from "@worker/handlers/media-run.js";
import { entryOf } from "@worker/handlers/model-params.js";
import { mediaRunner, sourceOf } from "@worker/handlers/model-task.js";
import { withUnderstandSlot } from "@worker/handlers/understand-slots.js";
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
  const media = cause instanceof MediaRunFailed ? cause : undefined;
  const keyFailure = accountKeyFailureIn(media?.reason ?? cause);
  if (keyFailure !== undefined) {
    return { code: keyFailure.kind, message: keyFailureStored(keyFailure, { ...(media === undefined ? {} : { model: media.displayName }), keyOwner }), step };
  }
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
  /** The payer's media key row the model calls go out on (`tasks.key_id`); null on our keys. */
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
  /** Work that must exist before the step's first send (an output grant), run once per pickup that would send it. */
  beforeSend?: (stepId: string) => Promise<void>;
  /** Where a returned link lands; pulled into the derived key `generate:<itemIndex>:<stepId>` when absent. */
  land?: (link: string, stepId: string) => Promise<ModelStepEnded>;
}

type Step = upstreamStepRepo.UpstreamStep;
const objectResult = z.strictObject({ stepKey: z.string().min(1), object: z.string().min(1), providerURL: z.url() });
const stepResult = { kind: "generate" as const, parse: (value: unknown): z.infer<typeof objectResult> => objectResult.parse(value) };
const storedFailure = z.looseObject({ category: z.enum(["model_rejected", "timeout", "failed"]).optional(), message: z.string().min(1).optional() });

/**
 * Record a model step's landed object done, an intermediate pinned with the run or analysis.
 * @param run - The run.
 * @param planned - The step.
 * @param stepId - Its row.
 * @param object - The object's key.
 * @param link - The upstream's link.
 * @param pin - Whether the object is an intermediate the run pins; a run's output is not pinned.
 * @returns The object.
 * @throws {Error} When recording fails.
 */
export async function recordLanded(run: ModelStepRun, planned: GenerateStep, stepId: string, object: string, link: string, pin = true): Promise<{ key: string }> {
  await recordMiniToolStepResult({ taskId: run.taskId, stepId, identity: { kind: "provider", stepId }, outcome: "done",
    result: { stepKey: planned.stepKey, object, providerURL: link }, ...(pin ? { presentation: { pin: [object] } } : {}) }, stepResult);
  return { key: object };
}

/**
 * Record a model step whose returned link could not be landed as failed, nothing sent again; `retire` names the object it
 * may have half written.
 * @param run - The run.
 * @param planned - The step.
 * @param stepId - Its row.
 * @param object - The object's key.
 * @param link - The upstream's link.
 * @param error - The stored error.
 * @param error.code - Its code.
 * @param error.message - Its task row code.
 * @param retire - Whether the object is retired with the result.
 * @returns The failure.
 * @throws {Error} When recording fails.
 */
export async function recordUnlanded(run: ModelStepRun, planned: GenerateStep, stepId: string, object: string, link: string,
  error: { code: string; message: string }, retire: boolean): Promise<ModelStepEnded> {
  await recordMiniToolStepResult({ taskId: run.taskId, stepId, identity: { kind: "provider", stepId }, outcome: "failed",
    result: { stepKey: planned.stepKey, object, providerURL: link }, error, ...(retire ? { presentation: { retire: [object] } } : {}) }, stepResult);
  return { failed: "failed", message: error.message };
}

/**
 * Pull a returned link into the step's derived key and record it done and pinned; a pull that fails records the step failed
 * with its object retired, and nothing is sent again (execution design §11.2 output row). A finished answer starts no new
 * upstream work, so a pickup past the deadline still pulls it (`planReadUntil`).
 * @param run - The run.
 * @param planned - The step.
 * @param stepId - Its row.
 * @param link - The upstream's link.
 * @param userId - The run's user.
 * @param deadlineAt - The run's deadline.
 * @returns The object, or the failure.
 * @throws {Error} When recording fails.
 */
async function pullDerived(run: ModelStepRun, planned: GenerateStep, stepId: string, link: string, userId: string, deadlineAt: number): Promise<ModelStepEnded> {
  const key = miniToolExecutionService.modelStepObjectKey(planned.itemIndex, stepId);
  try {
    await backendUploadService.transferUrlToDerived(link, { storageKey: key, contentType: planned.contentType, projectId: run.projectId,
      actingUserId: userId, deadlineAt: planReadUntil(deadlineAt) });
  } catch (error) {
    logger.error({ err: error, ctx: { taskId: run.taskId, stepId, stepKey: planned.stepKey } }, `mini_tool_${run.log}_output_fetch_failed`);
    return recordUnlanded(run, planned, stepId, key, link, { code: "failed", message: "tool_failed" }, true);
  }
  return recordLanded(run, planned, stepId, key, link);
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
    readingPlace: withUnderstandSlot,
    pollIntervalMs: getWorkerConfig().poll_interval,
  };
}

/**
 * The task row code a failed model step stores (§12.3): the tool's own row, or the tracking table's.
 * @param run - The run.
 * @param error - What the step's run threw.
 * @param category - Its category.
 * @returns The code, or a key failure's stored text naming whose key it was.
 * @throws {Error} When the key row's owner cannot be read.
 */
async function failureMessage(run: ModelStepRun, error: unknown, category: ModelStepCategory): Promise<string> {
  const keyOwner = accountKeyFailureIn(error) === undefined ? undefined : await keyOwnerOf(run.keyId);
  return run.tool === "tracked_mask" ? trackedMaskFailure("track", error, keyOwner).message
    : videoToolFailure(run.tool, "generate", { thrown: error, category }, keyOwner).message;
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
 * send the upstream did not take comes back after `job_backoff_delay_ms × 2^n` and ends the step `timeout` after
 * `job_attempts`; any other throw keeps the costs it handed over on the step and is thrown again, the ticket and send mark
 * kept for the next pickup. The payer's key is read here, only now that `runMedia` is called (§12.4 worker pickup).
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
      input: () => planned.input(), route: planned.route, deadlineAt, outputCount: 1, lastAttempt: false,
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
      return endFailed(run, step, category, await failureMessage(run, error, category), error.costs, planned.route.upstream);
    }
    if (error instanceof SendNotAccepted) {
      const refused = await recordStepSendNotAccepted(run.taskId, step.id);
      const { job_attempts: attempts, job_backoff_delay_ms: delay } = getWorkerConfig();
      if (refused < attempts) throw new StillRunning(Date.now() + delay * 2 ** refused);
      logger.error({ err: error, ctx: { ...ctx, refused } }, `mini_tool_${run.log}_send_not_accepted`);
      return endFailed(run, step, "timeout", "tool_failed", [], null);
    }
    // The run did not end: what it billed stays on the step, which keeps its ticket for the next pickup to recover.
    await appendMiniToolStepDeliveredCosts(run.taskId, step.id, costsOf(error));
    throw error;
  }
  const link = done.outputs.find((output) => output.kind === "url");
  const costs = [...done.costs, ...done.passedOverCosts];
  if (link === undefined || link.kind !== "url") {
    logger.error({ ctx }, `mini_tool_${run.log}_provider_output_unreadable`);
    return endFailed(run, step, "failed", "tool_failed", costs, done.servedBy);
  }
  await endMiniToolModelStep({ taskId: run.taskId, stepId: step.id, end: { kind: "returned", link: link.url }, costs, servedBy: done.servedBy });
  return { link: link.url };
}

/**
 * Advance a model step (execution design §11.2, §12.4): a done step gives its object again; a failed step gives the task row
 * code it stored; a returned step is only landed; otherwise its ticket is run and the returned link landed. With `open` false
 * only a ticket already stored is recovered and a returned step landed: no step is appended and no new ticket sent.
 * @param run - The run.
 * @param planned - The step.
 * @param userId - The run's user.
 * @param deadlineAt - The task deadline.
 * @param open - Whether new work may start.
 * @returns The object, the failure (`timeout`, marked expired, when the step would open after the deadline), or `UNOPENED`.
 * @throws {StillRunning} While the run is running upstream or a refused send waits.
 * @throws {AccountKeyFailure} When the run's key row was replaced or deleted before the step's send or recovery.
 * @throws {Error} When the run threw before ending (the queue retries it) or persistence fails.
 */
export async function advanceGenerate(run: ModelStepRun, planned: GenerateStep, userId: string, deadlineAt: number, open: boolean): Promise<ModelStepEnded | Unopened> {
  const steps = await upstreamStepRepo.listSteps(run.taskId);
  let step = steps.find((candidate) => candidate.kind === "generate" && candidate.endpoint === planned.model && candidate.itemIndex === planned.itemIndex);
  if (step === undefined) {
    if (!open) return UNOPENED;
    // A call opened after the deadline is never sent, so no step is appended for it: the step ends expired, a timeout.
    if (Date.now() >= deadlineAt) return { failed: "timeout", message: "expired", expired: true };
    step = await appendStep(run.taskId, { kind: "generate", endpoint: planned.model, itemIndex: planned.itemIndex });
  }
  const state = stateOf(step);
  if (state?.result?.outcome === "done") return { key: objectResult.parse(state.result.result).object };
  if (step.status === "failed" || state?.result?.outcome === "failed") {
    // The task row code was mapped once, when the step ended or its link failed to land; it is read back, never mapped again.
    const ended = storedFailure.parse(step.output.modelStepError ?? state?.result?.error ?? {});
    return { failed: ended.category ?? "failed", message: ended.message ?? "tool_failed" };
  }
  const returned = step.output.providerReturn as { link: string } | undefined;
  if (returned === undefined && step.output.providerTicket === undefined && step.output.providerSendingAt === undefined && !open) return UNOPENED;
  const answered = returned ?? await runStep(run, step, planned, deadlineAt);
  if (!("link" in answered)) return answered;
  return planned.land === undefined ? pullDerived(run, planned, step.id, answered.link, userId, deadlineAt) : planned.land(answered.link, step.id);
}
