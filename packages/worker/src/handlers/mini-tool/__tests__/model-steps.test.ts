// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The pure rules of the model steps of the tracking, erase and expand runs (inner#1306 execution design §11.3, §10.3 as
 * completed by §12.3; restored from the removed `model-run-steps.test.ts`, without the per-window expand reason, the erase
 * composite category and the expand span alignment §12.2 drops):
 *
 * - `modelStepCategory(error, rejection)`: a paid model step's category from provider's errors (§11.3 table): a 400 or 422
 *   refusal, an input no upstream takes and the configured asynchronous rejection are `model_rejected`; a passed deadline and
 *   a run every upstream failed with 408, 429, 5xx or a request that never left are `timeout`; anything else `failed`.
 * - `trackedMaskFailure(step, cause, keyOwner?)`: the `{ code, message, step }` a failed tracking analysis stores; `code` is the
 *   analysis code the panel decides on, `message` the task row code of the §12.3 code table (`empty_foreground` →
 *   `tracking_empty`, `model_rejected` → `tracking_rejected`, `tracking_output_mismatch` / `timeout` / `failed` →
 *   `tool_failed`), and a key failure keeps the key's own code with `keyFailureStored`'s text as its message.
 */
import { describe, expect, it } from "vitest";
import { DeadlinePassed, readTaskFailure } from "@breatic/shared";
import { AccountKeyFailure, NoUpstreamAvailable, UpstreamRequestRejected, UpstreamTaskFailed, type UnavailableReason } from "@breatic/provider";
import { modelStepCategory, trackedMaskFailure } from "@worker/handlers/mini-tool/model-steps.js";
import { MediaRunFailed } from "@worker/handlers/media-run.js";

const OWNER = "8b1c0f4e-0000-4000-8000-000000000003";

/**
 * A run provider answered failed, as `runMedia` throws it.
 * @param reason - provider's reason.
 * @returns The error.
 */
function failed(reason: Error): MediaRunFailed {
  return new MediaRunFailed(reason, [], "SAM3");
}

/**
 * A refusal of the submit with a status.
 * @param status - The status.
 * @returns The error.
 */
function refused(status: number): MediaRunFailed {
  return failed(new UpstreamRequestRejected("m", "wavespeed", "refused", [], { status }));
}

/**
 * A run no upstream could serve.
 * @param reasons - Why each was skipped.
 * @returns The error.
 */
function unavailable(...reasons: UnavailableReason[]): MediaRunFailed {
  return failed(new NoUpstreamAvailable("m", reasons));
}

/**
 * An asynchronous model failure carrying the upstream's error object.
 * @param detail - The error object.
 * @returns The error.
 */
function asyncFailure(detail: unknown): MediaRunFailed {
  return failed(new UpstreamTaskFailed("wavespeed", JSON.stringify(detail), detail));
}
const BRIA = { path: "code", equals: 1401 };

describe("model step categories (execution design §11.3 table)", () => {
  it.each([
    ["a passed deadline", new DeadlinePassed(), BRIA, "timeout"],
    ["a submit refused with 400", refused(400), BRIA, "model_rejected"],
    ["a submit refused with 422", refused(422), undefined, "model_rejected"],
    ["a submit refused with another status", refused(403), undefined, "failed"],
    ["an input no upstream takes", unavailable({ upstream: "wavespeed", kind: "unsupported_input", reason: "at most 5 seconds" }), undefined, "model_rejected"],
    ["every upstream answering 429", unavailable({ upstream: "wavespeed", kind: "failed", failure: "http_status", status: 429 }), undefined, "timeout"],
    ["every upstream answering 503", unavailable({ upstream: "wavespeed", kind: "failed", failure: "http_status", status: 503 }), undefined, "timeout"],
    ["every upstream answering 408", unavailable({ upstream: "wavespeed", kind: "failed", failure: "http_status", status: 408 }), undefined, "timeout"],
    ["a request that never left", unavailable({ upstream: "wavespeed", kind: "failed", failure: "not_sent" }), undefined, "timeout"],
    ["an upstream without the model", unavailable({ upstream: "wavespeed", kind: "failed", failure: "model_not_found" }), undefined, "failed"],
    ["a missing key", unavailable({ upstream: "wavespeed", kind: "missing_key", envVar: "WAVESPEED_API_KEY" }), undefined, "failed"],
    ["Bria failing with async code 1401", asyncFailure({ code: 1401 }), BRIA, "model_rejected"],
    ["Bria failing with another code", asyncFailure({ code: 1500 }), BRIA, "failed"],
    ["VACE failing asynchronously", asyncFailure({ code: 1401 }), undefined, "failed"],
    ["any other error", new Error("boom"), BRIA, "failed"],
  ] as const)("MS01 %s is %s", (_name, error, rejection, category) => {
    expect(modelStepCategory(error, rejection)).toBe(category);
  });
});

describe("tracked mask failure codes (execution design §10.3 as completed by §12.3)", () => {
  it.each([
    ["join", { reason: "empty_foreground" }, { code: "empty_foreground", message: "tracking_empty", step: "join" }],
    ["join", { reason: "tracking_output_mismatch" }, { code: "tracking_output_mismatch", message: "tool_failed", step: "join" }],
    ["join", { reason: "tool_failed" }, { code: "failed", message: "tool_failed", step: "join" }],
    ["prepare", { reason: "tool_failed" }, { code: "failed", message: "tool_failed", step: "prepare" }],
    ["prepare", { reason: "internal" }, { code: "failed", message: "tool_failed", step: "prepare" }],
    ["track", refused(400), { code: "model_rejected", message: "tracking_rejected", step: "track" }],
    ["track", unavailable({ upstream: "wavespeed", kind: "unsupported_input", reason: "at most 600 seconds" }), { code: "model_rejected", message: "tracking_rejected", step: "track" }],
    ["track", asyncFailure({ code: 1405 }), { code: "failed", message: "tool_failed", step: "track" }],
    ["track", unavailable({ upstream: "wavespeed", kind: "failed", failure: "http_status", status: 429 }), { code: "timeout", message: "tool_failed", step: "track" }],
    // The SAM3 step reaching its own deadline is still the step's timeout; the whole analysis running out is `expired`,
    // which the analysis task writes (run-analysis-task.ts), never this function.
    ["track", new DeadlinePassed(), { code: "timeout", message: "tool_failed", step: "track" }],
  ] as const)("TM01 a %s failure from %j stores %j", (step, cause, expected) => {
    expect(trackedMaskFailure(step, cause)).toEqual(expected);
  });

  it.each([
    ["account_key_failed", { upstream: "wavespeed", reason: "no_balance" as const }],
    ["upstream_unavailable", { upstream: "wavespeed", lasting: false }],
  ] as const)("TM02 a SAM3 step that failed with %s on the payer's key keeps the key's code and names the key", (kind, detail) => {
    const stored = trackedMaskFailure("track", failed(new AccountKeyFailure("sam3-video-rle", kind, detail)), OWNER);
    expect(stored.code).toBe(kind);
    expect(stored.step).toBe("track");
    expect(readTaskFailure(stored.message)).toMatchObject({ reason: kind, model: "SAM3", upstream: "wavespeed", keyOwner: OWNER });
  });

  it("TM03 a bare account_key_missing thrown while reading the key keeps its code and names whose key it was", () => {
    const stored = trackedMaskFailure("track", new AccountKeyFailure("", "account_key_missing", { upstream: "wavespeed" }), OWNER);
    expect(stored.code).toBe("account_key_missing");
    expect(readTaskFailure(stored.message)).toMatchObject({ reason: "account_key_missing", upstream: "wavespeed", keyOwner: OWNER });
  });
});
