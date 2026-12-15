// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * How a container mini-tool waits once its job is accepted (inner#2072 design 4.3, 4.4, acceptance items 1 and 6).
 *
 * The job is submitted naming its waiter, the task's own queue job (`{ queue: "tasks", jobId }`), so the Durable
 * Object's completion message wakes it. Between the submit and that message the task sleeps as a remote wait until
 * its final check: `final_check_lead_ms` before the container path's deadline, which includes the grace for the last
 * report (`deadlineAt + report_grace_ms`). Woken, it reads the report once; a job still running at or after
 * the final check is rechecked every poll interval. A read or a submit that fails, or that the Worker still answers
 * 503 to (the container refused to start), was sent three times by the transport already, so the run fails at once
 * (`ContainerJobFailed`, which settles without a queue retry), calling once. The submit carries `completion_retention_ms`, so the
 * job's messages expire in the outbox like every other source's when nobody acknowledges them (design 4.1).
 */

import type * as sharedModule from "@breatic/shared";
import type * as coreModule from "@breatic/core";
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  steps: [] as Array<{ id: string; status: string; output: Record<string, unknown> }>,
  ensureSteps: vi.fn(),
  recordInline: vi.fn(),
  openContainerOutputs: vi.fn(),
  readMiniToolJob: vi.fn(),
  submitMiniToolJob: vi.fn(),
  now: { value: 0 },
}));

/** The worker's poll interval. */
const POLL = 1_000;
/** How long past its deadline a job's last report may still arrive. */
const GRACE = 2_000;
const LEAD = 60_000;
/** How long the ingest Worker keeps a completion message nobody acknowledged. */
const RETENTION = 604_800_000;

vi.mock("@breatic/core", async (importOriginal) => ({
  ...(await importOriginal<typeof coreModule>()),
  env: { INGEST_BASE_URL: "https://ingest.test", INGEST_SHARED_SECRET: "s", CREDIT_MULTIPLIER: 1 },
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
  getWorkerConfig: () => ({ poll_interval: POLL, lock_duration_ms: 30_000, completion_retention_ms: RETENTION }),
  getNodeTaskConfig: () => ({ default_budget_ms: 7_200_000, final_check_lead_ms: LEAD }),
  // The real getter reads core's own config, not this mock's.
  reportGraceMs: () => GRACE,
  getMiniToolsConfig: () => ({
    report_grace_ms: GRACE,
    prices: { vcpu_second_usd: 0.00002, memory_gib_second_usd: 0.0000025, disk_gb_second_usd: 0.00000007 },
    classes: { Std1: { instance_type: "standard-1", vcpu: 0.5, memory_gib: 4, disk_gb: 8 } },
    ops: { cut: { container_class: "Std1", precheck_seconds: 300 } },
  }),
}));

vi.mock("@breatic/domain", async () => ({
  // The real wake-up time, driven by the config mock above.
  ...(await import("@domain/agent/completion-waits.js")),
  INGEST_SIDE_EFFECT_EVENTS: (await import("@domain/asset/ingest-report.service.js")).INGEST_SIDE_EFFECT_EVENTS,
  containerCostUsd: (await import("@domain/credit/container-cost.js")).containerCostUsd,
  deploymentCloud: (await import("@domain/credit/container-cost.js")).deploymentCloud,
  creditsForUsd: (usd: number) => usd,
  createUsageRecorder: () => ({ recordServiceCall: vi.fn(), settle: async () => 0 }),
  ingestReportService: { applyIngestReport: vi.fn() },
  openContainerOutputs: h.openContainerOutputs,
  upstreamStepRepo: { ensureSteps: h.ensureSteps, recordInline: h.recordInline, markDone: vi.fn(), markFailed: vi.fn() },
}));

vi.mock("@breatic/shared", async (importOriginal) => ({
  ...(await importOriginal<typeof sharedModule>()),
  readMiniToolJob: h.readMiniToolJob,
  submitMiniToolJob: h.submitMiniToolJob,
}));

import { UploadHttpError } from "@breatic/shared";
import { miniToolById, type MiniToolSpec } from "@breatic/shared/mini-tools";

import { ContainerJobFailed, runContainerJob } from "@worker/handlers/container/run-container-job.js";

const CUT = miniToolById("video.cut") as MiniToolSpec;
const DEADLINE = 1_800_000_000_000;
/** The container path's deadline: the job's own plus the room for its last report. */
const ENDS_AT = DEADLINE + GRACE;
const FINAL_CHECK = ENDS_AT - LEAD;
const WAITER = { queue: "tasks", jobId: "job-7" };
const OUT = { storageKey: "video/out.mp4", contentType: "video/mp4", coverKey: "video/out.cover.jpg" };
const INPUT = {
  taskId: "t1",
  userId: "u1",
  projectId: "p1",
  params: { range: { start: 0, end: 2 } },
  sourceKey: "v/src.mp4",
  deadlineAt: DEADLINE,
  waiter: WAITER,
};

/** The step a previous pickup wrote, so this pickup reads the job instead of opening it. */
function heldStep(): void {
  h.steps[0]!.output = { jobId: "task:t1", containerClass: "Std1", deadlineAt: DEADLINE, outputs: [OUT] };
}

beforeEach(() => {
  vi.clearAllMocks();
  h.now.value = DEADLINE - 3_600_000;
  vi.spyOn(Date, "now").mockImplementation(() => h.now.value);
  h.steps = [{ id: "s1", status: "pending", output: {} }];
  h.ensureSteps.mockImplementation(async () => h.steps);
  h.recordInline.mockImplementation(async (_id: string, output: Record<string, unknown>) => {
    h.steps[0]!.output = { ...h.steps[0]!.output, ...output };
  });
  h.openContainerOutputs.mockResolvedValue([OUT]);
});

describe("a container mini-tool waiting on its job", () => {
  it("submits the job naming the task's own queue job as its waiter", async () => {
    h.readMiniToolJob.mockResolvedValueOnce(null);
    h.submitMiniToolJob.mockResolvedValueOnce({ state: "starting" });

    await runContainerJob(CUT, "cut", INPUT).catch(() => undefined);

    expect(h.submitMiniToolJob).toHaveBeenCalledOnce();
    expect(h.submitMiniToolJob.mock.calls[0]![2]).toMatchObject({ waiter: WAITER });
  });

  it("submits the job with the completion retention, so its messages expire when nobody takes them", async () => {
    h.readMiniToolJob.mockResolvedValueOnce(null);
    h.submitMiniToolJob.mockResolvedValueOnce({ state: "starting" });

    await runContainerJob(CUT, "cut", INPUT).catch(() => undefined);

    expect(h.submitMiniToolJob.mock.calls[0]![2]).toMatchObject({ retentionMs: RETENTION });
  });

  it("submits the job with the task budget, which an audio output's waveform read takes from its own start", async () => {
    h.readMiniToolJob.mockResolvedValueOnce(null);
    h.submitMiniToolJob.mockResolvedValueOnce({ state: "starting" });

    await runContainerJob(CUT, "cut", INPUT).catch(() => undefined);

    expect(h.submitMiniToolJob.mock.calls[0]![2]).toMatchObject({ budgetMs: 7_200_000 });
  });

  it("sleeps an accepted job as a remote wait until the final check before its deadline and grace", async () => {
    h.readMiniToolJob.mockResolvedValueOnce(null);
    h.submitMiniToolJob.mockResolvedValueOnce({ state: "starting" });

    await expect(runContainerJob(CUT, "cut", INPUT)).rejects.toMatchObject({ resumeAt: FINAL_CHECK });
  });

  // Woken early (a progress message, a retry) the task reads once and goes back to sleep, not to a 5-second poll.
  it("reads a running job once when woken before the final check and sleeps again until it", async () => {
    heldStep();
    h.readMiniToolJob.mockResolvedValueOnce({ state: "running" });

    await expect(runContainerJob(CUT, "cut", INPUT)).rejects.toMatchObject({ resumeAt: FINAL_CHECK });
    expect(h.readMiniToolJob).toHaveBeenCalledOnce();
    expect(h.submitMiniToolJob).not.toHaveBeenCalled();
  });

  it("rechecks a job still running at the final check every poll interval, as a remote wait", async () => {
    heldStep();
    h.now.value = FINAL_CHECK;
    h.readMiniToolJob.mockResolvedValueOnce({ state: "running" });

    await expect(runContainerJob(CUT, "cut", INPUT)).rejects.toMatchObject({ resumeAt: FINAL_CHECK + POLL });
  });

  // The transport already resent the submit; a container that still refused to start fails the run.
  it("fails the run at once when the container refused to start, submitting once", async () => {
    h.readMiniToolJob.mockResolvedValueOnce(null);
    h.submitMiniToolJob.mockRejectedValue(new UploadHttpError(503, null));

    await expect(runContainerJob(CUT, "cut", INPUT)).rejects.toEqual(new ContainerJobFailed("internal"));
    expect(h.submitMiniToolJob).toHaveBeenCalledOnce();
  });

  it("fails the run at once when the report read fails, reading once", async () => {
    heldStep();
    h.readMiniToolJob.mockRejectedValue(new TypeError("fetch failed"));

    await expect(runContainerJob(CUT, "cut", INPUT)).rejects.toEqual(new ContainerJobFailed("internal"));
    expect(h.readMiniToolJob).toHaveBeenCalledOnce();
  });

  it("fails the run at once when the submit fails, submitting once", async () => {
    h.readMiniToolJob.mockResolvedValueOnce(null);
    h.submitMiniToolJob.mockRejectedValue(new UploadHttpError(502, null));

    await expect(runContainerJob(CUT, "cut", INPUT)).rejects.toEqual(new ContainerJobFailed("internal"));
    expect(h.submitMiniToolJob).toHaveBeenCalledOnce();
  });
});
