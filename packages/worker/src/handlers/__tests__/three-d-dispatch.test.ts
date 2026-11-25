// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * A 3D generation runs on the catalog lane and settles the 3D Space's own
 * task row (inner#1691, design sections 2.2 and 5).
 *
 * The job carries no target node: the row it settles is the Space-level
 * generation row the submit route opened, named by `sceneRowId`. Where a
 * canvas run writes its nodes, this run settles that row through
 * `sceneTaskService.settleById` and tells the Space's members to
 * refresh their task list. The row holds the registered asset, so the asset
 * id travels on the persisted output and back out of the stored result when a
 * billed job is delivered again.
 *
 * It runs as an ai_ instance (#1532 design 4.7): the first pickup opens its
 * grant and starts the instance, and the pickup its result message wakes
 * registers the output and settles the row.
 *
 * No real Redis / DB — everything is mocked.
 */

import { createHash } from "node:crypto";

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
    launchSpecFor: vi.fn(),
    createAiInstance: vi.fn(),
    openAigcOutputs: vi.fn(),
    settleMeasuredUpload: vi.fn(),
    taskDeadline: vi.fn(),
    markFailed: vi.fn(),
    moveToDelayed: vi.fn(),
    getByIdInternal: vi.fn(),
    recordProviderResult: vi.fn(),
    markCompletedAndBill: vi.fn(),
    markRunning: vi.fn(),
    settleTaskForNode: vi.fn(),
    updateData: vi.fn(),
    upsertGenerationSucceeded: vi.fn(),
    insertGenerationFailedIfAbsent: vi.fn(),
    settleCharge: vi.fn(),
    settleSceneRowById: vi.fn(),
    publishSpaceTasksChanged: vi.fn(async (_projectId: string, _spaceId: string) => undefined),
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
vi.mock("@worker/handlers/model-task.js", () => ({ launchSpecFor: h.launchSpecFor }));
vi.mock("@worker/handlers/aigc/ai-instance.js", () => ({
  createAiInstance: h.createAiInstance,
  readAiInstance: vi.fn(),
  terminateAiInstance: vi.fn(),
}));
vi.mock("@breatic/core", () => ({
  runWithConsent: (_consent: unknown, fn: () => unknown) => fn(),
  reportCollaboratorFirstAction: vi.fn(async () => undefined),
  serverAnalyticsWanted: vi.fn(() => false),
  trackServerEvent: vi.fn(),
  projectsRepo: { findOwnerStudioId: vi.fn(async () => undefined) },
  getStreamRedis: vi.fn(() => ({})),
  getWorkerConfig: vi.fn(() => ({ poll_interval: 3_000, lock_duration_ms: 30_000 })),
  getNodeTaskConfig: vi.fn(() => ({ default_budget_ms: 7_200_000, final_check_lead_ms: 60_000 })),
  getAgentConfig: vi.fn(() => ({})),
  projectActivitiesRepo: {
    insertGenerationFailedIfAbsent: h.insertGenerationFailedIfAbsent,
    upsertGenerationSucceeded: h.upsertGenerationSucceeded,
  },
  publishActivityNew: vi.fn(),
  publishSpaceTasksChanged: h.publishSpaceTasksChanged,
  getStorageAdapter: vi.fn(async () => ({ keyFromUrl: () => "three_d/out.glb" })),
  getRawEnvVar: vi.fn(),
  getUnderstandConfig: vi.fn(() => ({})),
  storageKey: vi.fn(),
  env: { CREDIT_MULTIPLIER: 1 },
  NotFoundError: class extends Error {},
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock("@breatic/domain", async () => ({
  // The real wake-up time, driven by the config mock above.
  ...(await import("@domain/agent/completion-waits.js")),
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
  taskRepo: { recordCallbackMode: vi.fn(async () => undefined) },
  upstreamCloneRepo: { recordClone: vi.fn(), retireClone: vi.fn() },
  openAigcOutputs: h.openAigcOutputs,
  settleMeasuredUpload: h.settleMeasuredUpload,
  INGEST_SIDE_EFFECT_EVENTS: {},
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
  sceneTaskService: {
    generationOutcome: (await import("@domain/node-task/scene-task.service.js")).generationOutcome,
    settleById: h.settleSceneRowById,
  },
  understandMediaAt: vi.fn(),
  readingLimitsUntil: (await import("@domain/understand/limits-until.js")).readingLimitsUntil,
  MediaUnavailable: class extends Error {},
  UnderstandRefused: class extends Error {},
  LongMediaBatchFailureError: class extends Error {},
  createUsageRecorder: () => ({ recordServiceCall: vi.fn(), awaitingLookup: () => [], settle: async () => 0 }),
  UNDERSTAND_PINS: {},
}));

import { DelayedError, type Job } from "bullmq";

import { runTask } from "@worker/handlers/dispatch.js";
import { storedAsOutput } from "@worker/handlers/persisted-output.js";

const DEADLINE = 1_800_000_000_000;
const GLB = "https://cdn/three_d/out.glb";
const GRANT = { storageKey: "three_d/out.glb", contentType: "model/gltf-binary" };
/** `ai_` + the first 40 hex characters of SHA-256 over the task id (design 4.6). */
const AI_ID = `ai_${createHash("sha256").update("task-1", "utf8").digest("hex").slice(0, 40)}`;
/** The task row of a run whose instance started. */
const WAITING = { status: "running", billedAt: null, providerResultUrl: null, result: { callbackMode: true, outputGrants: [GRANT] } };

/**
 * The result message the run's ai_ instance writes once its model is stored.
 * @param over - What differs.
 * @returns The message body.
 */
function resultMessage(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    kind: "aigc_result",
    waiter: { queue: "tasks", jobId: "job-1" },
    objectId: "task-1",
    source: AI_ID,
    status: "done",
    outputs: [{ storageKey: GRANT.storageKey, sha256: "a".repeat(64), sizeBytes: 2048, contentType: GRANT.contentType }],
    costs: [{ state: "known", usd: 0.24, source: "billing" }],
    passedOverCosts: [],
    pending: [],
    servedBy: "wavespeed",
    clones: [],
    retiredClones: [],
    warnings: [],
    ...over,
  };
}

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
 * @param message - The instance's message the pull loop wrote into the job, when one woke it.
 * @returns The job.
 */
function sceneJob(attemptsMade = 0, message?: Record<string, unknown>): Job {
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
      ...(message !== undefined && { callbackMessage: message }),
    },
  } as unknown as Job;
}

beforeEach(() => {
  vi.clearAllMocks();
  h.getByIdInternal.mockResolvedValue(WAITING);
  h.markRunning.mockResolvedValue(new Date());
  h.taskDeadline.mockResolvedValue(DEADLINE);
  h.markCompletedAndBill.mockResolvedValue(true);
  h.markFailed.mockResolvedValue(true);
  h.launchSpecFor.mockResolvedValue({ spec: {}, sealedKeys: "sealed" });
  h.createAiInstance.mockResolvedValue(undefined);
  h.openAigcOutputs.mockResolvedValue([GRANT]);
  h.settleMeasuredUpload.mockResolvedValue({
    outcome: {
      status: "registered",
      assetId: "asset-glb",
      fileUrl: GLB,
      kind: "three_d",
      coverUrl: null,
      ownRow: true,
      width: null,
      height: null,
      durationSeconds: null,
      mimeType: "model/gltf-binary",
      sizeBytes: 2048,
    },
  });
  h.settleCharge.mockResolvedValue({ billed: true, charged: "0.240000", shortfall: "0.000000", studioId: "studio-1", lotIds: [] });
  h.settleSceneRowById.mockResolvedValue({ row: ROW, applied: true, assetWritten: true });
});

describe("a 3D generation on the catalog lane (inner#1691)", () => {
  it("runs as a model run under the three_d modality", async () => {
    h.getByIdInternal.mockResolvedValue({ ...WAITING, result: null });
    await expect(runTask(sceneJob(), "lock-token")).rejects.toBeInstanceOf(DelayedError);

    expect(h.launchSpecFor).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      taskId: "task-1",
      modality: "three_d",
      model: "tripo-h3.1-t23d",
      projectId: "proj-1",
      outputCount: 1,
      deadlineAt: DEADLINE,
    }));
  });

  it("settles the Space row it names as done with the registered model, and tells the Space to refresh", async () => {
    const result = await runTask(sceneJob(0, resultMessage()), "lock-token");

    expect(result).not.toHaveProperty("failed");
    expect(h.settleSceneRowById).toHaveBeenCalledExactlyOnceWith("row-1", { outcome: "done", assetId: "asset-glb", notice: null });
    expect(h.publishSpaceTasksChanged).toHaveBeenCalledWith("proj-1", "space-1");
    // A Space row is not a node: nothing is settled on the canvas.
    expect(h.settleTaskForNode).not.toHaveBeenCalled();
  });

  it("stores the asset id on the persisted output the task row keeps", async () => {
    await runTask(sceneJob(0, resultMessage()), "lock-token");

    const stored = h.markCompletedAndBill.mock.calls[0]![1] as { outputs: Array<Record<string, unknown>> };
    expect(stored.outputs).toHaveLength(1);
    expect(stored.outputs[0]).toMatchObject({ url: GLB, asset_id: "asset-glb" });
  });

  it("settles the row as failed with the stored cause once the run is over, and not while a retry is to come", async () => {
    // A retryable attempt: the queue runs it again, so the row stays running.
    h.getByIdInternal.mockResolvedValueOnce({ ...WAITING, result: null });
    h.openAigcOutputs.mockRejectedValueOnce(new Error("upstream 502"));
    await expect(runTask(sceneJob(0), "lock-token")).rejects.toThrow("upstream 502");
    expect(h.settleSceneRowById).not.toHaveBeenCalled();

    // Storing the result fails after the vendor returned: the run is over.
    h.settleMeasuredUpload.mockResolvedValueOnce({ outcome: { status: "voided" } });
    await expect(runTask(sceneJob(1, resultMessage()), "lock-token")).resolves.toEqual({ failed: true, reason: "persist_failed" });

    expect(h.settleSceneRowById).toHaveBeenCalledExactlyOnceWith("row-1", { outcome: "failed", errorMessage: "internal" });
    expect(h.publishSpaceTasksChanged).toHaveBeenCalledWith("proj-1", "space-1");
    expect(h.markCompletedAndBill).not.toHaveBeenCalled();
  });

  it("settles the row from the stored output when a billed job is delivered again", async () => {
    h.getByIdInternal.mockResolvedValue({
      billedAt: new Date(),
      billedCredits: 0.24,
      result: { model: "tripo-h3.1-t23d", outputs: [{ url: GLB, asset_id: "asset-glb" }] },
    });

    await runTask(sceneJob(), "lock-token");

    expect(h.launchSpecFor).not.toHaveBeenCalled();
    expect(h.createAiInstance).not.toHaveBeenCalled();
    expect(h.settleSceneRowById).toHaveBeenCalledExactlyOnceWith("row-1", { outcome: "done", assetId: "asset-glb", notice: null });
    expect(h.publishSpaceTasksChanged).toHaveBeenCalledWith("proj-1", "space-1");
  });
});

/**
 * A run whose optional rig step provider gave up: the run
 * hands `notice: 'rig_failed'` up with its outputs, the task row's stored
 * result keeps it, and every path that settles the Space row reads it from
 * there, so the row says the model cannot be posed however it was settled.
 */
describe("a 3D generation whose rig failed (inner#1692)", () => {
  it("stores the notice on the task's result and settles the row done with it", async () => {
    const rigFailed = resultMessage({ passedOverCosts: [{ state: "known", usd: 0.1, source: "billing" }], notice: "rig_failed" });

    const result = await runTask(sceneJob(0, rigFailed), "lock-token");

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

    expect(h.launchSpecFor).not.toHaveBeenCalled();
    expect(h.createAiInstance).not.toHaveBeenCalled();
    expect(h.settleSceneRowById).toHaveBeenCalledExactlyOnceWith("row-1", { outcome: "done", assetId: "asset-glb", notice: "rig_failed" });
  });

  it("settles the same row the same way on the live path and on billed redelivery", async () => {
    const rigFailed = resultMessage({ passedOverCosts: [{ state: "known", usd: 0.1, source: "billing" }], notice: "rig_failed" });
    await runTask(sceneJob(0, rigFailed), "lock-token");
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
