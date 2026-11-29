// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * A planned job's wait after its sub-job announces its end (inner#2072 design 4.14): while the job runs the pickup sleeps
 * until the final check before its reporting window ends, and a completion message promotes it earlier; a read or a
 * submission that still fails after the transport's three sends, or is refused, fails the job at once with no queue retry.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type * as sharedModule from "@breatic/shared";
import type * as coreModule from "@breatic/core";
import type { MiniToolPlanJobRequest } from "@breatic/shared";

const h = vi.hoisted(() => ({ read: vi.fn(), submit: vi.fn(), error: vi.fn(), resumeAtFor: vi.fn(), now: 0 }));
vi.mock("@breatic/shared", async (original) => ({
  ...await original<typeof sharedModule>(), readMiniToolPlanJob: h.read, submitMiniToolPlanJob: h.submit,
}));
vi.mock("@breatic/core", async (original) => ({
  ...await original<typeof coreModule>(),
  env: { INGEST_BASE_URL: "https://ingest.test.invalid", INGEST_SHARED_SECRET: "test-secret" },
  getMiniToolsConfig: () => ({}),
  logger: { error: h.error },
}));
vi.mock("@worker/handlers/final-check.js", () => ({ resumeAtFor: h.resumeAtFor }));

import { HttpRetryError, UploadHttpError } from "@breatic/shared";
import { advanceMiniToolPlanJob, planReportingEnd } from "../advance-plan-job.js";
import { ContainerJobFailed } from "@worker/handlers/container/run-container-job.js";

const DEADLINE = 1792920000000;
const FINAL_CHECK = DEADLINE - 60_000;
const inputId = "20000000-0000-4000-8000-000000000001";
const plan: MiniToolPlanJobRequest = {
  schemaVersion: 2, jobId: "task:T/chunk:3", containerClass: "OriginalClass", deadlineAt: DEADLINE, waiter: { queue: "tasks", jobId: "T" },
  limits: { probeStdoutBytes: 268435456, analysisStdoutBytes: 16777216, stderrTailBytes: 65536 },
  inputs: [{ inputId, storageKey: "source/video.mp4" }],
  outputs: [{ outputIndex: 0, storageKey: "result/frame-0.png", contentType: "image/png", recipe: { kind: "frame", inputId, grid: { fps: { numerator: 25, denominator: 1 }, gridStart: { numerator: 0, denominator: 1 }, frameCount: 96, realFrameCount: 96 }, source: { kind: "original", keyframes: { earliestKeyframeTime: 0, maxKeyframeInterval: 1.92, allKeyframes: false } }, frameIndex: 1, target: { width: 32, height: 18, colorMatrix: "bt709", toneMap: "none", pngBitDepth: 8, alpha: "none" } } }],
};

beforeEach(() => {
  vi.resetAllMocks();
  h.now = DEADLINE - 3_600_000;
  vi.spyOn(Date, "now").mockImplementation(() => h.now);
  h.resumeAtFor.mockReturnValue(FINAL_CHECK);
  h.read.mockResolvedValue({ schemaVersion: 2, state: "running" });
  h.submit.mockResolvedValue({ schemaVersion: 2, state: "starting" });
});
afterEach(() => vi.restoreAllMocks());

describe("a planned job waits for its completion message", () => {
  it.each(["starting", "running"])("sleeps a %s job to the final check before its reporting window ends", async (state) => {
    h.read.mockResolvedValue({ schemaVersion: 2, state });
    await expect(advanceMiniToolPlanJob(plan)).rejects.toMatchObject({ name: "StillRunning", resumeAt: FINAL_CHECK });
    expect(h.resumeAtFor).toHaveBeenCalledWith(planReportingEnd(DEADLINE), h.now);
  });

  it("sleeps a just-submitted job to the same final check", async () => {
    h.read.mockResolvedValue(null);
    await expect(advanceMiniToolPlanJob(plan)).rejects.toMatchObject({ name: "StillRunning", resumeAt: FINAL_CHECK });
  });

  it.each([
    ["a read whose three sends failed", "read", new HttpRetryError("unreachable", 3, new TypeError("fetch failed"))],
    ["a read answered 503", "read", new UploadHttpError(503)],
    ["a read refused 400", "read", new UploadHttpError(400)],
    ["a submission whose three sends failed", "submit", new HttpRetryError("unreachable", 3, new TypeError("fetch failed"))],
    ["a submission refused 409", "submit", new UploadHttpError(409)],
  ] as const)("fails the job at once on %s", async (_name, phase, error) => {
    if (phase === "read") h.read.mockRejectedValue(error);
    else { h.read.mockResolvedValue(null); h.submit.mockRejectedValue(error); }
    const outcome = advanceMiniToolPlanJob(plan);
    await expect(outcome).rejects.toBeInstanceOf(ContainerJobFailed);
    await expect(outcome).rejects.toMatchObject({ reason: "internal" });
    expect(h.error).toHaveBeenCalledWith(expect.objectContaining({ err: error }), expect.any(String));
  });
});
