// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Which cloud a container mini-tool run's usage row names (inner#2181 design
 * 4.7.6 "用量行"; test spec CO-12, CO-13 and X.1 #18: the worker's
 * `run-container-job.ts:225-226` changes with the other three writers).
 *
 * The row names the installed cloud the container ran on; on Cloudflare it
 * stays `cloudflare-container:<op>`, `cloudflare`. The cloud is the worker's own `CLOUD_PROVIDER`, read from
 * core's configuration. The rest of a run is held by
 * `run-container-job.test.ts`, whose stand-ins these cases reuse.
 */

import type * as sharedModule from "@breatic/shared";
import type * as coreModule from "@breatic/core";
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  cloud: { value: "cloudflare" },
  readMiniToolJob: vi.fn(),
  recordServiceCall: vi.fn(),
}));

vi.mock("@breatic/core", async (importOriginal) => {
  /** The deployment's configuration as these cases see it. */
  const config = (): Record<string, unknown> => ({
    INGEST_BASE_URL: "https://ingest.test",
    INGEST_SHARED_SECRET: "s",
    CREDIT_MULTIPLIER: 2,
    CLOUD_PROVIDER: h.cloud.value,
  });
  return {
    ...(await importOriginal<typeof coreModule>()),
    env: new Proxy({}, { get: (_target, prop: string) => config()[prop] }),
    getConfig: config,
    logger: { warn: vi.fn(), error: vi.fn() },
    reportGraceMs: () => 2000,
    getMiniToolsConfig: () => ({
      report_grace_ms: 2000,
      prices: { vcpu_second_usd: 0.00002, memory_gib_second_usd: 0.0000025, disk_gb_second_usd: 0.00000007 },
      classes: { Std1: { instance_type: "standard-1", vcpu: 0.5, memory_gib: 4, disk_gb: 8 } },
      ops: { cut: { container_class: "Std1", precheck_seconds: 300 } },
    }),
  };
});

vi.mock("@breatic/domain", async () => ({
  ...(await import("@domain/agent/completion-waits.js")),
  INGEST_SIDE_EFFECT_EVENTS: (await import("@domain/asset/ingest-report.service.js")).INGEST_SIDE_EFFECT_EVENTS,
  containerCostUsd: (await import("@domain/credit/container-cost.js")).containerCostUsd,
  deploymentCloud: (await import("@domain/credit/container-cost.js")).deploymentCloud,
  creditsForUsd: (usd: number, multiplier: number) => usd * 100 * multiplier,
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

import { miniToolById, type MiniToolSpec } from "@breatic/shared/mini-tools";

import { runContainerJob } from "@worker/handlers/container/run-container-job.js";

const CUT = miniToolById("video.cut") as MiniToolSpec;
const DEADLINE = 1_800_000_000_000;
const INPUT = {
  taskId: "t1",
  userId: "u1",
  projectId: "p1",
  params: { range: { start: 0, end: 2 } },
  sourceKey: "v/src.mp4",
  deadlineAt: DEADLINE,
  waiter: { queue: "tasks", jobId: "t1" },
};
const MEASURED = { storageKey: "video/out.mp4", sha256: "a".repeat(64), sizeBytes: 10, contentType: "video/mp4" };

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(Date, "now").mockReturnValue(DEADLINE - 3_600_000);
  h.readMiniToolJob.mockResolvedValue({ state: "done", outputs: [MEASURED], usage: { wallMs: 10_000, cpuUsec: 4_000_000 } });
});

describe("the usage row of a container mini-tool run", () => {
  it("CO-13: still names cloudflare-container:<op> and cloudflare on a Cloudflare deployment", async () => {
    h.cloud.value = "cloudflare";
    await runContainerJob(CUT, "cut", INPUT);
    expect(h.recordServiceCall).toHaveBeenCalledTimes(1);
    expect(h.recordServiceCall).toHaveBeenCalledWith(expect.objectContaining({ service: "cloudflare-container:cut", provider: "cloudflare" }));
  });
});
