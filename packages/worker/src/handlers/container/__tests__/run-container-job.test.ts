// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * A mini-tool container run (inner#888 §8.1, A13, A14): one job per task
 * however many attempts read it, outputs filed through the report handler,
 * and a charge computed from the run's measured usage.
 */

import type * as sharedModule from "@breatic/shared";
import type * as coreModule from "@breatic/core";
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  steps: [] as Array<{ id: string; status: string; output: Record<string, unknown> }>,
  ensureSteps: vi.fn(),
  recordInline: vi.fn(),
  markDone: vi.fn(),
  markFailed: vi.fn(),
  openContainerOutputs: vi.fn(),
  applyIngestReport: vi.fn(),
  readMiniToolJob: vi.fn(),
  submitMiniToolJob: vi.fn(),
  recordServiceCall: vi.fn(),
  settle: vi.fn(async () => 0),
  now: { value: 0 },
}));

// Each wait moves the clock it waits on, so a round of polling ends by itself.
vi.mock("node:timers/promises", () => ({
  setTimeout: async (ms: number): Promise<void> => {
    h.now.value += ms;
  },
}));

vi.mock("@breatic/core", async (importOriginal) => ({
  // The real side-effect event table imports the asset repository compatibility exports.
  ...(await importOriginal<typeof coreModule>()),
  env: { INGEST_BASE_URL: "https://ingest.test", INGEST_SHARED_SECRET: "s", CREDIT_MULTIPLIER: 2, CLOUD_PROVIDER: "cloudflare" },
  logger: { warn: vi.fn(), error: vi.fn() },
  // The real getter reads core's own config, not this mock's.
  reportGraceMs: () => 2000,
  getMiniToolsConfig: () => ({
    report_grace_ms: 2000,
    prices: { vcpu_second_usd: 0.00002, memory_gib_second_usd: 0.0000025, disk_gb_second_usd: 0.00000007 },
    classes: { Std1: { instance_type: "standard-1", vcpu: 0.5, memory_gib: 4, disk_gb: 8 }, Std4: { instance_type: "standard-4", vcpu: 4, memory_gib: 12, disk_gb: 20 } },
    ops: {
      cut: { container_class: "Std1", precheck_seconds: 300 },
      join: { container_class: "Std1", precheck_seconds: 600 },
    },
  }),
}));

vi.mock("@breatic/domain", async () => ({
  // The real wake-up time, driven by the config mock above.
  ...(await import("@domain/agent/completion-waits.js")),
  // The real names, so a flag's line is the one the worker writes.
  INGEST_SIDE_EFFECT_EVENTS: (await import("@domain/asset/ingest-report.service.js")).INGEST_SIDE_EFFECT_EVENTS,
  // The billing formula itself, so the charge these cases assert is the real one.
  containerCostUsd: (await import("@domain/credit/container-cost.js")).containerCostUsd,
  deploymentCloud: (await import("@domain/credit/container-cost.js")).deploymentCloud,
  creditsForUsd: (usd: number, multiplier: number) => usd * 100 * multiplier,
  createUsageRecorder: () => ({ recordServiceCall: h.recordServiceCall, settle: h.settle }),
  ingestReportService: { applyIngestReport: h.applyIngestReport },
  openContainerOutputs: h.openContainerOutputs,
  upstreamStepRepo: {
    ensureSteps: h.ensureSteps,
    recordInline: h.recordInline,
    markDone: h.markDone,
    markFailed: h.markFailed,
  },
}));

vi.mock("@breatic/shared", async (importOriginal) => ({
  ...(await importOriginal<typeof sharedModule>()),
  readMiniToolJob: h.readMiniToolJob,
  submitMiniToolJob: h.submitMiniToolJob,
}));

import { logger } from "@breatic/core";
import { DEFAULT_TIMEOUT_MS, UploadHttpError } from "@breatic/shared";
import { miniToolById, type MiniToolSpec } from "@breatic/shared/mini-tools";

import { ContainerJobFailed, runContainerJob } from "@worker/handlers/container/run-container-job.js";
import { DeadlinePassed } from "@breatic/shared";
import { StillRunning } from "@worker/handlers/still-running.js";

const CUT = miniToolById("video.cut") as MiniToolSpec;
const INPUT = {
  taskId: "t1",
  userId: "u1",
  projectId: "p1",
  params: { range: { start: 0, end: 2 } },
  sourceKey: "v/src.mp4",
  deadlineAt: 1_800_000_000_000,
  waiter: { queue: "tasks", jobId: "t1" },
};
const OUT = { storageKey: "video/out.mp4", contentType: "video/mp4", coverKey: "video/out.cover.jpg" };
const USAGE = { wallMs: 10_000, cpuUsec: 4_000_000 };
const MEASURED = { storageKey: OUT.storageKey, sha256: "a".repeat(64), sizeBytes: 10, contentType: "video/mp4" };
const REGISTERED = {
  status: "registered",
  assetId: "as1",
  fileUrl: "https://cdn/out.mp4",
  kind: "video",
  coverUrl: null,
  width: 640,
  height: 360,
  durationSeconds: 2,
  mimeType: "video/mp4",
  sizeBytes: 10,
};

const DEADLINE = 1_800_000_000_000;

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
  h.applyIngestReport.mockResolvedValue(REGISTERED);
});

describe("runContainerJob", () => {
  it("submits a job its class does not hold, then files the output and charges the measured usage", async () => {
    h.readMiniToolJob.mockResolvedValueOnce(null).mockResolvedValueOnce({ state: "done", outputs: [MEASURED], usage: USAGE });
    h.submitMiniToolJob.mockResolvedValueOnce({ state: "starting" });

    await expect(runContainerJob(CUT, "cut", INPUT)).rejects.toBeInstanceOf(StillRunning);
    const [result, credits] = await runContainerJob(CUT, "cut", INPUT);

    expect(h.submitMiniToolJob.mock.calls[0]![2]).toMatchObject({
      jobId: "task:t1",
      containerClass: "Std1",
      op: "cut",
      input: { storageKey: "v/src.mp4" },
      outputs: [OUT],
    });
    expect(result).toMatchObject({ outputs: [{ url: "https://cdn/out.mp4", duration_seconds: 2 }] });
    const usd = 10 * (4 * 0.0000025 + 8 * 0.00000007) + 4 * 0.00002;
    expect(credits).toBeCloseTo(usd * 100 * 2, 10);
    expect(h.recordServiceCall).toHaveBeenCalledWith(
      expect.objectContaining({ source: "container", costSource: "computed", costUsd: expect.closeTo(usd, 10) }),
    );
    expect(h.markDone).toHaveBeenCalledWith("s1", { state: "done" });
  });

  // Registering an output can raise flags of its own (a reclaim that could
  // not be queued); this caller is their only account.
  it("writes down every side effect an output's registration raised", async () => {
    h.readMiniToolJob.mockResolvedValueOnce({ state: "done", outputs: [MEASURED], usage: USAGE });
    h.applyIngestReport.mockResolvedValueOnce({ ...REGISTERED, reclaimQueueFailed: true });

    await runContainerJob(CUT, "cut", INPUT);

    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({ key: MEASURED.storageKey }),
      "ingest_report_reclaim_queue_failed",
    );
  });

  // A run billed on its wall time instead of its measured CPU is an estimate ops has to see.
  it("logs an error when the container could not read its CPU usage", async () => {
    h.readMiniToolJob.mockResolvedValueOnce({ state: "done", outputs: [MEASURED], usage: { wallMs: 10_000, cpuUsec: null } });

    await runContainerJob(CUT, "cut", INPUT);

    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({ taskId: "t1", op: "cut" }),
      "container_cpu_usage_missing",
    );
  });

  // A tool whose result count follows its params opens one output per result this run makes.
  it("opens as many outputs as the run's params make for a variable-output tool", async () => {
    const SPLIT: MiniToolSpec = {
      ...CUT,
      id: "video.split",
      params: [{ kind: "list", key: "cuts", item: { min: 0, max: 600, step: 0.1 }, maxItems: 4 }],
      outputs: undefined,
      output: { modality: "video", namePrefix: "PART" },
      outputCount: { kind: "listLength", param: "cuts", plus: 1 },
    } as unknown as MiniToolSpec;
    h.readMiniToolJob.mockResolvedValueOnce(null);
    h.submitMiniToolJob.mockResolvedValueOnce({ state: "starting" });

    await expect(runContainerJob(SPLIT, "cut", { ...INPUT, params: { cuts: [5, 12] } })).rejects.toBeInstanceOf(
      StillRunning,
    );

    const opened = h.openContainerOutputs.mock.calls[0]![0] as { outputs: unknown[] };
    expect(opened.outputs).toEqual(Array.from({ length: 3 }, () => ({ modality: "video", namePrefix: "PART" })));
  });

  // inner#1825 §6.4: a join reads the source and then each further clip, in the order the user set.
  it("submits a join with the clips after the source as extra inputs, in order", async () => {
    const JOIN = { ...CUT, id: "video.join", run: { kind: "container", op: "join" } } as unknown as MiniToolSpec;
    h.readMiniToolJob.mockResolvedValueOnce(null);
    h.submitMiniToolJob.mockResolvedValueOnce({ state: "starting" });

    await expect(
      runContainerJob(JOIN, "join", {
        ...INPUT,
        params: { crossfade: 0 },
        extraKeys: ["v/b.mp4", "v/c.mp4"],
      }),
    ).rejects.toBeInstanceOf(StillRunning);

    expect(h.submitMiniToolJob.mock.calls[0]![2]).toMatchObject({
      op: "join",
      input: { storageKey: "v/src.mp4" },
      extra: [{ storageKey: "v/b.mp4" }, { storageKey: "v/c.mp4" }],
    });
  });

  // A job queued before joins existed carries no extra keys, and is submitted as it always was.
  it("submits a job without extra keys with no extra inputs", async () => {
    h.readMiniToolJob.mockResolvedValueOnce(null);
    h.submitMiniToolJob.mockResolvedValueOnce({ state: "starting" });

    await expect(runContainerJob(CUT, "cut", INPUT)).rejects.toBeInstanceOf(StillRunning);

    expect(h.submitMiniToolJob.mock.calls[0]![2]).not.toHaveProperty("extra");
  });

  // Every task has one ceiling, the one the run read off its rows on the canvas.
  it("gives the job the deadline the run hands it", async () => {
    h.readMiniToolJob.mockResolvedValueOnce(null);
    h.submitMiniToolJob.mockResolvedValueOnce({ state: "starting" });

    await expect(runContainerJob(CUT, "cut", INPUT)).rejects.toBeInstanceOf(StillRunning);

    expect(h.submitMiniToolJob.mock.calls[0]![2]).toMatchObject({ deadlineAt: DEADLINE });
  });

  // The read and the submit wait as long as the job has, plus the room for its
  // last report: `report_grace_ms` past the deadline (inner#1367 §4.8c).
  it("bounds the read and the submit by the job's deadline and the room for its report", async () => {
    h.readMiniToolJob.mockResolvedValueOnce(null);
    h.submitMiniToolJob.mockResolvedValueOnce({ state: "starting" });

    await expect(runContainerJob(CUT, "cut", INPUT)).rejects.toBeInstanceOf(StillRunning);

    const left = DEADLINE + 2000 - h.now.value;
    const read = h.readMiniToolJob.mock.calls[0]![4] as { signal: AbortSignal; timeoutMs: number };
    const submit = h.submitMiniToolJob.mock.calls[0]![3] as { signal: AbortSignal; timeoutMs: number };
    for (const bound of [read, submit]) {
      expect(bound.timeoutMs).toBe(left);
      expect(bound.signal).toBeInstanceOf(AbortSignal);
      expect(bound.signal.aborted).toBe(false);
    }
  });

  // One read per pickup: the job sits delayed in the queue between reads, not in a worker slot.
  // A pickup that arrives after the deadline still takes a report the job left before it.
  it("files a job that ended even when it is read after the deadline", async () => {
    h.steps[0]!.output = { jobId: "task:t1", containerClass: "Std1", deadlineAt: h.now.value - 60_000, outputs: [OUT] };
    h.readMiniToolJob.mockResolvedValueOnce({ state: "done", outputs: [MEASURED], usage: USAGE });

    const [result] = await runContainerJob(CUT, "cut", INPUT);

    expect(result).toMatchObject({ outputs: [{ url: "https://cdn/out.mp4" }] });
  });

  // Reading what ingest holds starts no new work, so a read started 1 ms before the report window ends is not cut at it.
  it("files a job that ended when its read starts 1 ms before the report window ends and takes 5 ms", async () => {
    h.steps[0]!.output = { jobId: "task:t1", containerClass: "Std1", deadlineAt: DEADLINE, outputs: [OUT] };
    h.now.value = DEADLINE + 2 * 1000 - 1;
    // As the real transport: a read that outlasts its bound is aborted with the bound's DeadlinePassed.
    h.readMiniToolJob.mockImplementationOnce(async (_base: string, _secret: string, _class: string, _id: string, bound?: { timeoutMs: number }) => {
      h.now.value += 5;
      if (5 > (bound?.timeoutMs ?? DEFAULT_TIMEOUT_MS)) throw new DeadlinePassed();
      return { state: "done", outputs: [MEASURED], usage: USAGE };
    });

    const [result] = await runContainerJob(CUT, "cut", INPUT);

    expect(result).toMatchObject({ outputs: [{ url: "https://cdn/out.mp4" }] });
    expect(h.submitMiniToolJob).not.toHaveBeenCalled();
  });

  // A retried attempt after a failed step tells the row what the job said, not a generic cause.
  it("fails a retried attempt with the cause the failed step kept", async () => {
    h.steps = [{ id: "s1", status: "failed", output: { error: "no_audio_track" } }];

    await expect(runContainerJob(CUT, "cut", INPUT)).rejects.toMatchObject({ reason: "no_audio_track" });
    expect(h.readMiniToolJob).not.toHaveBeenCalled();
  });

  it("reads the job a previous attempt opened, without opening new outputs or submitting again", async () => {
    h.steps[0]!.output = { jobId: "task:t1", containerClass: "Std1", deadlineAt: Date.now() + 60_000, outputs: [OUT] };
    h.readMiniToolJob.mockResolvedValueOnce({ state: "done", outputs: [MEASURED], usage: USAGE });

    await runContainerJob(CUT, "cut", INPUT);

    expect(h.openContainerOutputs).not.toHaveBeenCalled();
    expect(h.submitMiniToolJob).not.toHaveBeenCalled();
  });

  // The transport already resent the submit three times; the run fails and the user starts it again.
  it("fails the run when the container could not start, submitting once and never again", async () => {
    h.readMiniToolJob.mockResolvedValueOnce(null);
    h.submitMiniToolJob.mockRejectedValueOnce(new UploadHttpError(503, null));

    await expect(runContainerJob(CUT, "cut", INPUT)).rejects.toEqual(new ContainerJobFailed("internal"));
    expect(h.submitMiniToolJob).toHaveBeenCalledOnce();
  });

  // A 503 to the submit is the ingest service refusing it, a container that could not start among the reasons;
  // the ingest service logs which, so the worker names the failed submit and its status.
  it("logs a refused submit as a failed submit carrying its status", async () => {
    h.readMiniToolJob.mockResolvedValueOnce(null);
    h.submitMiniToolJob.mockRejectedValueOnce(new UploadHttpError(503, null));

    await expect(runContainerJob(CUT, "cut", INPUT)).rejects.toEqual(new ContainerJobFailed("internal"));
    expect(logger.error).toHaveBeenCalledWith(expect.objectContaining({ status: 503 }), "mini_tool_job_submit_failed");
    expect(logger.error).not.toHaveBeenCalledWith(expect.anything(), "mini_tool_container_start_refused");
  });

  it("charges nothing for a failed job, and still writes its usage row", async () => {
    h.readMiniToolJob.mockResolvedValueOnce({ state: "failed", reason: "tool_failed", usage: USAGE });

    await expect(runContainerJob(CUT, "cut", INPUT)).rejects.toBeInstanceOf(ContainerJobFailed);
    expect(h.recordServiceCall).toHaveBeenCalledTimes(1);
    expect(h.markFailed).toHaveBeenCalledWith("s1", "tool_failed");
  });

  // inner#2181 design 5.2.3 row 25: a legacy job whose container never reported ends failed internal with no usage.
  it("USG-02: a failed internal report with usage null writes no cost row, marks the step failed internal and fails internal", async () => {
    h.readMiniToolJob.mockResolvedValueOnce({ state: "failed", reason: "internal", usage: null });

    await expect(runContainerJob(CUT, "cut", INPUT)).rejects.toEqual(new ContainerJobFailed("internal"));
    expect(h.recordServiceCall).not.toHaveBeenCalled();
    expect(h.settle).not.toHaveBeenCalled();
    expect(h.markFailed).toHaveBeenCalledOnce();
    expect(h.markFailed).toHaveBeenCalledWith("s1", "internal");
  });

  it.each(["internal", "tool_failed", "expired"])("USG-03, USG-04: a failed %s report that carries usage writes one cost row and fails with that reason", async (reason) => {
    h.readMiniToolJob.mockResolvedValueOnce({ state: "failed", reason, usage: USAGE });

    await expect(runContainerJob(CUT, "cut", INPUT)).rejects.toEqual(new ContainerJobFailed(reason));
    expect(h.recordServiceCall).toHaveBeenCalledOnce();
    expect(h.settle).toHaveBeenCalledOnce();
    expect(h.markFailed).toHaveBeenCalledWith("s1", reason);
  });

  it("USG-03: a done report writes one cost row", async () => {
    h.readMiniToolJob.mockResolvedValueOnce({ state: "done", outputs: [MEASURED], usage: USAGE });

    await runContainerJob(CUT, "cut", INPUT);
    expect(h.recordServiceCall).toHaveBeenCalledOnce();
    expect(h.settle).toHaveBeenCalledOnce();
  });

  // §8.3: a cause the job names, such as a silent source, reaches the task row.
  it("fails with the cause the job named", async () => {
    h.readMiniToolJob.mockResolvedValueOnce({ state: "failed", reason: "no_audio_track", usage: USAGE });

    await expect(runContainerJob(CUT, "cut", INPUT)).rejects.toMatchObject({ reason: "no_audio_track" });
    expect(h.markFailed).toHaveBeenCalledWith("s1", "no_audio_track");
  });

  it("fails with the report handler's reason when an output is refused", async () => {
    h.readMiniToolJob.mockResolvedValueOnce({ state: "done", outputs: [MEASURED], usage: USAGE });
    h.applyIngestReport.mockResolvedValueOnce({ status: "rejected", reason: "unsupported_type" });

    await expect(runContainerJob(CUT, "cut", INPUT)).rejects.toMatchObject({ reason: "unsupported_type" });
    expect(h.markDone).not.toHaveBeenCalled();
  });

  // A job still going past its deadline ran out of time, and settles as
  // expired like any other task (inner#1367).
  it("ends as the deadline's when it passes with the job still running", async () => {
    h.steps[0]!.output = { jobId: "task:t1", containerClass: "Std1", deadlineAt: h.now.value - 10_000, outputs: [OUT] };
    h.readMiniToolJob.mockResolvedValueOnce({ state: "running" });

    await expect(runContainerJob(CUT, "cut", INPUT)).rejects.toBeInstanceOf(DeadlinePassed);
    expect(h.readMiniToolJob).toHaveBeenCalledTimes(1);
  });

  it("fails the run at once when submitting fails for any other reason", async () => {
    h.readMiniToolJob.mockResolvedValueOnce(null);
    h.submitMiniToolJob.mockRejectedValueOnce(new UploadHttpError(400, null));

    const err = await runContainerJob(CUT, "cut", INPUT).catch((e: unknown) => e);
    expect(err).toEqual(new ContainerJobFailed("internal"));
  });
});

describe("runContainerJob — a transparent run (inner#2261)", () => {
  it("opens a WebM output and submits to the class admission froze", async () => {
    h.readMiniToolJob.mockResolvedValueOnce(null);
    h.submitMiniToolJob.mockResolvedValueOnce({ state: "starting" });
    const params = { range: { start: 0, end: 2 }, output_format: "webm", container_class: "Std4" };

    await expect(runContainerJob(CUT, "cut", { ...INPUT, params })).rejects.toBeInstanceOf(StillRunning);

    expect(h.openContainerOutputs.mock.calls[0]![0].outputs).toEqual([{ modality: "video", namePrefix: CUT.outputs![0]!.namePrefix, container: "webm" }]);
    expect(h.submitMiniToolJob.mock.calls[0]![2]).toMatchObject({ containerClass: "Std4", params });
  });

  it("opens a MOV output for a transparent HDR result", async () => {
    h.readMiniToolJob.mockResolvedValueOnce(null);
    h.submitMiniToolJob.mockResolvedValueOnce({ state: "starting" });
    const hdr = miniToolById("video.hdr") as MiniToolSpec;

    await expect(runContainerJob(hdr, "hdr", { ...INPUT, params: { transfer: "pq", output_format: "mov", container_class: "Std4" } })).rejects.toBeInstanceOf(StillRunning);

    expect(h.openContainerOutputs.mock.calls[0]![0].outputs).toEqual([{ modality: "video", namePrefix: hdr.outputs![0]!.namePrefix, container: "mov" }]);
  });

  it("keeps a run queued before the change on its op's class and MP4", async () => {
    h.readMiniToolJob.mockResolvedValueOnce(null);
    h.submitMiniToolJob.mockResolvedValueOnce({ state: "starting" });

    await expect(runContainerJob(CUT, "cut", INPUT)).rejects.toBeInstanceOf(StillRunning);

    expect(h.openContainerOutputs.mock.calls[0]![0].outputs).toEqual([{ modality: "video", namePrefix: CUT.outputs![0]!.namePrefix }]);
    expect(h.submitMiniToolJob.mock.calls[0]![2]).toMatchObject({ containerClass: "Std1" });
  });
});
