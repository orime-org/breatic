// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The process's in-process media runner, kept for the voice-samples
 * maintenance script (#1532 design 4.10): built once, with the reading limit
 * and the poll pace. A model task runs as an ai_ instance instead
 * (`aigc-callback.test.ts`).
 */

import { describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ createMediaRunner: vi.fn() }));

vi.mock("@breatic/core", () => ({
  getWorkerConfig: () => ({ poll_interval: 5000 }),
  getUnderstandConfig: () => ({ max_media_bytes: 20_000_000 }),
}));
vi.mock("@breatic/domain", () => ({ provider: () => ({ name: "the-provider" }) }));
vi.mock("@breatic/provider/media", () => ({ createMediaRunner: h.createMediaRunner }));

import { mediaRunner } from "@worker/handlers/model-task.js";

describe("mediaRunner", () => {
  it("builds the process's one media runner once, with the reading limit and the poll pace", () => {
    h.createMediaRunner.mockReturnValue({ name: "runner" });

    expect(mediaRunner()).toBe(mediaRunner());

    expect(h.createMediaRunner).toHaveBeenCalledTimes(1);
    expect(h.createMediaRunner).toHaveBeenCalledWith({ name: "the-provider" }, { mediaLimits: { maxMediaBytes: 20_000_000 }, pollIntervalMs: 5000 });
  });
});
