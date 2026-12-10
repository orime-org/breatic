// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * What a failed remove-background, erase, expand or lip-sync run records (inner#2048 execution design §12.3; inner#2047 §13.6):
 * one mapping, called where a model step ends, where a container step answers `{ failed: reason }` and in the execution task's
 * catch, turns every failure into `{ code, message, step }`, `message` being the task row code the node's task row tells as
 * one sentence; a lip-sync code about one person names that person's detection number.
 */
import { NoUpstreamAvailable, UpstreamRequestRejected, UpstreamTaskFailed } from "@breatic/provider";
import { DeadlinePassed, encodeTaskFailure, type TaskFailureReason } from "@breatic/shared";
import { MediaRunFailed } from "@worker/handlers/media-run.js";
import { storedKeyFailure } from "@worker/handlers/stored-failure.js";

/** A model's configured asynchronous rejection field: a dot path into the structured error and the value it holds. */
export interface ModelAsyncRejection { path: string; equals: unknown }
/** A paid model step's failure category. */
export type ModelStepCategory = "model_rejected" | "timeout" | "failed";

/**
 * Read a dot path inside a structured error value.
 * @param value - The structured error.
 * @param path - The dot path.
 * @returns The value there, or undefined.
 * @throws {never} Never.
 */
function atPath(value: unknown, path: string): unknown {
  let current = value;
  for (const key of path.split(".")) {
    if (current === null || typeof current !== "object" || !(key in current)) return undefined;
    current = (current as Record<string, unknown>)[key];
  }
  return current;
}

/**
 * A paid model step's failure category from provider's errors (execution design §11.3 table); never guessed from error
 * text. A refusal at submit (400, 422), an input no upstream takes and the model's configured asynchronous rejection are
 * the model's; a passed deadline, and a run every upstream failed with 408, 429, 5xx or a request that never left, are
 * timeouts; anything else failed.
 * @param error - What the step's run threw.
 * @param rejection - The model's `async_rejection`, when it has one.
 * @returns The category.
 * @throws {never} Never.
 */
export function modelStepCategory(error: unknown, rejection: ModelAsyncRejection | undefined): ModelStepCategory {
  if (error instanceof DeadlinePassed) return "timeout";
  if (!(error instanceof MediaRunFailed)) return "failed";
  const reason = error.reason;
  if (reason instanceof UpstreamRequestRejected) return reason.status === 400 || reason.status === 422 ? "model_rejected" : "failed";
  if (reason instanceof NoUpstreamAvailable) {
    if (reason.reasons.some((r) => r.kind === "unsupported_input")) return "model_rejected";
    const failed = reason.reasons.length > 0 && reason.reasons.every((r) => r.kind === "failed");
    const transient = reason.reasons.some((r) => r.kind === "failed" && (r.failure === "not_sent"
      || (r.status !== undefined && (r.status === 408 || r.status === 429 || r.status >= 500))));
    return failed && transient ? "timeout" : "failed";
  }
  if (reason instanceof UpstreamTaskFailed && rejection !== undefined && atPath(reason.detail, rejection.path) === rejection.equals) return "model_rejected";
  return "failed";
}

/** A model tool whose run fails as one whole. */
export type VideoModelTool = "video.remove-bg" | "video.erase" | "video.expand" | "video.lip-sync";
/**
 * Whether a planned tool is one of the model tools whose run this mapping fails.
 * @param tool - The tool.
 * @returns True for remove-background, erase, expand and lip-sync.
 * @throws {never} Never.
 */
export function isVideoModelTool(tool: string): tool is VideoModelTool {
  return tool === "video.remove-bg" || tool === "video.erase" || tool === "video.expand" || tool === "video.lip-sync";
}
/** Why a run failed: a container step's or a report's reason, or what a model step threw with its category when known. */
export type VideoToolFailureCause = { reason: string } | { thrown: unknown; category?: ModelStepCategory };
/** The error a failed run and each of its outputs store. */
export interface VideoToolFailure { code: "expired" | "mini_tool_failed"; message: string; step: string }

/** The task row code of a model refusal, per tool (§12.3 rows 3, 5, 6). */
const REFUSED: Readonly<Record<VideoModelTool, TaskFailureReason>> = {
  "video.erase": "erase_rejected", "video.expand": "expand_rejected", "video.remove-bg": "media_refused", "video.lip-sync": "lipsync_rejected",
};
/** Container reasons and report refusals stored as themselves (§12.3 row 8). */
const AS_ITSELF = new Set<string>(["tool_failed", "internal", "no_audio_track", "over_cap", "empty"]);

/**
 * The task row code of a lip-sync failure (§13.6): a person's faces or track join that found no face is `lipsync_no_face`,
 * a tracking result that no longer fits is ours to fix (`tool_failed`), other container reasons as the other tools store
 * them; only the lip-sync model's own refusal is `lipsync_rejected` and only its own failure of a task it accepted is
 * `lipsync_model_failed`, never the tracker's.
 * @param step - Where it failed.
 * @param cause - Why it failed.
 * @returns The code.
 * @throws {never} Never.
 */
function lipSyncCode(step: string, cause: VideoToolFailureCause): TaskFailureReason {
  if ("reason" in cause) {
    if ((step === "faces" || step === "join") && (cause.reason === "no_face" || cause.reason === "empty_foreground")) return "lipsync_no_face";
    return AS_ITSELF.has(cause.reason) ? cause.reason as TaskFailureReason : "tool_failed";
  }
  const category = cause.category ?? modelStepCategory(cause.thrown, undefined);
  if (step !== "generate") return "tool_failed";
  if (category === "model_rejected") return REFUSED["video.lip-sync"];
  return cause.thrown instanceof MediaRunFailed && cause.thrown.reason instanceof UpstreamTaskFailed ? "lipsync_model_failed" : "tool_failed";
}

/**
 * The lip-sync model's own words about a failure, as canvas generation stores them (`failureMessage` in media-run.ts):
 * what the upstream said when it failed an accepted task, or its refusal's message.
 * @param cause - Why it failed.
 * @returns The words, or undefined when the model said none.
 * @throws {never} Never.
 */
function modelWords(cause: VideoToolFailureCause): string | undefined {
  if (!("thrown" in cause) || !(cause.thrown instanceof MediaRunFailed)) return undefined;
  const reason = cause.thrown.reason;
  if (reason instanceof UpstreamTaskFailed) return reason.upstreamError;
  return reason instanceof UpstreamRequestRejected ? reason.message : undefined;
}

/**
 * The task row code of a failure, the first §12.3 row that holds (rows 3 to 9; key failures and expiry are told apart first).
 * @param tool - The run's tool.
 * @param cause - Why it failed.
 * @returns The code.
 * @throws {never} Never.
 */
function rowCode(tool: VideoModelTool, cause: VideoToolFailureCause): TaskFailureReason {
  if ("reason" in cause) {
    if (cause.reason === "model_output_mismatch") return tool === "video.erase" ? "erase_mismatch" : "internal";
    // Admission checked the tracking against the range, so a mask or composite that no longer fits is ours.
    if (cause.reason === "tracking_output_mismatch" || cause.reason === "empty_foreground") return "internal";
    return AS_ITSELF.has(cause.reason) ? cause.reason as TaskFailureReason : "tool_failed";
  }
  const category = cause.category ?? modelStepCategory(cause.thrown, undefined);
  return category === "model_rejected" ? REFUSED[tool] : "tool_failed";
}

/**
 * A key failure's stored error (§12.3 row 1): inside a model step's `MediaRunFailed`, or a bare `AccountKeyFailure` that
 * `keysById` threw at pickup, stored as `keyFailureStored` naming the model, the upstream, why and whose key it was.
 * @param thrown - What was thrown.
 * @param step - Where it failed.
 * @param keyOwner - The account whose key it was.
 * @returns The stored error, or undefined when it is no key failure.
 * @throws {never} Never.
 */
export function keyFailureOf(thrown: unknown, step: string, keyOwner?: string): VideoToolFailure | undefined {
  const stored = storedKeyFailure(thrown, keyOwner);
  return stored === undefined ? undefined : { code: "mini_tool_failed", message: stored.message, step };
}

/**
 * Map one failure of a run to what its record and outputs store (§12.3 table, in order).
 * @param tool - The run's tool.
 * @param step - Where it failed: `prepare | mask | generate | composite | stitch` for an erase, `window | window_mask |
 * condition | generate | composite | stitch` for an expand, `prepare | generate | stitch` for a removal.
 * @param cause - Why it failed.
 * For a lip-sync run: `prepare | track | join | faces | clip | stem | generate | composite | stitch`.
 * @param keyOwner - The account whose key the step's model calls went out on, for a failure of that key.
 * @param person - The lip-sync person the step is about, its frozen detection number; a lip-sync code names it.
 * @returns The stored error.
 * @throws {never} Never.
 */
export function videoToolFailure(tool: VideoModelTool, step: string, cause: VideoToolFailureCause, keyOwner?: string, person?: number): VideoToolFailure {
  if ("thrown" in cause) {
    const keyFailure = keyFailureOf(cause.thrown, step, keyOwner);
    if (keyFailure !== undefined) return keyFailure;
    if (cause.thrown instanceof DeadlinePassed) return { code: "expired", message: "expired", step: "expired" };
  } else if (cause.reason === "expired") return { code: "expired", message: "expired", step: "expired" };
  if (tool !== "video.lip-sync") return { code: "mini_tool_failed", message: rowCode(tool, cause), step };
  const code = lipSyncCode(step, cause);
  if (code === "lipsync_rejected" || code === "lipsync_model_failed") {
    const said = modelWords(cause);
    return { code: "mini_tool_failed", message: encodeTaskFailure(code, { ...(person === undefined ? {} : { person }), ...(said === undefined ? {} : { said }) }), step };
  }
  return { code: "mini_tool_failed", message: code === "lipsync_no_face" && person !== undefined ? encodeTaskFailure(code, { person }) : code, step };
}
