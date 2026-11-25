// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * A run whose upstream work is still going when a pickup ends (inner#888
 * §8.1, inner#1337).
 *
 * The run gives its worker slot back and comes back later, without spending
 * one of the queue's attempts: a container job or an upstream prediction may
 * run for the whole two-hour task budget. A run past that budget ends once,
 * as expired, and the node's row says so.
 *
 * No real Redis / DB — everything is mocked.
 */

import { vi, describe, it, expect, beforeEach } from "vitest";
import type { StoredAsset } from "@breatic/domain";

const h = vi.hoisted(() => {
  /** Stand-in for the real class, matched by `instanceof` in the dispatcher. */
  class StillRunning extends Error {
    constructor(readonly resumeAt: number) {
      super("still running");
    }
  }
  /** Stand-in for a container job the Durable Object ended as failed. */
  class ContainerJobFailed extends Error {}
  return {
    StillRunning,
    ContainerJobFailed,
    warn: vi.fn(),
    runContainerJob: vi.fn(),
    launchSpecFor: vi.fn(),
    taskDeadline: vi.fn(),
    markFailed: vi.fn(),
    moveToDelayed: vi.fn(),
    getByIdInternal: vi.fn(),
    resolveRegisteredProjectMedia: vi.fn<(_projectId: string, url: string) => Promise<StoredAsset>>(),
    markCompletedAndBill: vi.fn(),
    markRunning: vi.fn(),
    settleTaskForNode: vi.fn(),
    updateData: vi.fn(),
    info: vi.fn(),
    slotFull: { value: false },
    understandMediaAt: vi.fn(),
  };
});

vi.mock("@worker/handlers/still-running.js", () => ({
  StillRunning: h.StillRunning,
}));
vi.mock("@worker/handlers/task-deadline.js", () => ({ taskDeadline: h.taskDeadline }));
vi.mock("@worker/handlers/container/run-container-job.js", () => ({
  ContainerJobFailed: h.ContainerJobFailed,
  runContainerJob: h.runContainerJob,
}));
vi.mock("@worker/handlers/model-task.js", () => ({ launchSpecFor: h.launchSpecFor }));
// A model run is an ai_ instance (#1532 design 4.7): created on its first pickup, which then sleeps to its final check.
vi.mock("@worker/handlers/aigc/ai-instance.js", () => ({
  createAiInstance: vi.fn(async () => undefined),
  readAiInstance: vi.fn(),
  terminateAiInstance: vi.fn(),
}));
vi.mock("@worker/services/project-media.service.js", () => ({
  resolveRegisteredProjectMedia: h.resolveRegisteredProjectMedia,
}));
vi.mock("@worker/handlers/understand-slots.js", () => ({
  withUnderstandSlot: async <T>(read: () => Promise<T>): Promise<T> => {
    if (h.slotFull.value) throw new h.StillRunning(DEADLINE - 60_000);
    return read();
  },
}));
vi.mock("@breatic/core", () => ({
  // Product analytics (inner#1442) runs the job under its consent and reports
  // milestones; neither is what these cases are about.
  runWithConsent: (_consent: unknown, fn: () => unknown) => fn(),
  reportCollaboratorFirstAction: vi.fn(async () => undefined),
  serverAnalyticsWanted: vi.fn(() => false),
  trackServerEvent: vi.fn(),
  projectsRepo: { findOwnerStudioId: vi.fn(async () => undefined) },
  getStreamRedis: vi.fn(() => ({})),
  getWorkerConfig: vi.fn(() => ({ poll_interval: 3_000 })),
  getNodeTaskConfig: vi.fn(() => ({ default_budget_ms: 7_200_000, final_check_lead_ms: 60_000 })),
  getAgentConfig: vi.fn(() => ({})),
  projectActivitiesRepo: {
    insertGenerationFailedIfAbsent: vi.fn(),
    upsertGenerationSucceeded: vi.fn(),
  },
  publishActivityNew: vi.fn(),
  getStorageAdapter: vi.fn(async () => ({ keyFromUrl: () => "video/out.mp4" })),
  getRawEnvVar: vi.fn(),
  getUnderstandConfig: vi.fn(() => ({})),
  storageKey: vi.fn(),
  env: {},
  NotFoundError: class extends Error {},
  logger: { info: h.info, warn: h.warn, error: vi.fn(), debug: vi.fn() },
}));
vi.mock("@breatic/domain", async () => ({
  // The real wake-up time, driven by the config mock above.
  ...(await import("@domain/agent/completion-waits.js")),
  // The real judgement: the case below is about the ending it gives.
  failureOutcome: (await import("@domain/node-task/failure-outcome.js")).failureOutcome,
  buildAgentConfig: vi.fn(),
  generateTextRetry: vi.fn(),
  taskService: {
    markFailed: h.markFailed,
    markRunning: h.markRunning,
    getByIdInternal: h.getByIdInternal,
    recordProviderResult: vi.fn(),
    markCompletedAndBill: h.markCompletedAndBill,
  },
  taskRepo: { recordCallbackMode: vi.fn(async () => undefined) },
  openAigcOutputs: vi.fn(async () => [{ storageKey: "image/out.png", contentType: "image/png" }]),
  modelCatalog: { getModelCatalog: () => ({ image: [], video: [], audio: [], tts: [], three_d: [] }) },
  upstreamStepRepo: { failOpenSteps: vi.fn() },
  assetService: { resolveOwnerStudioId: vi.fn(async () => "studio-1") },
  creditLotService: {},
  creditHoldService: { releaseHold: vi.fn(async () => undefined) },
  creditsForUsd: vi.fn(() => 0),
  toChargeCredits: (credits: number) => credits,
  nodeHistoryService: { recordGenerationFailure: vi.fn() },
  settleTaskForNode: h.settleTaskForNode,
  understandMediaAt: h.understandMediaAt,
  readingLimitsUntil: (await import("@domain/understand/limits-until.js")).readingLimitsUntil,
  MediaUnavailable: class extends Error {},
  // Carries the kind the failure reading keys on, as the real class does.
  UnderstandRefused: class extends Error {
    readonly blocked = false;
    constructor(readonly status: number, readonly detail: string, readonly kind: string) {
      super(detail);
    }
  },
  LongMediaBatchFailureError: class extends Error {},
  createUsageRecorder: () => ({ recordServiceCall: vi.fn(), awaitingLookup: () => [], settle: async () => 0 }),
  UNDERSTAND_PINS: {},
  extractPromptText: vi.fn(),
}));

import { DelayedError, type Job } from "bullmq";

import { LongMediaBatchFailureError, openAigcOutputs, taskRepo, UnderstandRefused } from "@breatic/domain";
import { DeadlinePassed } from "@breatic/shared";
import { createAiInstance } from "@worker/handlers/aigc/ai-instance.js";
import { runTask } from "@worker/handlers/dispatch.js";

const DEADLINE = 1_800_000_000_000;
const CREATED = new Date(DEADLINE - 7_200_000);

/**
 * A job as the queue hands it over.
 * @param data - What differs from a canvas image generation.
 * @param attemptsMade - Attempts already spent.
 * @returns The job.
 */
function jobOf(data: Record<string, unknown>, attemptsMade = 0): Job {
  return {
    id: "job-1",
    attemptsMade,
    stalledCounter: 0,
    opts: { attempts: 3 },
    moveToDelayed: h.moveToDelayed,
    updateData: h.updateData,
    extendLock: async () => 1,
    data: {
      taskId: "task-1",
      taskType: "image",
      userId: "user-1",
      projectId: "proj-1",
      spaceId: "space-1",
      params: { prompt: "a cat" },
      model: "nano-banana-2",
      targetNodeIds: ["node-1"],
      ...data,
    },
  } as unknown as Job;
}

/**
 * A container mini-tool job.
 * @param attemptsMade - Attempts already spent.
 * @returns The job.
 */
function containerJob(attemptsMade = 0): Job {
  return jobOf(
    { taskType: "video", model: undefined, params: {}, source: "mini_tool", toolId: "video.cut", sourceKey: "v/src.mp4" },
    attemptsMade,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.restoreAllMocks();
  h.markFailed.mockResolvedValue(true);
  h.slotFull.value = false;
  h.getByIdInternal.mockResolvedValue({
    createdAt: CREATED,
    billedAt: null,
    providerResultUrl: null,
  });
  h.markRunning.mockResolvedValue(new Date());
  h.taskDeadline.mockResolvedValue(DEADLINE);
  h.resolveRegisteredProjectMedia.mockImplementation(async (_projectId, fileUrl) => ({
    assetId: "asset-video",
    fileUrl,
    kind: "video",
    coverUrl: null,
    width: null,
    height: null,
    durationSeconds: null,
    mimeType: "video/mp4",
    sizeBytes: 10,
  }));
  h.runContainerJob.mockRejectedValue(new h.StillRunning(DEADLINE - 60_000));
  h.launchSpecFor.mockResolvedValue({ spec: {}, sealedKeys: "sealed" });
});

describe("a container job still running when a pickup ends", () => {
  it("comes back at the time the container run named, without spending an attempt", async () => {
    await expect(runTask(containerJob(), "lock-token")).rejects.toBeInstanceOf(DelayedError);

    expect(h.moveToDelayed).toHaveBeenCalledWith(DEADLINE - 60_000, "lock-token");
  });

  // A container job keeps its id across pickups, so no pickup can bill the upstream twice.
  it("raises no duplicate-cost warning when a retried container job comes back", async () => {
    await expect(runTask(containerJob(1), "lock-token")).rejects.toBeInstanceOf(DelayedError);

    expect(h.warn).not.toHaveBeenCalledWith(expect.anything(), "provider_reinvoked_on_retry_potential_duplicate_cost");
  });

  it("leaves the task running, not failed", async () => {
    await expect(runTask(containerJob(), "lock-token")).rejects.toBeInstanceOf(DelayedError);

    expect(h.markFailed).not.toHaveBeenCalled();
  });

  // A run picked up many times is one run: its duration starts at the first pickup.
  it("records the duration from the start markRunning keeps, not from the last pickup", async () => {
    h.markRunning.mockResolvedValue(new Date(Date.now() - 600_000));
    h.getByIdInternal.mockResolvedValue({ status: "running", startedAt: new Date(), billedAt: null, providerResultUrl: null });
    h.runContainerJob.mockResolvedValue([{ outputs: [{ url: "https://cdn/out.mp4" }], cost: 0 }, 1]);

    await runTask(containerJob(), "lock-token").catch(() => undefined);

    const [, , , durationMs] = h.markCompletedAndBill.mock.calls[0]! as [string, unknown, number, number];
    expect(durationMs).toBeGreaterThanOrEqual(600_000);
  });
});

describe("an upstream prediction still running when a pickup ends", () => {
  it("comes back at the time the poll named, without spending an attempt", async () => {
    await expect(runTask(jobOf({}), "lock-token")).rejects.toBeInstanceOf(DelayedError);

    expect(h.moveToDelayed).toHaveBeenCalledWith(DEADLINE - 60_000, "lock-token");
    expect(h.markFailed).not.toHaveBeenCalled();
  });

  it("hands the task's deadline to the steps of a canvas generation", async () => {
    await runTask(jobOf({}), "lock-token").catch(() => undefined);

    expect(h.taskDeadline).toHaveBeenCalledWith("task-1", CREATED);
    expect(h.launchSpecFor.mock.calls[0]![0]).toMatchObject({ taskId: "task-1", deadlineAt: DEADLINE });
  });

  it("hands the task's deadline to a container job", async () => {
    await runTask(containerJob(), "lock-token").catch(() => undefined);

    expect(h.runContainerJob.mock.calls[0]![2]).toMatchObject({ taskId: "task-1", deadlineAt: DEADLINE });
  });

  // inner#1825 §6.4: the route queues a join's further clips beside its source.
  it("hands a container job the extra keys the queue carried, in order", async () => {
    await runTask(
      jobOf({ taskType: "video", model: undefined, params: {}, source: "mini_tool", toolId: "video.cut", sourceKey: "v/a.mp4", extraKeys: ["v/b.mp4", "v/c.mp4"] }),
      "lock-token",
    ).catch(() => undefined);

    expect(h.runContainerJob.mock.calls[0]![2]).toMatchObject({ sourceKey: "v/a.mp4", extraKeys: ["v/b.mp4", "v/c.mp4"] });
  });

  it("hands a container job queued without extra keys none", async () => {
    await runTask(containerJob(), "lock-token").catch(() => undefined);

    expect(h.runContainerJob.mock.calls[0]![2]).not.toHaveProperty("extraKeys");
  });

  it("hands the task's deadline to the steps of a model mini-tool", async () => {
    await runTask(jobOf({ source: "mini_tool", toolId: "image.remove-bg", model: undefined }), "lock-token").catch(
      () => undefined,
    );

    expect(h.launchSpecFor.mock.calls[0]![0]).toMatchObject({ taskId: "task-1", deadlineAt: DEADLINE });
  });

  // The instance is running by now: only a later pickup, which concludes it
  // expired, terminates it (#1532).
  it("puts a generation back on the queue when the deadline arrives after its instance started", async () => {
    vi.spyOn(Date, "now").mockReturnValue(DEADLINE - 120_000);
    vi.mocked(createAiInstance).mockImplementationOnce(async () => {
      vi.spyOn(Date, "now").mockReturnValue(DEADLINE);
    });

    await expect(runTask(jobOf({}, 0), "lock-token")).rejects.toBeInstanceOf(DelayedError);

    expect(vi.mocked(createAiInstance)).toHaveBeenCalledOnce();
    expect(h.moveToDelayed).toHaveBeenCalledOnce();
    expect(h.markFailed).not.toHaveBeenCalled();
    expect(h.settleTaskForNode).not.toHaveBeenCalled();
    vi.restoreAllMocks();
  });

  it("puts a container job back on the queue past the task deadline: the container judges its own, with a grace", async () => {
    vi.spyOn(Date, "now").mockReturnValue(DEADLINE + 1);

    await expect(runTask(containerJob(), "lock-token")).rejects.toBeInstanceOf(DelayedError);
    vi.restoreAllMocks();
  });

  it("fails a run whose task row is gone, without putting it back on the queue", async () => {
    h.taskDeadline.mockRejectedValue(new Error("task task-1 has no row to run against"));

    await runTask(jobOf({}, 2), "lock-token").catch(() => undefined);

    expect(h.launchSpecFor).not.toHaveBeenCalled();
    expect(h.moveToDelayed).not.toHaveBeenCalled();
    expect(h.markFailed).toHaveBeenCalled();
  });
});

describe("a run past its two-hour deadline", () => {
  beforeEach(() => {
    h.launchSpecFor.mockRejectedValue(new DeadlinePassed());
  });

  it("settles on the first attempt that finds it, with attempts still left", async () => {
    const result = await runTask(jobOf({}, 0), "lock-token");

    expect(result).toMatchObject({ failed: true, reason: "expired" });
    expect(h.moveToDelayed).not.toHaveBeenCalled();
  });

  it("settles the node's row as expired, not failed", async () => {
    await runTask(jobOf({}, 0), "lock-token");

    expect(h.settleTaskForNode).toHaveBeenCalledWith(
      expect.anything(),
      expect.any(String),
      expect.objectContaining({ taskId: "task-1", nodeId: "node-1", outcome: "expired" }),
    );
  });

  it("settles a model mini-tool's row as expired too", async () => {
    await runTask(jobOf({ source: "mini_tool", toolId: "image.remove-bg", model: undefined }, 0), "lock-token");

    expect(h.settleTaskForNode).toHaveBeenCalledWith(
      expect.anything(),
      expect.any(String),
      expect.objectContaining({ outcome: "expired" }),
    );
  });

  // A call on the chain is bounded by the deadline itself (inner#1367), so the
  // failure that ends it there is whatever the cut call threw. The ending is
  // the deadline's all the same.
  it("settles a failure that arrives once the deadline has come as expired", async () => {
    h.launchSpecFor.mockImplementation(async () => {
      vi.spyOn(Date, "now").mockReturnValue(DEADLINE);
      throw new Error("http request to https://vendor/ was cancelled by its caller");
    });

    await runTask(jobOf({}, 2), "lock-token").catch(() => undefined);

    expect(h.settleTaskForNode).toHaveBeenCalledWith(
      expect.anything(),
      expect.any(String),
      expect.objectContaining({ outcome: "expired" }),
    );
    vi.restoreAllMocks();
  });

  // The Durable Object ends a container job at the task's deadline and reports
  // it failed; that ending is the deadline's.
  it("settles a container job the Durable Object ended at the deadline as expired", async () => {
    h.runContainerJob.mockImplementation(async () => {
      vi.spyOn(Date, "now").mockReturnValue(DEADLINE);
      throw new h.ContainerJobFailed("tool_failed");
    });

    await runTask(containerJob(), "lock-token").catch(() => undefined);

    expect(h.settleTaskForNode).toHaveBeenCalledWith(
      expect.anything(),
      expect.any(String),
      expect.objectContaining({ outcome: "expired" }),
    );
    vi.restoreAllMocks();
  });

  it("settles any other failure as failed", async () => {
    h.launchSpecFor.mockRejectedValue(new Error("boom"));

    await runTask(jobOf({}, 2), "lock-token").catch(() => undefined);

    expect(h.settleTaskForNode).toHaveBeenCalledWith(
      expect.anything(),
      expect.any(String),
      expect.objectContaining({ outcome: "failed" }),
    );
  });
});

describe("work still going at the two-hour deadline", () => {
  beforeEach(() => {
    vi.spyOn(Date, "now").mockReturnValue(DEADLINE);
  });

  it("settles a generation as expired instead of putting it back on the queue", async () => {
    const result = await runTask(jobOf({}, 0), "lock-token");

    expect(result).toMatchObject({ failed: true, reason: "expired" });
    expect(h.moveToDelayed).not.toHaveBeenCalled();
    expect(h.settleTaskForNode).toHaveBeenCalledWith(
      expect.anything(),
      expect.any(String),
      expect.objectContaining({ taskId: "task-1", outcome: "expired" }),
    );
  });

  // An instance started here would run and spend on, since nothing terminates
  // one the task never recorded a conclusion for (#1532).
  it("settles a generation first picked up past its deadline without opening grants or starting an instance", async () => {
    const result = await runTask(jobOf({}, 0), "lock-token");

    expect(result).toMatchObject({ failed: true, reason: "expired" });
    expect(vi.mocked(openAigcOutputs)).not.toHaveBeenCalled();
    expect(vi.mocked(taskRepo.recordCallbackMode)).not.toHaveBeenCalled();
    expect(h.launchSpecFor).not.toHaveBeenCalled();
    expect(vi.mocked(createAiInstance)).not.toHaveBeenCalled();
  });

  it("settles a reading picked up past its deadline as expired, without reading the media", async () => {
    const result = await runTask(
      jobOf({ taskType: "understand", model: undefined, params: { source_type: "image", source_url: "https://a/cat.png" } }),
      "lock-token",
    );

    expect(result).toMatchObject({ failed: true, reason: "expired" });
    expect(h.understandMediaAt).not.toHaveBeenCalled();
  });

  it("settles a reading that never got a place as expired", async () => {
    h.slotFull.value = true;

    const result = await runTask(
      jobOf({ taskType: "understand", model: undefined, params: { source_type: "image", source_url: "https://a/cat.png" } }),
      "lock-token",
    );

    expect(result).toMatchObject({ failed: true, reason: "expired" });
    expect(h.understandMediaAt).not.toHaveBeenCalled();
    expect(h.moveToDelayed).not.toHaveBeenCalled();
  });
});

describe("a reading whose model call failed", () => {
  // The model call relies only on the transport's own sends; the queue does not send it again, and the user starts it again.
  it("settles a transient refusal on a non-terminal attempt and returns without throwing", async () => {
    h.understandMediaAt.mockRejectedValue(new UnderstandRefused(503, "later", "transient"));

    const result = await runTask(
      jobOf({ taskType: "understand", model: undefined, params: { source_type: "image", source_url: "https://a/cat.png" } }, 0),
      "lock-token",
    );

    expect(result).toMatchObject({ failed: true });
    expect(h.markFailed).toHaveBeenCalledWith("task-1", expect.any(String), { settles: true });
    expect(h.settleTaskForNode).toHaveBeenCalledWith(
      expect.anything(),
      expect.any(String),
      expect.objectContaining({ taskId: "task-1", nodeId: "node-1", outcome: "failed" }),
    );
    expect(h.moveToDelayed).not.toHaveBeenCalled();
  });

  // A rerun after a batch was marked unknown cannot repeat that batch's request; the user starts the reading again.
  it("settles a failed long-media batch on a non-terminal attempt and returns without throwing", async () => {
    h.understandMediaAt.mockRejectedValue(new (LongMediaBatchFailureError as unknown as new (message: string) => Error)("batch failed"));

    const result = await runTask(
      jobOf({ taskType: "understand", model: undefined, params: { source_type: "image", source_url: "https://a/cat.png" } }, 0),
      "lock-token",
    );

    expect(result).toMatchObject({ failed: true });
    expect(h.markFailed).toHaveBeenCalledWith("task-1", expect.any(String), { settles: true });
    expect(h.settleTaskForNode).toHaveBeenCalledWith(
      expect.anything(),
      expect.any(String),
      expect.objectContaining({ taskId: "task-1", nodeId: "node-1", outcome: "failed" }),
    );
    expect(h.moveToDelayed).not.toHaveBeenCalled();
  });
});

describe("a reading that finds every place taken", () => {
  it("goes back to the queue before its deadline", async () => {
    h.slotFull.value = true;

    await expect(
      runTask(
        jobOf({ taskType: "understand", model: undefined, params: { source_type: "image", source_url: "https://a/cat.png" } }),
        "lock-token",
      ),
    ).rejects.toBeInstanceOf(DelayedError);
    expect(h.moveToDelayed).toHaveBeenCalledWith(DEADLINE - 60_000, "lock-token");
  });
});

describe("the retry log lines", () => {
  /**
   * A job on its second attempt.
   * @param reported - The attempt the log lines were already written for.
   * @returns The job.
   */
  function retried(reported?: number): Job {
    const job = jobOf({}, 1);
    if (reported !== undefined) (job.data as Record<string, unknown>).retryReported = reported;
    return job;
  }

  /**
   * A reading on its second attempt: a retry reads the media and asks the service again.
   * @param attemptsMade - Attempts already spent.
   * @param reported - The attempt the log lines were already written for.
   * @returns The job.
   */
  function retriedReading(attemptsMade = 1, reported?: number): Job {
    const job = jobOf(
      { taskType: "understand", model: undefined, params: { source_type: "image", source_url: "https://a/cat.png" } },
      attemptsMade,
    );
    if (reported !== undefined) (job.data as Record<string, unknown>).retryReported = reported;
    return job;
  }

  it("warns once on the pickup that starts a retry of a run that calls its upstream again, and records it", async () => {
    await runTask(retriedReading(), "lock-token").catch(() => undefined);

    expect(h.warn).toHaveBeenCalledWith(expect.anything(), "provider_reinvoked_on_retry_potential_duplicate_cost");
    expect(h.updateData).toHaveBeenCalledWith(expect.objectContaining({ retryReported: 1 }));
  });

  it("stays quiet on the later pickups of the same attempt", async () => {
    await runTask(retriedReading(1, 1), "lock-token").catch(() => undefined);

    expect(h.warn).not.toHaveBeenCalledWith(expect.anything(), "provider_reinvoked_on_retry_potential_duplicate_cost");
    expect(h.updateData).not.toHaveBeenCalled();
  });

  it("warns again on the pickup that starts the next retry", async () => {
    await runTask(retriedReading(2, 1), "lock-token").catch(() => undefined);

    expect(h.warn).toHaveBeenCalledWith(expect.anything(), "provider_reinvoked_on_retry_potential_duplicate_cost");
    expect(h.updateData).toHaveBeenCalledWith(expect.objectContaining({ retryReported: 2 }));
  });

  it("names the task in a reading's duplicate-cost warning", async () => {
    await runTask(retriedReading(), "lock-token").catch(() => undefined);

    expect(h.warn).toHaveBeenCalledWith(
      expect.objectContaining({ taskId: "task-1", taskType: "understand", attempt: 2 }),
      "provider_reinvoked_on_retry_potential_duplicate_cost",
    );
  });

  // A worker that died mid-run leaves its job stalled; the queue hands it out
  // again without counting an attempt, and the run before may have submitted.
  it("counts a stalled redelivery as a retry starting, once", async () => {
    const stalled = retriedReading(0);
    (stalled as unknown as { stalledCounter: number }).stalledCounter = 1;

    await runTask(stalled, "lock-token").catch(() => undefined);

    expect(h.warn).toHaveBeenCalledWith(expect.anything(), "provider_reinvoked_on_retry_potential_duplicate_cost");
    expect(h.updateData).toHaveBeenCalledWith(expect.objectContaining({ retryReported: 1 }));
  });

  it("stays quiet on a later pickup after a stalled redelivery was reported", async () => {
    const stalled = retriedReading(0, 1);
    (stalled as unknown as { stalledCounter: number }).stalledCounter = 1;

    await runTask(stalled, "lock-token").catch(() => undefined);

    expect(h.warn).not.toHaveBeenCalledWith(expect.anything(), "provider_reinvoked_on_retry_potential_duplicate_cost");
  });

  // A model run's instance is keyed by its task (#1532 design 4.6): a retry meets the same instance instead of
  // starting the run again, so it raises no duplicate-cost warning.
  it("raises no duplicate-cost warning on a generation's retry", async () => {
    await runTask(retried(), "lock-token").catch(() => undefined);

    expect(h.warn).not.toHaveBeenCalledWith(expect.anything(), "provider_reinvoked_on_retry_potential_duplicate_cost");
    expect(h.updateData).toHaveBeenCalledWith(expect.objectContaining({ retryReported: 1 }));
  });

  it("runs a 3D generation as a three_d model run", async () => {
    await runTask(jobOf({ taskType: "three_d", model: "tripo-h3.1-t23d" }, 1), "lock-token").catch(() => undefined);

    expect(h.launchSpecFor.mock.calls[0]![0]).toMatchObject({ modality: "three_d", model: "tripo-h3.1-t23d", outputCount: 1 });
  });
});
