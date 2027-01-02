// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The waiter a `tasks` job hands the work it waits on (inner#2072 design 4.2, 4.3, 4.4, acceptance items 1, 13, 13b).
 *
 * A container mini-tool and a canvas long-media reading both name the running job itself as the waiter,
 * `{ queue: "tasks", jobId: job.id }`, so the pull loop can find and promote it when the Durable Object writes a
 * completion message. A long-media reading still going sleeps until its final check, `final_check_lead_ms` before
 * the task deadline, instead of coming back every poll interval; each wake runs one round of
 * `advanceLongMediaSegmentation`.
 *
 * No real Redis / DB / ingest Worker: every dependency is a mock.
 */

import { vi, describe, it, expect, beforeEach } from "vitest";
import type * as coreModule from "@breatic/core";

const h = vi.hoisted(() => ({
  runContainerJob: vi.fn(),
  taskDeadline: vi.fn(),
  getByIdInternal: vi.fn(),
  markRunning: vi.fn(),
  markFailed: vi.fn(),
  advanceLongMediaSegmentation: vi.fn(),
  findLiveByKeyInStudio: vi.fn(),
}));

const POLL = 3_000;
const LEAD = 60_000;

vi.mock("@worker/handlers/task-deadline.js", () => ({ taskDeadline: h.taskDeadline }));
vi.mock("@worker/handlers/container/run-container-job.js", () => ({
  ContainerJobFailed: class extends Error {},
  runContainerJob: h.runContainerJob,
}));
vi.mock("@worker/handlers/model-task.js", () => ({ runModelTask: vi.fn(), abandonedCosts: async () => [] }));
vi.mock("@breatic/core", async (importOriginal) => {
  // The real job names the dispatcher routes by.
  const { MINI_TOOL_DELIVERY_JOB, MINI_TOOL_DELIVERY_DISCOVERY_JOB } = await importOriginal<typeof coreModule>();
  return {
  MINI_TOOL_DELIVERY_JOB,
  MINI_TOOL_DELIVERY_DISCOVERY_JOB,
  runWithConsent: (_consent: unknown, fn: () => unknown) => fn(),
  reportCollaboratorFirstAction: vi.fn(async () => undefined),
  serverAnalyticsWanted: vi.fn(() => false),
  trackServerEvent: vi.fn(),
  projectsRepo: { findOwnerStudioId: vi.fn(async () => undefined) },
  getStreamRedis: vi.fn(() => ({})),
  getWorkerConfig: vi.fn(() => ({ poll_interval: POLL, lock_duration_ms: 30_000 })),
  getNodeTaskConfig: vi.fn(() => ({ default_budget_ms: 7_200_000, final_check_lead_ms: LEAD })),
  getAgentConfig: vi.fn(() => ({ understand_media_max_items: 20 })),
  projectActivitiesRepo: { insertGenerationFailedIfAbsent: vi.fn(), upsertGenerationSucceeded: vi.fn() },
  publishActivityNew: vi.fn(),
  publishSpaceTasksChanged: vi.fn(async () => undefined),
  getStorageAdapter: vi.fn(async () => ({ keyFromUrl: () => "audio/source.wav" })),
  getUnderstandConfig: vi.fn(() => ({ max_media_bytes: 20_000_000, long_media: { operation_lease_ms: 60_000 } })),
  storageKey: vi.fn(),
  env: { CREDIT_MULTIPLIER: 1 },
  NotFoundError: class extends Error {},
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
  };
});
vi.mock("@breatic/domain", async () => ({
  // The real grading, so a failed run is logged and stored as it is.
  ...(await import("@domain/provider/grade-failure.js")),
  // The real judgement of a charge that came up short.
  ...(await import("@domain/credit/shortfall-line.js")),
  // The real job name the worker routes run steps by.
  RUN_STEP_JOB: (await import("@domain/task/tasks-queue.js")).RUN_STEP_JOB,
  // The real wake-up time, driven by the config mock above.
  ...(await import("@domain/agent/completion-waits.js")),
  failureOutcome: (await import("@domain/node-task/failure-outcome.js")).failureOutcome,
  taskService: { markFailed: h.markFailed, markRunning: h.markRunning, getByIdInternal: h.getByIdInternal },
  upstreamStepRepo: { failOpenSteps: vi.fn() },
  taskRepo: { clearSending: vi.fn(), mergeResult: vi.fn() },
  assetService: { resolveOwnerStudioId: vi.fn(async () => "studio-1") },
  assetRepo: { findLiveByKeyInStudio: h.findLiveByKeyInStudio },
  advanceLongMediaSegmentation: h.advanceLongMediaSegmentation,
  openLongMediaBatchOperation: vi.fn(),
  understandMediaAt: vi.fn(),
  understandMediaInBatches: vi.fn(),
  handOffLookups: vi.fn(async () => undefined),
  readingLimitsUntil: (await import("@domain/understand/limits-until.js")).readingLimitsUntil,
  creditLotService: { settleCharge: vi.fn(), pendingChargeRequestId: vi.fn(async () => null) },
  creditHoldService: { releaseHold: vi.fn(async () => undefined) },
  creditsForUsd: (usd: number) => usd,
  toChargeCredits: (await import("@domain/credit/credit-math.js")).toChargeCredits,
  modelCatalog: { getModelCatalog: () => ({ image: [], video: [], audio: [], tts: [], three_d: [] }) },
  nodeHistoryService: { recordGenerationFailure: vi.fn(), recordGenerationSuccess: vi.fn() },
  settleTaskForNode: vi.fn(),
  materialFacts: async () => new Map(),
  sceneTaskService: {},
  MediaUnavailable: class extends Error {},
  UnderstandRefused: class extends Error {},
  LongMediaBatchFailureError: class extends Error {},
  LongMediaProcessingFailed: class extends Error {},
  createUsageRecorder: () => ({
    recordServiceCall: vi.fn(),
    recordModelCall: vi.fn(),
    awaitingLookup: () => [],
    operation: { operationKey: "task:task-1" },
    settle: async () => 0,
  }),
  UNDERSTAND_PINS: { model: "gemini-test" },
}));

import { DelayedError, type Job } from "bullmq";

import { runTask } from "@worker/handlers/dispatch.js";
import { StillRunning } from "@worker/handlers/still-running.js";

const NOW = 1_700_000_000_000;
const DEADLINE = NOW + 7_200_000;
const WAITER = { queue: "tasks", jobId: "job-1" };

/**
 * A `tasks` job as the queue hands it over.
 * @param data - What differs in its data.
 * @returns The job.
 */
function jobOf(data: Record<string, unknown>): Job & { moveToDelayed: ReturnType<typeof vi.fn> } {
  return {
    id: "job-1",
    attemptsMade: 0,
    stalledCounter: 0,
    opts: { attempts: 3 },
    moveToDelayed: vi.fn(),
    updateData: vi.fn(),
    extendLock: async () => 1,
    data: {
      taskId: "task-1",
      userId: "user-1",
      projectId: "proj-1",
      spaceId: "space-1",
      targetNodeIds: ["node-1"],
      mode: "append",
      ...data,
    },
  } as unknown as Job & { moveToDelayed: ReturnType<typeof vi.fn> };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(Date, "now").mockReturnValue(NOW);
  h.getByIdInternal.mockResolvedValue({ status: "running", billedAt: null, providerResultUrl: null, result: null, createdAt: new Date(NOW - 1_000) });
  h.markRunning.mockResolvedValue(new Date(NOW - 1_000));
  h.taskDeadline.mockResolvedValue(DEADLINE);
  h.markFailed.mockResolvedValue(true);
});

describe("a container mini-tool's waiter", () => {
  it("hands the container job the running job as its waiter", async () => {
    h.runContainerJob.mockRejectedValue(new StillRunning(DEADLINE - LEAD));
    const job = jobOf({
      taskType: "video",
      source: "mini_tool",
      toolId: "video.cut",
      sourceKey: "v/src.mp4",
      params: { range: { start: 0, end: 2 } },
    });

    await expect(runTask(job, "lock")).rejects.toBeInstanceOf(DelayedError);

    expect(h.runContainerJob).toHaveBeenCalledOnce();
    expect(h.runContainerJob.mock.calls[0]![2]).toMatchObject({ waiter: WAITER });
  });
});

describe("a canvas long-media reading", () => {
  /** A reading of a stored audio file too large to read whole. */
  function longMediaJob(): Job & { moveToDelayed: ReturnType<typeof vi.fn> } {
    h.findLiveByKeyInStudio.mockResolvedValue({
      storageKey: "audio/source.wav",
      contentHash: "a".repeat(64),
      sizeBytes: 30_000_000,
      mimeType: "audio/wav",
    });
    h.advanceLongMediaSegmentation.mockResolvedValue({ kind: "pending" });
    return jobOf({
      taskType: "understand",
      params: { source_type: "audio", source_url: "https://cdn.test/audio/source.wav", source_mime_type: "audio/wav" },
    });
  }

  it("hands each round of segmentation the running job as its waiter", async () => {
    const job = longMediaJob();

    await expect(runTask(job, "lock")).rejects.toBeInstanceOf(DelayedError);

    expect(h.advanceLongMediaSegmentation).toHaveBeenCalledOnce();
    expect(h.advanceLongMediaSegmentation).toHaveBeenCalledWith(expect.objectContaining({ waiter: WAITER }));
  });

  // The Durable Object writes a message on every segment change, stop and ending: nothing is learned by asking sooner.
  it("runs one round per pickup and sleeps until the final check while the segments are still being made", async () => {
    const job = longMediaJob();

    await expect(runTask(job, "lock")).rejects.toBeInstanceOf(DelayedError);

    expect(h.advanceLongMediaSegmentation).toHaveBeenCalledOnce();
    expect(job.moveToDelayed).toHaveBeenCalledWith(DEADLINE - LEAD, "lock");
  });
});
