// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * A model run on Cloudflare (#1532 design 4.7, 5.8 F7): the worker service admits the run, opens one output grant per
 * output the task writes, records `callbackMode` and `outputGrants` in one write, starts an `ai_` Workflows instance
 * and sleeps until its final check. The instance's result and cost messages wake the task (the pull loop writes the
 * message into the job's data as `callbackMessage`), and the task registers, bills and delivers from them; a task
 * woken by its timer reads the instance status route instead. The re-entry guard reads billedAt, costWait,
 * settledAt, callbackMode and providerResultUrl in that order, and a task waiting on its cost takes the looked-up
 * costs from the cost message instead of looking them up itself.
 *
 * No real Redis / DB / ingest Worker: every dependency is a mock. The instance client
 * (`@worker/handlers/aigc/ai-instance.js`) and the launch spec (`launchSpecFor` in `model-task.js`) are seams the
 * implementation provides.
 */

import { createHash } from "node:crypto";

import { vi, describe, it, expect, beforeEach } from "vitest";
import type * as coreModule from "@breatic/core";

const h = vi.hoisted(() => ({
  env: { CREDIT_MULTIPLIER: 1, INGEST_BASE_URL: "http://ingest.test", INGEST_SHARED_SECRET: "s", PROVIDER_KEY_SEAL_SECRET: "k" },
  launchSpecFor: vi.fn(),
  createAiInstance: vi.fn(),
  readAiInstance: vi.fn(),
  restartAiInstance: vi.fn(),
  terminateAiInstance: vi.fn(),
  openAigcOutputs: vi.fn(),
  settleMeasuredUpload: vi.fn(),
  recordCallbackMode: vi.fn(),
  recordClone: vi.fn(),
  retireClone: vi.fn(),
  getByIdInternal: vi.fn(),
  markRunning: vi.fn(),
  markCompleted: vi.fn(),
  markCompletedAndBill: vi.fn(),
  markBilledAndCharge: vi.fn(),
  markFailed: vi.fn(),
  recordProviderResult: vi.fn(),
  updateCostWait: vi.fn(),
  extendHold: vi.fn(),
  releaseHold: vi.fn(),
  pendingChargeRequestId: vi.fn(),
  settleCharge: vi.fn(),
  recordGenerationSuccess: vi.fn(async (_entry: unknown) => ({ id: "history-1" })),
  updateGenerationCredits: vi.fn(),
  upsertGenerationSucceeded: vi.fn(),
  settleTaskForNode: vi.fn(),
  lookup: vi.fn(),
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
}));

vi.mock("@worker/handlers/task-deadline.js", () => ({ taskDeadline: async () => DEADLINE }));
vi.mock("@worker/handlers/model-task.js", () => ({ launchSpecFor: h.launchSpecFor }));
vi.mock("@worker/handlers/aigc/ai-instance.js", () => ({
  createAiInstance: h.createAiInstance,
  readAiInstance: h.readAiInstance,
  restartAiInstance: h.restartAiInstance,
  terminateAiInstance: h.terminateAiInstance,
}));
// Partial: the side-effect table below is read from domain source, whose modules read core when they load.
vi.mock("@breatic/core", async (importOriginal) => ({
  ...(await importOriginal<typeof coreModule>()),
  runWithConsent: (_consent: unknown, fn: () => unknown) => fn(),
  reportCollaboratorFirstAction: vi.fn(async () => undefined),
  serverAnalyticsWanted: vi.fn(() => false),
  trackServerEvent: vi.fn(),
  projectsRepo: { findOwnerStudioId: vi.fn(async () => undefined) },
  getStreamRedis: vi.fn(() => ({})),
  getWorkerConfig: vi.fn(() => ({ lock_duration_ms: 30_000, poll_interval: POLL })),
  getAgentConfig: vi.fn(() => ({})),
  getNodeTaskConfig: () => ({ default_budget_ms: 7_200_000, cost_wait_delay_ms: 1_000, cost_wait_attempts: 3, final_check_lead_ms: LEAD, cost_wait_grace_ms: GRACE }),
  projectActivitiesRepo: { insertGenerationFailedIfAbsent: vi.fn(), upsertGenerationSucceeded: h.upsertGenerationSucceeded },
  publishActivityNew: vi.fn(),
  getStorageAdapter: vi.fn(async () => ({ keyFromUrl: () => null })),
  getUnderstandConfig: vi.fn(() => ({})),
  env: h.env,
  NotFoundError: class extends Error {},
  logger: { info: h.info, warn: h.warn, error: h.error, debug: vi.fn() },
}));
vi.mock("@breatic/domain", async () => ({
  // The real wake-up time, driven by the config mock above.
  ...(await import("@domain/agent/completion-waits.js")),
  failureOutcome: (await import("@domain/node-task/failure-outcome.js")).failureOutcome,
  taskService: {
    getByIdInternal: h.getByIdInternal,
    markRunning: h.markRunning,
    markCompleted: h.markCompleted,
    markCompletedAndBill: h.markCompletedAndBill,
    markBilledAndCharge: h.markBilledAndCharge,
    markFailed: h.markFailed,
    recordProviderResult: h.recordProviderResult,
  },
  taskRepo: { updateCostWait: h.updateCostWait, recordCallbackMode: h.recordCallbackMode, clearSending: vi.fn() },
  upstreamStepRepo: { failOpenSteps: vi.fn() },
  upstreamCloneRepo: { recordClone: h.recordClone, retireClone: h.retireClone, liveClonesFor: vi.fn(async () => []) },
  assetService: { resolveOwnerStudioId: vi.fn(async () => "studio-1") },
  creditLotService: { settleCharge: h.settleCharge, pendingChargeRequestId: h.pendingChargeRequestId },
  creditHoldService: { extendHold: h.extendHold, releaseHold: h.releaseHold },
  creditsForUsd: (await import("@domain/credit/usage-cost.js")).creditsForUsd,
  toChargeCredits: (await import("@domain/credit/credit-math.js")).toChargeCredits,
  provider: () => ({ cost: { lookup: h.lookup } }),
  modelCatalog: { getModelCatalog: () => ({ image: [], video: [], audio: [], tts: [], three_d: [] }) },
  nodeHistoryService: {
    recordGenerationFailure: vi.fn(),
    recordGenerationSuccess: h.recordGenerationSuccess,
    updateGenerationCredits: h.updateGenerationCredits,
  },
  settleTaskForNode: h.settleTaskForNode,
  sceneTaskService: {},
  createUsageRecorder: vi.fn(() => ({ recordLookedUpCall: vi.fn(), settle: async () => 0 })),
  openAigcOutputs: h.openAigcOutputs,
  settleMeasuredUpload: h.settleMeasuredUpload,
  INGEST_SIDE_EFFECT_EVENTS: (await import("@domain/asset/ingest-report.service.js")).INGEST_SIDE_EFFECT_EVENTS,
  MediaUnavailable: class MediaUnavailable extends Error {},
  UnderstandRefused: class UnderstandRefused extends Error {},
  UNDERSTAND_PINS: {},
}));

import { DelayedError, type Job } from "bullmq";
import { NoUpstreamAvailable } from "@breatic/provider";

import { finishFailedRun, runTask } from "@worker/handlers/dispatch.js";

const NOW = 1_700_000_000_000;
const DEADLINE = NOW + 7_200_000;
const LEAD = 60_000;
const POLL = 3_000;
const GRACE = 120_000;
/** `cost_wait_delay_ms` 1 000 over 3 lookups: 1 000 × (2³ − 1). */
const WINDOW = 7_000;
const TASK_ID = "task-1";
/** `ai_` + the first 40 hex characters of SHA-256 over the task id (design 4.6, 4.8). */
const AI_ID = `ai_${createHash("sha256").update(TASK_ID, "utf8").digest("hex").slice(0, 40)}`;
const LOOKUP = { upstream: "fal", requestId: "r-1" };

const GRANT = { storageKey: "1756555200000_out-1.png", contentType: "image/png" };
const GRANT_A = { storageKey: "1756555200000_vocals.mp3", contentType: "audio/mpeg" };
const GRANT_B = { storageKey: "1756555200000_backing.mp3", contentType: "audio/mpeg" };
const fileUrlOf = (key: string): string => `https://cdn.test/${key}`;

/**
 * The storage report an instance writes for one stored output.
 * @param storageKey - The grant's key it was stored under.
 * @returns The report.
 */
function reportOf(storageKey: string): Record<string, unknown> {
  return {
    storageKey,
    sha256: "a".repeat(64),
    sizeBytes: 2048,
    contentType: "image/png",
    width: 640,
    height: 480,
    durationSeconds: null,
    cover: null,
    upright: null,
  };
}

/**
 * The result message an `ai_` instance writes (design 4.1, 4.9).
 * @param over - What differs.
 * @returns The message body.
 */
function resultMessage(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    kind: "aigc_result",
    waiter: { queue: "tasks", jobId: "job-1" },
    objectId: TASK_ID,
    source: AI_ID,
    status: "done",
    outputs: [reportOf(GRANT.storageKey)],
    costs: [{ state: "known", usd: 0.125, source: "reported" }],
    passedOverCosts: [],
    pending: [],
    servedBy: "fal",
    clones: [],
    retiredClones: [],
    warnings: [],
    ...over,
  };
}

/**
 * The cost message: the whole result plus what each pending cost's lookup found.
 * @param found - The dollars the lookup found.
 * @returns The message body.
 */
function costMessage(found = 0.055): Record<string, unknown> {
  return {
    ...resultMessage({ pending: [{ state: "pending", lookup: LOOKUP }] }),
    kind: "aigc_cost",
    lookedUpCosts: [{ state: "known", usd: found, source: "billing" }],
  };
}

/**
 * A job as the queue hands it over.
 * @param data - What differs in its data.
 * @param lock - What `extendLock` answers: 1 while this attempt owns the job.
 * @returns The job.
 */
function jobOf(data: Record<string, unknown> = {}, lock = 1): Job & { moveToDelayed: ReturnType<typeof vi.fn>; updateData: ReturnType<typeof vi.fn> } {
  return {
    id: "job-1",
    attemptsMade: 0,
    stalledCounter: 0,
    opts: { attempts: 3 },
    moveToDelayed: vi.fn(),
    updateData: vi.fn(),
    extendLock: async () => lock,
    data: {
      taskId: TASK_ID,
      taskType: "image",
      userId: "user-1",
      projectId: "proj-1",
      spaceId: "space-1",
      params: { prompt: "a cat" },
      model: "nano-banana-2",
      targetNodeIds: ["node-1"],
      mode: "append",
      ...data,
    },
  } as unknown as Job & { moveToDelayed: ReturnType<typeof vi.fn>; updateData: ReturnType<typeof vi.fn> };
}

/** The data of `audio.separate`, a model mini-tool writing two outputs in declared order. */
const SEPARATE = {
  taskType: "audio",
  source: "mini_tool",
  toolId: "audio.separate",
  model: undefined,
  params: { audio: "https://cdn.test/song.mp3" },
  targetNodeIds: ["node-a", "node-b"],
};

/**
 * A task row.
 * @param over - What differs.
 * @returns The row.
 */
function rowOf(over: Record<string, unknown> = {}): Record<string, unknown> {
  return { status: "running", billedAt: null, providerResultUrl: null, result: null, durationMs: null, createdAt: new Date(NOW - 1_000), ...over };
}

/** A task that started its instance and waits on it. */
const WAITING = { result: { callbackMode: true, outputGrants: [GRANT] } };

/**
 * A task completed and delivered, waiting on its cost.
 * @param wait - What differs in its wait.
 * @returns The row's fields.
 */
function costWaiting(wait: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    status: "completed",
    durationMs: 4_000,
    result: {
      callbackMode: true,
      outputGrants: [GRANT],
      model: "nano-banana-2",
      outputs: [{ url: fileUrlOf(GRANT.storageKey) }],
      costWait: { credits: 12.5, attempts: 0, servedBy: "fal", windowEndsAt: NOW + WINDOW, delivered: true, ...wait },
      pendingCosts: [{ lookup: LOOKUP }],
    },
  };
}

/**
 * Every amount charged, by either way a task is charged.
 * @returns The amounts in call order.
 */
function charges(): number[] {
  return [
    ...h.markCompletedAndBill.mock.calls.map((call) => call[2] as number),
    ...h.markBilledAndCharge.mock.calls.map((call) => call[1] as number),
  ];
}

beforeEach(() => {
  vi.clearAllMocks();
  h.env.CREDIT_MULTIPLIER = 1;
  vi.spyOn(Date, "now").mockReturnValue(NOW);
  h.launchSpecFor.mockResolvedValue({ spec: { plan: "nano-banana-2@fal" }, sealedKeys: "sealed-keys" });
  h.createAiInstance.mockResolvedValue(undefined);
  h.readAiInstance.mockResolvedValue({ status: "running" });
  h.restartAiInstance.mockResolvedValue(undefined);
  h.terminateAiInstance.mockResolvedValue(undefined);
  h.openAigcOutputs.mockResolvedValue([GRANT]);
  h.recordCallbackMode.mockResolvedValue(undefined);
  h.settleMeasuredUpload.mockImplementation(async (input: { storageKey: string }) => ({
    outcome: {
      status: "registered",
      assetId: `asset-${input.storageKey}`,
      fileUrl: fileUrlOf(input.storageKey),
      kind: "image",
      coverUrl: null,
      ownRow: true,
      width: 640,
      height: 480,
      durationSeconds: null,
      mimeType: "image/png",
      sizeBytes: 2048,
    },
  }));
  h.markRunning.mockResolvedValue(new Date(NOW - 4_000));
  h.markCompleted.mockResolvedValue(true);
  h.markCompletedAndBill.mockResolvedValue(true);
  h.markBilledAndCharge.mockResolvedValue(true);
  h.markFailed.mockResolvedValue(true);
  h.updateCostWait.mockResolvedValue(true);
  h.releaseHold.mockResolvedValue(undefined);
  h.pendingChargeRequestId.mockResolvedValue("req-1");
  h.settleCharge.mockResolvedValue({ billed: true, charged: "12.5", shortfall: "0", studioId: "studio-1", lotIds: [] });
  h.upsertGenerationSucceeded.mockResolvedValue("activity-1");
  h.getByIdInternal.mockResolvedValue(rowOf());
});

describe("the first pickup of a model run starts an ai_ instance and sleeps", () => {
  it("opens one output grant for a generation, bounded by the task's deadline, under the task type's extension", async () => {
    await expect(runTask(jobOf(), "lock")).rejects.toBeInstanceOf(DelayedError);

    expect(h.openAigcOutputs).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      projectId: "proj-1",
      actingUserId: "user-1",
      taskId: TASK_ID,
      deadlineAt: DEADLINE,
      outputs: [expect.objectContaining({ taskType: "image", ext: ".png", contentType: "image/png" })],
    }));
  });

  it("writes callbackMode and the output grants in one write, after the grants open and before the instance starts", async () => {
    await expect(runTask(jobOf(), "lock")).rejects.toBeInstanceOf(DelayedError);

    expect(h.recordCallbackMode).toHaveBeenCalledExactlyOnceWith(TASK_ID, [GRANT]);
    const opened = h.openAigcOutputs.mock.invocationCallOrder[0]!;
    const recorded = h.recordCallbackMode.mock.invocationCallOrder[0]!;
    const started = h.createAiInstance.mock.invocationCallOrder[0]!;
    expect(opened).toBeLessThan(recorded);
    expect(recorded).toBeLessThan(started);
  });

  it("asks for the launch spec of the task's own model, modality and output count", async () => {
    await expect(runTask(jobOf(), "lock")).rejects.toBeInstanceOf(DelayedError);

    expect(h.launchSpecFor).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      taskId: TASK_ID,
      modality: "image",
      model: "nano-banana-2",
      outputCount: 1,
      deadlineAt: DEADLINE,
    }));
  });

  it("starts the instance under the id computed from the task id, naming this job as its waiter and passing the grants in order", async () => {
    await expect(runTask(jobOf(), "lock")).rejects.toBeInstanceOf(DelayedError);

    expect(h.createAiInstance).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      instanceId: AI_ID,
      taskId: TASK_ID,
      waiter: { queue: "tasks", jobId: "job-1" },
      spec: { plan: "nano-banana-2@fal" },
      sealedKeys: "sealed-keys",
      grants: [GRANT],
      deadlineAt: DEADLINE,
    }));
  });

  it("sleeps until the final check, a lead before the deadline, writing no provider result and failing nothing", async () => {
    const job = jobOf();

    await expect(runTask(job, "lock")).rejects.toBeInstanceOf(DelayedError);

    expect(job.moveToDelayed).toHaveBeenCalledExactlyOnceWith(DEADLINE - LEAD, "lock");
    expect(h.recordProviderResult).not.toHaveBeenCalled();
    expect(h.markFailed).not.toHaveBeenCalled();
    expect(h.markCompletedAndBill).not.toHaveBeenCalled();
  });

  it("settles the task as failed at once when the instance cannot be created, creating once", async () => {
    h.createAiInstance.mockRejectedValue(new Error("ingest answered 429"));
    const job = jobOf();

    await expect(runTask(job, "lock")).resolves.toMatchObject({ failed: true });

    expect(h.createAiInstance).toHaveBeenCalledOnce();
    expect(job.moveToDelayed).not.toHaveBeenCalled();
    expect(h.markFailed).toHaveBeenCalledWith(TASK_ID, "internal", { settles: true });
  });

  it("leaves a grant store that fails to the queue's retry, starting nothing", async () => {
    const down = new Error("grant store down");
    h.openAigcOutputs.mockRejectedValue(down);

    await expect(runTask(jobOf(), "lock")).rejects.toBe(down);

    expect(h.recordCallbackMode).not.toHaveBeenCalled();
    expect(h.createAiInstance).not.toHaveBeenCalled();
    expect(h.markFailed).toHaveBeenCalledWith(TASK_ID, expect.any(String), { settles: false });
  });

  it("fails a run none of whose candidates has a key as model_not_configured naming the variables, starting no instance", async () => {
    h.launchSpecFor.mockRejectedValue(new NoUpstreamAvailable("nano-banana-2", [{ upstream: "fal", kind: "missing_key", envVar: "FAL_KEY" }]));

    const result = await runTask(jobOf(), "lock");

    expect(result).toMatchObject({ failed: true });
    expect(h.createAiInstance).not.toHaveBeenCalled();
    const [, message, options] = h.markFailed.mock.calls[0]! as [string, string, { settles: boolean }];
    expect(message).toContain("model_not_configured");
    expect(message).toContain("FAL_KEY");
    expect(options).toEqual({ settles: true });
  });

  it("starts a model mini-tool the same way, one grant per declared output, on the tool's pinned model", async () => {
    h.openAigcOutputs.mockResolvedValue([GRANT_A, GRANT_B]);

    await expect(runTask(jobOf(SEPARATE), "lock")).rejects.toBeInstanceOf(DelayedError);

    const [opened] = h.openAigcOutputs.mock.calls[0]! as [{ outputs: unknown[] }];
    expect(opened.outputs).toHaveLength(2);
    expect(opened.outputs).toEqual([expect.objectContaining({ taskType: "audio" }), expect.objectContaining({ taskType: "audio" })]);
    expect(h.launchSpecFor).toHaveBeenCalledWith(expect.objectContaining({ model: "vocal-remover", modality: "audio", outputCount: 2 }));
    expect(h.createAiInstance).toHaveBeenCalledWith(expect.objectContaining({ instanceId: AI_ID, grants: [GRANT_A, GRANT_B] }));
  });
});

describe("a task woken by its result message", () => {
  beforeEach(() => {
    h.getByIdInternal.mockResolvedValue(rowOf(WAITING));
  });

  it("registers the output, bills the known dollars as credits on the launch model and the upstream that served it, and delivers", async () => {
    await runTask(jobOf({ callbackMessage: resultMessage() }), "lock");

    expect(h.settleMeasuredUpload).toHaveBeenCalledOnce();
    expect(h.settleMeasuredUpload.mock.calls[0]![0]).toMatchObject({ storageKey: GRANT.storageKey, status: "done", report: { storageKey: GRANT.storageKey } });
    expect(h.markCompletedAndBill).toHaveBeenCalledExactlyOnceWith(
      TASK_ID,
      expect.objectContaining({ callbackMode: true, model: "nano-banana-2", outputs: [expect.objectContaining({ url: fileUrlOf(GRANT.storageKey) })] }),
      12.5,
      expect.any(Number),
      expect.objectContaining({ amount: 12.5, model: "nano-banana-2", provider: "fal", releaseHold: TASK_ID }),
    );
    expect(h.recordGenerationSuccess).toHaveBeenCalledWith(expect.objectContaining({ nodeId: "node-1", content: fileUrlOf(GRANT.storageKey) }));
    expect(h.settleTaskForNode).toHaveBeenCalledWith(expect.anything(), expect.any(String), expect.objectContaining({ nodeId: "node-1", outcome: "done" }));
  });

  it("neither starts nor reads the instance, and writes no provider result", async () => {
    await runTask(jobOf({ callbackMessage: resultMessage() }), "lock");

    expect(h.launchSpecFor).not.toHaveBeenCalled();
    expect(h.createAiInstance).not.toHaveBeenCalled();
    expect(h.readAiInstance).not.toHaveBeenCalled();
    expect(h.openAigcOutputs).not.toHaveBeenCalled();
    expect(h.recordProviderResult).not.toHaveBeenCalled();
  });

  it("clears the message from the job only after the conclusion is committed", async () => {
    const job = jobOf({ callbackMessage: resultMessage() });

    await runTask(job, "lock");

    const clearing = job.updateData.mock.calls.findIndex(([data]) => (data as Record<string, unknown>).callbackMessage === undefined);
    expect(clearing).toBeGreaterThanOrEqual(0);
    expect(job.updateData.mock.invocationCallOrder[clearing]!).toBeGreaterThan(h.markCompletedAndBill.mock.invocationCallOrder[0]!);
  });

  it("converts the message's dollars to credits by the deployment's CREDIT_MULTIPLIER", async () => {
    h.env.CREDIT_MULTIPLIER = 2;

    await runTask(jobOf({ callbackMessage: resultMessage() }), "lock");

    expect(charges()).toEqual([25]);
  });

  it("writes back the clones the run made and retired, and logs its warnings", async () => {
    const message = resultMessage({
      clones: [{ upstream: "fal", kind: "voice", sourceKey: "sha-a", upstreamId: "v1" }],
      retiredClones: [{ upstream: "fal", kind: "voice", sourceKey: "sha-b", upstreamId: "v0" }],
      warnings: [{ code: "clone_reused", detail: { upstream: "fal" } }],
    });

    await runTask(jobOf({ callbackMessage: message }), "lock");

    expect(h.recordClone).toHaveBeenCalledExactlyOnceWith("studio-1", "fal", "voice", "sha-a", "v1");
    expect(h.retireClone).toHaveBeenCalledExactlyOnceWith("studio-1", "fal", "voice", "v0");
    expect(h.warn).toHaveBeenCalledWith(expect.objectContaining({ taskId: TASK_ID }), "clone_reused");
  });

  it("registers a two-output mini-tool's outputs in grant order and lands each on its own node, on the tool's model", async () => {
    h.getByIdInternal.mockResolvedValue(rowOf({ result: { callbackMode: true, outputGrants: [GRANT_A, GRANT_B] } }));
    const message = resultMessage({ outputs: [reportOf(GRANT_A.storageKey), reportOf(GRANT_B.storageKey)] });

    await runTask(jobOf({ ...SEPARATE, callbackMessage: message }), "lock");

    expect(h.settleMeasuredUpload.mock.calls.map(([input]) => (input as { storageKey: string }).storageKey)).toEqual([GRANT_A.storageKey, GRANT_B.storageKey]);
    expect(h.recordGenerationSuccess).toHaveBeenCalledWith(expect.objectContaining({ nodeId: "node-a", content: fileUrlOf(GRANT_A.storageKey) }));
    expect(h.recordGenerationSuccess).toHaveBeenCalledWith(expect.objectContaining({ nodeId: "node-b", content: fileUrlOf(GRANT_B.storageKey) }));
    expect(h.markCompletedAndBill).toHaveBeenCalledWith(TASK_ID, expect.objectContaining({ model: "vocal-remover" }), expect.any(Number), expect.any(Number), expect.objectContaining({ model: "vocal-remover" }));
  });

  it("delivers only the outputs it opened grants for when the message carries more, without failing", async () => {
    const message = resultMessage({ outputs: [reportOf(GRANT.storageKey), reportOf("1756555200000_extra.png")] });

    await runTask(jobOf({ callbackMessage: message }), "lock");

    expect(h.settleMeasuredUpload).toHaveBeenCalledOnce();
    expect(h.markFailed).not.toHaveBeenCalled();
    expect(charges()).toEqual([12.5]);
  });

  it("ignores a message from another instance id and reads its own instance instead", async () => {
    const stale = resultMessage({ source: `ai_${"0".repeat(40)}` });
    const job = jobOf({ callbackMessage: stale });

    await expect(runTask(job, "lock")).rejects.toBeInstanceOf(DelayedError);

    expect(h.settleMeasuredUpload).not.toHaveBeenCalled();
    expect(charges()).toEqual([]);
    expect(h.readAiInstance).toHaveBeenCalledWith(AI_ID);
    expect(job.moveToDelayed).toHaveBeenCalledExactlyOnceWith(DEADLINE - LEAD, "lock");
  });

  it("completes and delivers a run with a pending cost, writing the wait, and sleeps to the window's end", async () => {
    const job = jobOf({ callbackMessage: resultMessage({ pending: [{ state: "pending", lookup: LOOKUP }] }) });

    await expect(runTask(job, "lock")).rejects.toBeInstanceOf(DelayedError);

    expect(h.markCompletedAndBill).not.toHaveBeenCalled();
    const [, result] = h.markCompleted.mock.calls[0]! as [string, Record<string, unknown>];
    expect(result).toMatchObject({
      callbackMode: true,
      costWait: { credits: 12.5, attempts: 0, servedBy: "fal", windowEndsAt: NOW + WINDOW },
      pendingCosts: [{ lookup: LOOKUP }],
    });
    expect(h.recordGenerationSuccess).toHaveBeenCalledWith(expect.objectContaining({ metadata: expect.objectContaining({ billing: "pending" }) }));
    expect(job.moveToDelayed).toHaveBeenCalledExactlyOnceWith(NOW + WINDOW, "lock");
    expect(h.lookup).not.toHaveBeenCalled();
  });

  it("fails without charging when registration refuses an output", async () => {
    h.settleMeasuredUpload.mockResolvedValue({ outcome: { status: "rejected", reason: "over_cap" } });

    const result = await runTask(jobOf({ callbackMessage: resultMessage() }), "lock");

    expect(result).toMatchObject({ failed: true });
    expect(charges()).toEqual([]);
    expect(h.markCompleted).not.toHaveBeenCalled();
    expect(h.markFailed).toHaveBeenCalledWith(TASK_ID, expect.any(String), { settles: true });
    expect(h.settleTaskForNode).toHaveBeenCalledWith(expect.anything(), expect.any(String), expect.objectContaining({ outcome: "failed" }));
  });

  it("settles a failed result as failed without charging, still writing back its clones", async () => {
    const message = resultMessage({
      status: "failed",
      reason: "upstream_failed",
      upstreamMessage: "content rejected",
      outputs: [],
      costs: [{ state: "known", usd: 0.02, source: "reported" }],
      clones: [{ upstream: "fal", kind: "voice", sourceKey: "sha-a", upstreamId: "v1" }],
    });

    const result = await runTask(jobOf({ callbackMessage: message }), "lock");

    expect(result).toMatchObject({ failed: true });
    expect(charges()).toEqual([]);
    expect(h.settleMeasuredUpload).not.toHaveBeenCalled();
    expect(h.markFailed).toHaveBeenCalledWith(TASK_ID, expect.any(String), { settles: true });
    expect(h.recordClone).toHaveBeenCalledExactlyOnceWith("studio-1", "fal", "voice", "sha-a", "v1");
  });

  it("settles an expired result as expired, then terminates the instance", async () => {
    await runTask(jobOf({ callbackMessage: resultMessage({ status: "expired", outputs: [] }) }), "lock");

    expect(charges()).toEqual([]);
    expect(h.markFailed).toHaveBeenCalledWith(TASK_ID, expect.any(String), { settles: true });
    expect(h.settleTaskForNode).toHaveBeenCalledWith(expect.anything(), expect.any(String), expect.objectContaining({ outcome: "expired" }));
    expect(h.terminateAiInstance).toHaveBeenCalledExactlyOnceWith(AI_ID);
    expect(h.terminateAiInstance.mock.invocationCallOrder[0]!).toBeGreaterThan(h.markFailed.mock.invocationCallOrder[0]!);
  });

  it("handles a cost message that arrives before its result was handled: registers once and charges once, known plus found", async () => {
    await runTask(jobOf({ callbackMessage: costMessage() }), "lock");

    expect(h.settleMeasuredUpload).toHaveBeenCalledOnce();
    expect(charges()).toEqual([18]);
    expect(h.lookup).not.toHaveBeenCalled();
  });

  it("touches no money and keeps the message when the job lock was lost", async () => {
    const job = jobOf({ callbackMessage: resultMessage() }, 0);

    await runTask(job, "lock");

    expect(charges()).toEqual([]);
    expect(h.markCompleted).not.toHaveBeenCalled();
    expect(h.markFailed).not.toHaveBeenCalled();
    expect(job.updateData).not.toHaveBeenCalledWith(expect.not.objectContaining({ callbackMessage: expect.anything() }));
  });
});

describe("a task woken by its timer reads the instance status route", () => {
  beforeEach(() => {
    h.getByIdInternal.mockResolvedValue(rowOf(WAITING));
    vi.spyOn(Date, "now").mockReturnValue(DEADLINE - LEAD);
  });

  it("checks again a poll interval later while the instance runs", async () => {
    const job = jobOf();

    await expect(runTask(job, "lock")).rejects.toBeInstanceOf(DelayedError);

    expect(h.readAiInstance).toHaveBeenCalledExactlyOnceWith(AI_ID);
    expect(job.moveToDelayed).toHaveBeenCalledExactlyOnceWith(DEADLINE - LEAD + POLL, "lock");
    expect(h.markFailed).not.toHaveBeenCalled();
  });

  it("settles a complete instance from its output as it would from the message", async () => {
    h.readAiInstance.mockResolvedValue({ status: "complete", output: resultMessage() });

    await runTask(jobOf(), "lock");

    expect(h.settleMeasuredUpload).toHaveBeenCalledOnce();
    expect(charges()).toEqual([12.5]);
  });

  it("starts the instance again under the same id when it is not there before the deadline, reusing the stored grants", async () => {
    h.readAiInstance.mockResolvedValue(null);

    await expect(runTask(jobOf(), "lock")).rejects.toBeInstanceOf(DelayedError);

    expect(h.createAiInstance).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ instanceId: AI_ID, grants: [GRANT] }));
    expect(h.openAigcOutputs).not.toHaveBeenCalled();
    expect(h.recordCallbackMode).not.toHaveBeenCalled();
  });

  it("restarts an errored instance and checks again, failing nothing", async () => {
    h.readAiInstance.mockResolvedValue({ status: "errored" });

    await expect(runTask(jobOf(), "lock")).rejects.toBeInstanceOf(DelayedError);

    expect(h.restartAiInstance).toHaveBeenCalledExactlyOnceWith(AI_ID);
    expect(h.markFailed).not.toHaveBeenCalled();
  });

  it("settles a terminated instance as expired", async () => {
    h.readAiInstance.mockResolvedValue({ status: "terminated" });

    await runTask(jobOf(), "lock");

    expect(charges()).toEqual([]);
    expect(h.settleTaskForNode).toHaveBeenCalledWith(expect.anything(), expect.any(String), expect.objectContaining({ outcome: "expired" }));
  });

  it("settles the task as failed at once when the status read fails, reading once, then terminates the instance", async () => {
    h.readAiInstance.mockRejectedValue(new Error("ingest answered 502"));
    const job = jobOf();

    await expect(runTask(job, "lock")).resolves.toMatchObject({ failed: true });

    expect(h.readAiInstance).toHaveBeenCalledOnce();
    expect(job.moveToDelayed).not.toHaveBeenCalled();
    expect(h.markFailed).toHaveBeenCalledWith(TASK_ID, "internal", { settles: true });
    expect(h.terminateAiInstance).toHaveBeenCalledExactlyOnceWith(AI_ID);
  });

  it("settles the task as failed at once when restarting an errored instance fails", async () => {
    h.readAiInstance.mockResolvedValue({ status: "errored" });
    h.restartAiInstance.mockRejectedValue(new Error("ingest answered 502"));
    const job = jobOf();

    await expect(runTask(job, "lock")).resolves.toMatchObject({ failed: true });

    expect(h.restartAiInstance).toHaveBeenCalledOnce();
    expect(job.moveToDelayed).not.toHaveBeenCalled();
    expect(h.markFailed).toHaveBeenCalledWith(TASK_ID, "internal", { settles: true });
  });

  it("settles as expired, starting nothing and logging an error, when the instance is not there past the deadline", async () => {
    vi.spyOn(Date, "now").mockReturnValue(DEADLINE + 1);
    h.readAiInstance.mockResolvedValue(null);

    await runTask(jobOf(), "lock");

    expect(h.createAiInstance).not.toHaveBeenCalled();
    expect(h.settleTaskForNode).toHaveBeenCalledWith(expect.anything(), expect.any(String), expect.objectContaining({ outcome: "expired" }));
    expect(h.error).toHaveBeenCalledWith(expect.objectContaining({ taskId: TASK_ID, instanceId: AI_ID }), expect.any(String));
  });

  it("settles as expired an instance still running at the deadline, then terminates it", async () => {
    vi.spyOn(Date, "now").mockReturnValue(DEADLINE + 1);

    await runTask(jobOf(), "lock");

    expect(h.markFailed).toHaveBeenCalledWith(TASK_ID, expect.any(String), { settles: true });
    expect(h.terminateAiInstance).toHaveBeenCalledExactlyOnceWith(AI_ID);
    expect(h.terminateAiInstance.mock.invocationCallOrder[0]!).toBeGreaterThan(h.markFailed.mock.invocationCallOrder[0]!);
  });
});

describe("the re-entry guard of a callback-mode task", () => {
  it("only replays the closing effects of a task already settled as failed, reading and starting nothing", async () => {
    h.getByIdInternal.mockResolvedValue(rowOf({ status: "failed", result: { callbackMode: true, outputGrants: [GRANT], settledAt: new Date(NOW - 10_000).toISOString() } }));

    await runTask(jobOf({ callbackMessage: resultMessage() }), "lock");

    expect(h.markRunning).not.toHaveBeenCalled();
    expect(h.settleMeasuredUpload).not.toHaveBeenCalled();
    expect(h.readAiInstance).not.toHaveBeenCalled();
    expect(h.createAiInstance).not.toHaveBeenCalled();
    expect(charges()).toEqual([]);
    expect(h.releaseHold).toHaveBeenCalledWith(TASK_ID);
  });

  it("runs a task failed by a retryable failure, not yet settled, as a fresh run", async () => {
    h.getByIdInternal.mockResolvedValue(rowOf({ status: "failed", result: null }));

    await expect(runTask(jobOf(), "lock")).rejects.toBeInstanceOf(DelayedError);

    expect(h.createAiInstance).toHaveBeenCalledWith(expect.objectContaining({ instanceId: AI_ID }));
  });

  it("goes on waiting on the instance of a retried task that already holds callbackMode, opening no second grant", async () => {
    h.getByIdInternal.mockResolvedValue(rowOf({ status: "failed", ...WAITING }));

    await expect(runTask(jobOf(), "lock")).rejects.toBeInstanceOf(DelayedError);

    expect(h.openAigcOutputs).not.toHaveBeenCalled();
    expect(h.readAiInstance).toHaveBeenCalledWith(AI_ID);
  });
});

describe("a callback-mode task waiting on its cost", () => {
  it("bills on the costs the cost message carries, never looking them up itself", async () => {
    h.getByIdInternal.mockResolvedValue(rowOf(costWaiting()));

    await runTask(jobOf({ callbackMessage: costMessage() }), "lock");

    expect(h.lookup).not.toHaveBeenCalled();
    expect(h.readAiInstance).not.toHaveBeenCalled();
    expect(h.markBilledAndCharge).toHaveBeenCalledExactlyOnceWith(TASK_ID, 18, expect.objectContaining({ amount: 18, provider: "fal", releaseHold: TASK_ID }));
    expect(h.extendHold).toHaveBeenCalled();
  });

  it("delivers a result its run never delivered before billing it", async () => {
    h.getByIdInternal.mockResolvedValue(rowOf(costWaiting({ delivered: false })));

    await runTask(jobOf({ callbackMessage: costMessage() }), "lock");

    expect(h.recordGenerationSuccess).toHaveBeenCalledWith(expect.objectContaining({ metadata: expect.objectContaining({ billing: "pending" }) }));
    expect(h.recordGenerationSuccess.mock.invocationCallOrder[0]!).toBeLessThan(h.markBilledAndCharge.mock.invocationCallOrder[0]!);
    expect(charges()).toEqual([18]);
    expect(h.lookup).not.toHaveBeenCalled();
  });

  it("reads the status route when woken by a result message, billing from a complete instance's output", async () => {
    h.getByIdInternal.mockResolvedValue(rowOf(costWaiting()));
    h.readAiInstance.mockResolvedValue({ status: "complete", output: costMessage() });

    await runTask(jobOf({ callbackMessage: resultMessage({ pending: [{ state: "pending", lookup: LOOKUP }] }) }), "lock");

    expect(h.readAiInstance).toHaveBeenCalledWith(AI_ID);
    expect(charges()).toEqual([18]);
    expect(h.lookup).not.toHaveBeenCalled();
  });

  it("checks again a poll interval later when woken by a result message while the instance still runs", async () => {
    h.getByIdInternal.mockResolvedValue(rowOf(costWaiting()));
    const job = jobOf({ callbackMessage: resultMessage({ pending: [{ state: "pending", lookup: LOOKUP }] }) });

    await expect(runTask(job, "lock")).rejects.toBeInstanceOf(DelayedError);

    expect(charges()).toEqual([]);
    expect(job.moveToDelayed).toHaveBeenCalledExactlyOnceWith(NOW + POLL, "lock");
  });

  it("checks again within the grace when the window ends with the instance still running", async () => {
    h.getByIdInternal.mockResolvedValue(rowOf(costWaiting()));
    vi.spyOn(Date, "now").mockReturnValue(NOW + WINDOW);
    const job = jobOf();

    await expect(runTask(job, "lock")).rejects.toBeInstanceOf(DelayedError);

    expect(charges()).toEqual([]);
    expect(h.lookup).not.toHaveBeenCalled();
    expect(job.moveToDelayed).toHaveBeenCalledExactlyOnceWith(NOW + WINDOW + POLL, "lock");
  });

  it("bills the known part as missing once the grace is used up, then terminates the instance", async () => {
    h.getByIdInternal.mockResolvedValue(rowOf(costWaiting()));
    vi.spyOn(Date, "now").mockReturnValue(NOW + WINDOW + GRACE);

    await runTask(jobOf(), "lock");

    expect(charges()).toEqual([12.5]);
    expect(h.lookup).not.toHaveBeenCalled();
    expect(h.terminateAiInstance).toHaveBeenCalledExactlyOnceWith(AI_ID);
    expect(h.terminateAiInstance.mock.invocationCallOrder[0]!).toBeGreaterThan(h.markBilledAndCharge.mock.invocationCallOrder[0]!);
  });

  it("bills the known part as missing when the window ends on an instance that ended with no costs found", async () => {
    h.getByIdInternal.mockResolvedValue(rowOf(costWaiting()));
    vi.spyOn(Date, "now").mockReturnValue(NOW + WINDOW);
    h.readAiInstance.mockResolvedValue({ status: "complete", output: resultMessage({ pending: [{ state: "pending", lookup: LOOKUP }] }) });

    await runTask(jobOf(), "lock");

    expect(h.readAiInstance).toHaveBeenCalledWith(AI_ID);
    expect(h.lookup).not.toHaveBeenCalled();
    expect(charges()).toEqual([12.5]);
    expect(h.terminateAiInstance).not.toHaveBeenCalled();
  });

  it("bills the known part as missing at once when the status read fails, reading once, then terminates the instance", async () => {
    h.getByIdInternal.mockResolvedValue(rowOf(costWaiting()));
    vi.spyOn(Date, "now").mockReturnValue(NOW + WINDOW);
    h.readAiInstance.mockRejectedValue(new Error("ingest answered 502"));
    const job = jobOf();

    await runTask(job, "lock");

    expect(h.readAiInstance).toHaveBeenCalledOnce();
    expect(job.moveToDelayed).not.toHaveBeenCalled();
    expect(charges()).toEqual([12.5]);
    expect(h.terminateAiInstance).toHaveBeenCalledExactlyOnceWith(AI_ID);
  });

  // Design F7 row costWait, column "cost window ended": an errored instance
  // ended without its cost message. Restarting it would run the model again.
  it("bills the known part as missing, without restarting, when the window ends on an errored instance, and logs it", async () => {
    h.getByIdInternal.mockResolvedValue(rowOf(costWaiting()));
    vi.spyOn(Date, "now").mockReturnValue(NOW + WINDOW);
    h.readAiInstance.mockResolvedValue({ status: "errored" });

    await runTask(jobOf(), "lock");

    expect(h.readAiInstance).toHaveBeenCalledWith(AI_ID);
    expect(h.restartAiInstance).not.toHaveBeenCalled();
    expect(h.lookup).not.toHaveBeenCalled();
    expect(charges()).toEqual([12.5]);
    expect(h.terminateAiInstance).not.toHaveBeenCalled();
    expect(h.error).toHaveBeenCalledWith(expect.objectContaining({ taskId: TASK_ID, instanceId: AI_ID }), expect.any(String));
  });
});

describe("finishFailedRun records whether the run is settled", () => {
  const END = {
    streamRedis: {} as never,
    taskId: TASK_ID,
    projectId: "proj-1",
    spaceId: "space-1",
    canvasDocName: "project-proj-1/canvas-space-1",
    nodeIds: ["node-1"],
    userId: "user-1",
    model: "nano-banana-2",
    params: {},
    source: undefined,
    toolId: undefined,
    sceneRowId: undefined,
    errorMessage: "internal",
  };

  it("marks the task failed and settled in one write when the run settles", async () => {
    await finishFailedRun({ ...END, settles: true });

    expect(h.markFailed).toHaveBeenCalledExactlyOnceWith(TASK_ID, "internal", { settles: true });
  });

  it("marks the task failed but not settled when a retry follows", async () => {
    await finishFailedRun({ ...END, settles: false });

    expect(h.markFailed).toHaveBeenCalledExactlyOnceWith(TASK_ID, "internal", { settles: false });
  });
});
