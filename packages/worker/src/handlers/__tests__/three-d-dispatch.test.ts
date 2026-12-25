// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * A 3D generation runs on the catalog lane and settles the 3D Space's own
 * task row (inner#1691).
 *
 * The job carries no target node: the row it settles is the Space-level
 * generation row the submit route opened, named by `sceneRowId`. Where a
 * canvas run writes its nodes, this run settles that row through
 * `sceneTaskService.settleById` and tells the Space's members to
 * refresh their task list. The row holds the registered asset, so the asset
 * id travels on the persisted output and back out of the stored result when a
 * billed job is delivered again.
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
  return {
    StillRunning,
    runModelTask: vi.fn(),
    taskDeadline: vi.fn(),
    markFailed: vi.fn(),
    moveToDelayed: vi.fn(),
    getByIdInternal: vi.fn(),
    recordProviderResult: vi.fn(),
    resolveRegisteredProjectMedia: vi.fn<(_projectId: string, url: string) => Promise<StoredAsset>>(),
    markCompletedAndBill: vi.fn(),
    markRunning: vi.fn(),
    settleTaskForNode: vi.fn(),
    updateData: vi.fn(),
    upsertGenerationSucceeded: vi.fn(),
    insertGenerationFailedIfAbsent: vi.fn(),
    settleCharge: vi.fn(),
    settleSceneRowById: vi.fn(),
    announceSpaceTasksVersion: vi.fn(async (_docName: string) => undefined),
  };
});

vi.mock("@worker/handlers/still-running.js", () => ({
  StillRunning: h.StillRunning,
}));
vi.mock("@worker/handlers/task-deadline.js", () => ({ taskDeadline: h.taskDeadline }));
vi.mock("@worker/handlers/container/run-container-job.js", () => ({
  ContainerJobFailed: class extends Error {},
  runContainerJob: vi.fn(),
}));
vi.mock("@worker/handlers/model-task.js", () => ({ runModelTask: h.runModelTask, abandonedCosts: async () => ({ held: [], unanswered: false }) }));
vi.mock("@worker/services/project-media.service.js", () => ({
  resolveRegisteredProjectMedia: h.resolveRegisteredProjectMedia,
}));
vi.mock("@breatic/core", () => ({
  // The video mini-tool delivery jobs dispatch routes before any task; these cases run none of them.
  MINI_TOOL_DELIVERY_JOB: "deliver-mini-tool-results", MINI_TOOL_DELIVERY_DISCOVERY_JOB: "discover-mini-tool-deliveries",
  runWithConsent: (_consent: unknown, fn: () => unknown) => fn(),
  serverAnalyticsWanted: vi.fn(() => false),
  trackServerEvent: vi.fn(),
  projectsRepo: { findOwnerStudioId: vi.fn(async () => undefined) },
  getStreamRedis: vi.fn(() => ({})),
  getWorkerConfig: vi.fn(() => ({})),
  getAgentConfig: vi.fn(() => ({})),
  projectActivitiesRepo: {
    insertGenerationFailedIfAbsent: h.insertGenerationFailedIfAbsent,
    upsertGenerationSucceeded: h.upsertGenerationSucceeded,
  },
  publishActivityNew: vi.fn(),
  announceSpaceTasksVersion: h.announceSpaceTasksVersion,
  getStorageAdapter: vi.fn(async () => ({ keyFromUrl: () => "three_d/out.glb" })),
  getRawEnvVar: vi.fn(),
  getUnderstandConfig: vi.fn(() => ({})),
  storageKey: vi.fn(),
  env: {},
  NotFoundError: class extends Error {},
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock("@breatic/domain", async () => ({
  // The real grading, so a failed run is logged and stored as it is.
  ...(await import("@domain/provider/grade-failure.js")),
  // The real job name the worker routes run steps by.
  RUN_STEP_JOB: (await import("@domain/task/tasks-queue.js")).RUN_STEP_JOB,
  failureOutcome: (await import("@domain/node-task/failure-outcome.js")).failureOutcome,
  buildAgentConfig: vi.fn(),
  generateTextRetry: vi.fn(),
  taskService: {
    markFailed: h.markFailed,
    markRunning: h.markRunning,
    getByIdInternal: h.getByIdInternal,
    recordProviderResult: h.recordProviderResult,
    markCompletedAndBill: h.markCompletedAndBill,
  },
  upstreamStepRepo: { failOpenSteps: vi.fn() },
  // An attempt with a retry to come keeps the task running (inner#1968).
  taskRepo: {
    clearSending: vi.fn(),
    recordAttemptError: vi.fn(async () => true),
    mergeResult: vi.fn(),
    // The row keeps no result here, so it always still holds the handover this pickup wrote.
    promotePendingRun: vi.fn(async () => true),
    holdsPendingRun: vi.fn(async () => true),
  },
  assetService: { resolveOwnerStudioId: vi.fn(async () => "studio-1") },
  creditLotService: {
    settleCharge: h.settleCharge,
    pendingChargeRequestId: vi.fn(async () => null),
  },
  creditHoldService: { releaseHold: vi.fn(async () => undefined) },
  creditsForUsd: (usd: number) => usd,
  toChargeCredits: (await import("@domain/credit/credit-math.js")).toChargeCredits,
  modelCatalog: { getModelCatalog: () => ({ image: [], video: [], audio: [], tts: [], three_d: [] }) },
  nodeHistoryService: { recordGenerationFailure: vi.fn(), recordGenerationSuccess: vi.fn() },
  settleTaskForNode: h.settleTaskForNode,
  materialFacts: async () => new Map(),
  sceneTaskService: {
    generationOutcome: (await import("@domain/node-task/scene-task.service.js")).generationOutcome,
    settleById: h.settleSceneRowById,
  },
  understandMediaAt: vi.fn(),
  readingLimitsUntil: (await import("@domain/understand/limits-until.js")).readingLimitsUntil,
  MediaUnavailable: class extends Error {},
  UnderstandRefused: class extends Error {},
  LongMediaBatchFailureError: class extends Error {},
  LongMediaProcessingFailed: class extends Error {},
  createUsageRecorder: () => ({ recordServiceCall: vi.fn(), awaitingLookup: () => [], settle: async () => 0 }),
  UNDERSTAND_PINS: {},
}));

import type { Job } from "bullmq";

import { threeDSpaceDocName } from "@breatic/shared";
import { runTask } from "@worker/handlers/dispatch.js";
import { storedAsOutput } from "@worker/handlers/persisted-output.js";

const DEADLINE = 1_800_000_000_000;
const GLB = "https://cdn/three_d/out.glb";

/** The Space-level generation row the submit route opened. */
const ROW = {
  id: "row-1",
  projectId: "proj-1",
  spaceId: "space-1",
  nodeId: null,
  kind: "generation",
  action: "generate",
  status: "running",
  startedByUserId: "user-1",
  startedAt: new Date(DEADLINE - 7_200_000),
  settledAt: null,
  budgetMs: 7_200_000,
  label: "a wooden chair",
  errorMessage: null,
  nodeHistoryId: null,
  assetId: null,
};

/**
 * A 3D generation job as the submit route queues it.
 * @param attemptsMade - Attempts already spent.
 * @returns The job.
 */
function sceneJob(attemptsMade = 0): Job {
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
      taskType: "three_d",
      userId: "user-1",
      projectId: "proj-1",
      spaceId: "space-1",
      params: { prompt: "a wooden chair", texture: true, pbr: true },
      model: "tripo-h3.1-t23d",
      mode: "append",
      targetNodeIds: [],
      sceneRowId: "row-1",
    },
  } as unknown as Job;
}

beforeEach(() => {
  vi.clearAllMocks();
  h.getByIdInternal.mockResolvedValue({
    status: "running",
    startedAt: new Date(),
    billedAt: null,
    providerResultUrl: null,
    providerTaskId: null,
  });
  h.markRunning.mockResolvedValue(new Date());
  h.taskDeadline.mockResolvedValue(DEADLINE);
  h.markCompletedAndBill.mockResolvedValue(true);
  h.markFailed.mockResolvedValue(true);
  h.runModelTask.mockResolvedValue({ outputs: [{ kind: "url", url: GLB }], costs: [{ state: "known", usd: 0.24, source: "billing" }], servedBy: "wavespeed", passedOverCosts: [] });
  h.resolveRegisteredProjectMedia.mockImplementation(async (_projectId, fileUrl) => ({
    assetId: "asset-glb",
    fileUrl,
    kind: "three_d",
    coverUrl: null,
    width: null,
    height: null,
    durationSeconds: null,
    mimeType: "model/gltf-binary",
    sizeBytes: 2048,
  }));
  h.settleCharge.mockResolvedValue({ billed: true, charged: "0.240000", shortfall: "0.000000", studioId: "studio-1", lotIds: [] });
  h.settleSceneRowById.mockResolvedValue({ row: ROW, applied: true, assetWritten: true });
});

describe("a 3D generation on the catalog lane (inner#1691)", () => {
  it("runs as a model run under the three_d modality", async () => {
    await runTask(sceneJob(), "lock-token");

    expect(h.runModelTask).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      taskId: "task-1",
      modality: "three_d",
      model: "tripo-h3.1-t23d",
      projectId: "proj-1",
      outputCount: 1,
      deadlineAt: DEADLINE,
    }));
  });

  it("settles the Space row it names as done with the registered model, and tells the Space to refresh", async () => {
    const result = await runTask(sceneJob(), "lock-token");

    expect(result).not.toHaveProperty("failed");
    expect(h.settleSceneRowById).toHaveBeenCalledExactlyOnceWith("row-1", { outcome: "done", assetId: "asset-glb", notice: null });
    expect(h.announceSpaceTasksVersion).toHaveBeenCalledWith(threeDSpaceDocName("proj-1", "space-1"));
    // A Space row is not a node: nothing is settled on the canvas.
    expect(h.settleTaskForNode).not.toHaveBeenCalled();
  });

  it("stores the asset id on the persisted output the task row keeps", async () => {
    await runTask(sceneJob(), "lock-token");

    const stored = h.markCompletedAndBill.mock.calls[0]![1] as { outputs: Array<Record<string, unknown>> };
    expect(stored.outputs).toHaveLength(1);
    expect(stored.outputs[0]).toMatchObject({ url: GLB, asset_id: "asset-glb" });
  });

  it("settles the row as failed with the stored cause once the run is over, and not while a retry is to come", async () => {
    // A retryable attempt: the queue runs it again, so the row stays running.
    h.runModelTask.mockRejectedValueOnce(new Error("upstream 502"));
    await expect(runTask(sceneJob(0), "lock-token")).rejects.toThrow("upstream 502");
    expect(h.settleSceneRowById).not.toHaveBeenCalled();

    // Storing the result fails after the vendor returned: the run is over.
    h.resolveRegisteredProjectMedia.mockRejectedValueOnce(new Error("ledger down"));
    await expect(runTask(sceneJob(1), "lock-token")).resolves.toEqual({ failed: true, reason: "persist_failed" });

    expect(h.settleSceneRowById).toHaveBeenCalledExactlyOnceWith("row-1", { outcome: "failed", errorMessage: "internal" });
    expect(h.announceSpaceTasksVersion).toHaveBeenCalledWith(threeDSpaceDocName("proj-1", "space-1"));
    expect(h.markCompletedAndBill).not.toHaveBeenCalled();
  });

  it("settles the row from the stored output when a billed job is delivered again", async () => {
    h.getByIdInternal.mockResolvedValue({
      billedAt: new Date(),
      billedCredits: 0.24,
      result: { model: "tripo-h3.1-t23d", outputs: [{ url: GLB, asset_id: "asset-glb" }] },
    });

    await runTask(sceneJob(), "lock-token");

    expect(h.runModelTask).not.toHaveBeenCalled();
    expect(h.settleSceneRowById).toHaveBeenCalledExactlyOnceWith("row-1", { outcome: "done", assetId: "asset-glb", notice: null });
    expect(h.announceSpaceTasksVersion).toHaveBeenCalledWith(threeDSpaceDocName("proj-1", "space-1"));
  });
});

/**
 * A run whose optional rig step provider gave up: the run
 * hands `notice: 'rig_failed'` up with its outputs, the task row's stored
 * result keeps it, and every path that settles the Space row reads it from
 * there, so the row says the model cannot be posed however it was settled.
 */
describe("a 3D generation whose rig failed (inner#1692)", () => {
  it("hands the job's last attempt to the run, so a last network error delivers the model", async () => {
    await runTask(sceneJob(0), "lock-token");
    await runTask(sceneJob(2), "lock-token");

    expect(h.runModelTask.mock.calls[0]![0]).toMatchObject({ lastAttempt: false });
    expect(h.runModelTask.mock.calls[1]![0]).toMatchObject({ lastAttempt: true });
  });

  it("stores the notice on the task's result and settles the row done with it", async () => {
    h.runModelTask.mockResolvedValue({
      outputs: [{ kind: "url", url: GLB }],
      costs: [{ state: "known", usd: 0.24, source: "billing" }],
      servedBy: "wavespeed",
      passedOverCosts: [{ state: "known", usd: 0.1, source: "billing" }],
      notice: "rig_failed",
    });

    const result = await runTask(sceneJob(), "lock-token");

    expect(result).not.toHaveProperty("failed");
    const stored = h.markCompletedAndBill.mock.calls[0]![1] as Record<string, unknown>;
    expect(stored).toMatchObject({ notice: "rig_failed" });
    expect(h.settleSceneRowById).toHaveBeenCalledExactlyOnceWith("row-1", { outcome: "done", assetId: "asset-glb", notice: "rig_failed" });
    // The given-up step is not charged; what it cost is kept in the log.
    expect(h.markCompletedAndBill.mock.calls[0]![2]).toBe(0.24);
    const { logger } = await import("@breatic/core");
    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({ taskId: "task-1", notice: "rig_failed", passedOverCosts: [{ state: "known", usd: 0.1, source: "billing" }] }),
      "optional_step_failed",
    );
  });

  it("settles the row with the notice when a billed job is delivered again", async () => {
    h.getByIdInternal.mockResolvedValue({
      billedAt: new Date(),
      billedCredits: 0.24,
      result: { model: "tripo-h3.1-t23d", notice: "rig_failed", outputs: [{ url: GLB, asset_id: "asset-glb" }] },
    });

    await runTask(sceneJob(), "lock-token");

    expect(h.runModelTask).not.toHaveBeenCalled();
    expect(h.settleSceneRowById).toHaveBeenCalledExactlyOnceWith("row-1", { outcome: "done", assetId: "asset-glb", notice: "rig_failed" });
  });

  it("settles the same row the same way on the live path and on billed redelivery", async () => {
    h.runModelTask.mockResolvedValue({
      outputs: [{ kind: "url", url: GLB }],
      costs: [{ state: "known", usd: 0.24, source: "billing" }],
      servedBy: "wavespeed",
      passedOverCosts: [{ state: "known", usd: 0.1, source: "billing" }],
      notice: "rig_failed",
    });
    await runTask(sceneJob(), "lock-token");
    const stored = h.markCompletedAndBill.mock.calls[0]![1] as Record<string, unknown>;
    const live = h.settleSceneRowById.mock.calls[0]![1];

    vi.clearAllMocks();
    h.settleSceneRowById.mockResolvedValue({ row: ROW, applied: false, assetWritten: false });
    h.getByIdInternal.mockResolvedValue({ billedAt: new Date(), billedCredits: 0.24, result: stored });
    await runTask(sceneJob(), "lock-token");

    expect(h.settleSceneRowById.mock.calls[0]![1]).toEqual(live);
  });
});

describe("the persisted output of a registered file (inner#1691)", () => {
  it("carries the asset id the file registered as", () => {
    const stored: StoredAsset = {
      assetId: "asset-1",
      fileUrl: GLB,
      kind: "three_d",
      coverUrl: null,
      width: null,
      height: null,
      durationSeconds: null,
      mimeType: "model/gltf-binary",
      sizeBytes: 2048,
    };

    expect(storedAsOutput(stored)).toEqual({
      url: GLB,
      asset_id: "asset-1",
      width: null,
      height: null,
      duration_seconds: null,
      mime_type: "model/gltf-binary",
      size_bytes: 2048,
    });
  });
});
