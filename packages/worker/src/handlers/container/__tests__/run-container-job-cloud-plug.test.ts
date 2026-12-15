// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The usage row of a container mini-tool run on a Cloudflare deployment once
 * cloud-specific facts come through the plug points (inner#2181 design 4.15.1,
 * domain row; test spec PS-12, PS-17 and P3).
 *
 * The row must stay exactly what main writes (`run-container-job.ts:223-230`),
 * a missing CPU reading is still estimated and logged as
 * `container_cpu_usage_missing` (main `:211-213`), and whether to estimate is
 * the domain plug point's answer: the handler no longer compares the cloud
 * with any cloud's name. Domain runs from its source with only its repositories and
 * the usage recorder replaced, so the billing rule is the real one.
 */

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import fc from "fast-check";
import type * as sharedModule from "@breatic/shared";
import type * as coreModule from "@breatic/core";
import type * as domainModule from "@breatic/domain";
import { beforeEach, describe, expect, it, vi } from "vitest";

/** Main's Cloudflare prices (`config/mini-tools.yaml:237-240`). */
const PRICES = { vcpu_second_usd: 0.00002, memory_gib_second_usd: 0.0000025, disk_gb_second_usd: 0.00000007 };
/** `MiniToolContainerStd1` on Cloudflare. */
const STD1 = { instance_type: "standard-1", vcpu: 0.5, memory_gib: 4, disk_gb: 8 };

const h = vi.hoisted(() => ({
  readMiniToolJob: vi.fn(),
  recordServiceCall: vi.fn(),
  logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));

vi.mock("@breatic/core", async (importOriginal) => {
  /** The deployment's configuration as these cases see it. */
  const config = (): Record<string, unknown> => ({
    INGEST_BASE_URL: "https://ingest.test",
    INGEST_SHARED_SECRET: "s",
    CREDIT_MULTIPLIER: 1,
    CLOUD_PROVIDER: "cloudflare",
  });
  // Every op, whatever its name, runs on Std1 for 300 s, as `crop` does in main's config.
  const ops = new Proxy({}, { get: () => ({ container_class: "MiniToolContainerStd1", precheck_seconds: 300 }) });
  return {
    ...(await importOriginal<typeof coreModule>()),
    env: new Proxy({}, { get: (_target, prop: string) => config()[prop] }),
    getConfig: config,
    logger: h.logger,
    reportGraceMs: () => 2000,
    getMiniToolsConfig: () => ({ report_grace_ms: 2000, prices: PRICES, classes: { MiniToolContainerStd1: STD1 }, ops }),
  };
});

vi.mock("@breatic/domain", async (importOriginal) => ({
  ...(await importOriginal<typeof domainModule>()),
  createUsageRecorder: () => ({ recordServiceCall: h.recordServiceCall, settle: async () => 0 }),
  ingestReportService: {
    applyIngestReport: vi.fn(async () => ({
      status: "registered", assetId: "as1", fileUrl: "https://cdn/out.mp4", kind: "video", coverUrl: null,
      width: 640, height: 360, durationSeconds: 2, mimeType: "video/mp4", sizeBytes: 10,
    })),
  },
  openContainerOutputs: vi.fn(async () => [{ storageKey: "video/out.mp4", contentType: "video/mp4", coverKey: "video/out.cover.jpg" }]),
  upstreamStepRepo: {
    ensureSteps: vi.fn(async () => [{ id: "s1", status: "pending", output: {} }]),
    recordInline: vi.fn(async () => undefined),
    markDone: vi.fn(async () => undefined),
    markFailed: vi.fn(async () => undefined),
  },
}));

vi.mock("@breatic/shared", async (importOriginal) => ({
  ...(await importOriginal<typeof sharedModule>()),
  readMiniToolJob: h.readMiniToolJob,
  submitMiniToolJob: vi.fn(),
}));

import { miniToolById, type ContainerOp, type MiniToolSpec } from "@breatic/shared/mini-tools";

import { ContainerJobFailed, runContainerJob } from "@worker/handlers/container/run-container-job.js";

const CROP = miniToolById("video.crop") as MiniToolSpec;
const DEADLINE = 1_800_000_000_000;
const INPUT = {
  taskId: "t1",
  userId: "u1",
  projectId: "p1",
  params: {},
  sourceKey: "v/src.mp4",
  deadlineAt: DEADLINE,
  waiter: { queue: "tasks", jobId: "t1" },
};
const MEASURED = { storageKey: "video/out.mp4", sha256: "a".repeat(64), sizeBytes: 10, contentType: "video/mp4" };

/**
 * Have the container report a finished crop with this usage.
 * @param usage - What the container measured.
 * @param usage.wallMs - Wall time in milliseconds.
 * @param usage.cpuUsec - CPU time in microseconds, or null when it was not read.
 */
function doneWith(usage: { wallMs: number; cpuUsec: number | null }): void {
  h.readMiniToolJob.mockResolvedValue({ state: "done", outputs: [MEASURED], usage });
}

/**
 * The calls that logged a missing CPU reading.
 * @returns Their arguments.
 */
function cpuMissingLogs(): unknown[][] {
  return h.logger.error.mock.calls.filter((call) => call[1] === "container_cpu_usage_missing");
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(Date, "now").mockReturnValue(DEADLINE - 3_600_000);
});

describe("the usage row of a container mini-tool run on Cloudflare", () => {
  it("PS-12 writes exactly one row naming cloudflare-container:crop and cloudflare at the Cloudflare cost", async () => {
    doneWith({ wallMs: 10_000, cpuUsec: 2_000_000 });

    await runContainerJob(CROP, "crop", INPUT);

    expect(h.recordServiceCall).toHaveBeenCalledTimes(1);
    expect(h.recordServiceCall.mock.calls[0]![0]).toEqual({
      source: "container",
      service: "cloudflare-container:crop",
      provider: "cloudflare",
      requests: 1,
      costUsd: expect.closeTo(0.0001456, 15),
      costSource: "computed",
    });
  });

  it("PS-17 estimates and logs a missing CPU reading because the plug point says to, and the handler compares the cloud with no name", async () => {
    const { cloudflare } = await import("@domain/cloud/cloudflare.js");
    expect(cloudflare.estimatesMissingCpu).toBe(true);

    doneWith({ wallMs: 10_000, cpuUsec: null });
    await runContainerJob(CROP, "crop", INPUT);
    expect(cpuMissingLogs()).toHaveLength(1);
    expect(cpuMissingLogs()[0]![0]).toEqual({ taskId: "t1", op: "crop", containerClass: "MiniToolContainerStd1", wallMs: 10_000 });

    vi.clearAllMocks();
    doneWith({ wallMs: 10_000, cpuUsec: 1 });
    await runContainerJob(CROP, "crop", INPUT);
    expect(cpuMissingLogs()).toHaveLength(0);

    const source = readFileSync(fileURLToPath(new URL("../run-container-job.ts", import.meta.url)), "utf8");
    expect(source).not.toMatch(/(?:cloud|CLOUD_PROVIDER)[\w.]*\s*[!=]==?\s*["'`]|["'`][\w-]*["'`]\s*[!=]==?\s*[\w.]*(?:cloud|CLOUD_PROVIDER)/i);
  });

  it("P3 (property) the row's service is cloudflare-container:<op> and its provider cloudflare, whatever the op", async () => {
    await fc.assert(
      fc.asyncProperty(fc.string({ minLength: 1 }), async (op) => {
        h.recordServiceCall.mockClear();
        // A failed run still writes its row, and needs no outputs filed.
        h.readMiniToolJob.mockResolvedValue({ state: "failed", outputs: [], reason: "tool_failed", usage: { wallMs: 1000, cpuUsec: 1000 } });
        await expect(runContainerJob(CROP, op as ContainerOp, INPUT)).rejects.toBeInstanceOf(ContainerJobFailed);
        expect(h.recordServiceCall).toHaveBeenCalledTimes(1);
        const row = h.recordServiceCall.mock.calls[0]![0] as { service: string; provider: string };
        expect(row.service).toBe(`cloudflare-container:${op}`);
        expect(row.provider).toBe("cloudflare");
      }),
    );
  });
});
