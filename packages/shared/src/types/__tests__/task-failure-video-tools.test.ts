// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Execution design §12.3: a failed erase, expand or tracking analysis tells its task row one cause. Five new causes join the
 * vocabulary so `readTaskFailure` reads them back as themselves; each says what happened and what to change.
 */

import { describe, expect, it } from "vitest";

import { encodeTaskFailure, readTaskFailure, TASK_FAILURE_REASONS } from "@shared/types/task-failure.js";

const NEW_CODES = ["erase_rejected", "erase_mismatch", "expand_rejected", "tracking_empty", "tracking_rejected"] as const;

describe("the video tool failure causes (execution design §12.3)", () => {
  it("TR01 the vocabulary holds the five new causes", () => {
    expect(NEW_CODES.filter((code) => !(TASK_FAILURE_REASONS as readonly string[]).includes(code))).toEqual([]);
  });

  it.each(NEW_CODES)("TR02 a row holding %s reads back as that cause", (code) => {
    expect(readTaskFailure(code)).toEqual({ reason: code });
  });

  // The worker writes the bare code through `failedResult`; the same code with a detail still reads as itself.
  it.each(NEW_CODES)("TR03 %s survives encoding with a model name", (code) => {
    const stored = encodeTaskFailure(code, { model: "Bria Video Eraser" });
    expect(readTaskFailure(stored)).toEqual({ reason: code, model: "Bria Video Eraser" });
  });

  // §12.3 rows 6-9: the other causes the mapping writes are already ours.
  it.each(["media_refused", "internal", "tool_failed", "no_audio_track", "over_cap", "empty", "expired"])("TR04 %s stays a known cause", (code) => {
    expect(readTaskFailure(code).reason).toBe(code);
  });
});
