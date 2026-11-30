// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { describe, expect, it } from "vitest";
import { encodeTaskFailure, readTaskFailure } from "@shared/types/task-failure.js";
import { TRACKED_MASK_FAILURE_CODES, trackedMaskErrorSchema, trackedMaskRetryable, trackedMaskTaskRowCode } from "../tracked-mask-failure.js";

// Execution design §12.3 analysis code table: code, the task-row code shown on the host node's task row and the panel's
// failure line, and whether the panel offers Retry (a new run of the whole analysis, frames-split §7.19).
const TABLE = [
  ["empty_foreground", "tracking_empty", false],
  ["model_rejected", "tracking_rejected", false],
  ["tracking_output_mismatch", "tool_failed", true],
  ["timeout", "tool_failed", true],
  ["failed", "tool_failed", true],
  ["analysis_failed", "tool_failed", true],
  ["expired", "expired", true],
  ["internal", "internal", true],
  ["analysis_start_failed", "internal", true],
] as const;
// Execution design §12.3 last row: a key failure always stores `keyFailureStored`'s string as its message.
const KEY_FAILURES = ["account_key_failed", "account_key_missing", "upstream_unavailable"] as const;

describe("tracked mask failure codes (execution design §12.3)", () => {
  it("TF00 the stored codes are the table's twelve", () => {
    expect([...TRACKED_MASK_FAILURE_CODES].sort()).toEqual([...TABLE.map(([code]) => code), ...KEY_FAILURES].sort());
  });

  it.each(TABLE)("TF01 %s is told as %s, retryable %s", (code, row, retryable) => {
    expect(trackedMaskTaskRowCode(code)).toBe(row);
    expect(trackedMaskRetryable(code)).toBe(retryable);
  });

  it.each(KEY_FAILURES)("TF01 a key failure %s is not retryable and keeps its own code as the task-row code", (code) => {
    expect(trackedMaskRetryable(code)).toBe(false);
    expect(trackedMaskTaskRowCode(code)).toBe(code);
  });

  // §12.3: every task-row code is one `readTaskFailure` knows, so the shared sentence function can tell it.
  it.each([...TABLE.map(([code]) => code), ...KEY_FAILURES])("TF03 the task-row code of %s reads back as that cause", (code) => {
    const row = trackedMaskTaskRowCode(code);
    expect(readTaskFailure(row).reason).toBe(row);
  });
});

describe("the stored tracking error (execution design §12.3)", () => {
  it("TF02 keeps code, message and step", () => {
    const failed = { code: "timeout", message: "tool_failed", step: "track" };
    expect(trackedMaskErrorSchema.parse(failed)).toEqual(failed);
    for (const step of ["prepare", "track", "join"]) expect(trackedMaskErrorSchema.safeParse({ ...failed, step }).success).toBe(true);
  });

  // The entry point and the fallbacks write no step; `recordFromTask` reads `internal` and `analysis_start_failed` with only a code.
  it.each([
    { code: "analysis_failed", message: "tool_failed" },
    { code: "expired", message: "expired" },
    { code: "internal" },
    { code: "analysis_start_failed" },
    { code: "account_key_failed", message: encodeTaskFailure("account_key_failed", { upstream: "WaveSpeed", keyReason: "no_balance", keyOwner: "10000000-0000-4000-8000-000000000001" }) },
  ])("TF04 keeps an error without a step %j", (error) => {
    expect(trackedMaskErrorSchema.parse(error)).toEqual(error);
  });

  it.each([
    ["a lip-sync code", { code: "no_face", step: "track" }],
    ["a step outside tracking", { code: "failed", step: "generate" }],
    ["no code", { message: "tool_failed", step: "track" }],
    ["an undeclared field", { code: "failed", message: "tool_failed", step: "join", windows: [] }],
  ])("TF05 refuses %s", (_name, error) => {
    expect(trackedMaskErrorSchema.safeParse(error).success).toBe(false);
  });
});
