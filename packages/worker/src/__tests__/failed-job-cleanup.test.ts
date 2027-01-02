// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Unit tests for handlers/failed-job-cleanup.ts (#1569 hole ②).
 *
 * When BullMQ judges a job dead WITHOUT the handler's own failure paths
 * running (worker crashed after markRunning, stalled death after
 * maxStalledCount), nothing wrote the node's Yjs `handling` back — the
 * node stayed a zombie forever. `cleanupFailedJobNodes` is the
 * `worker.on('failed')` safety net that emits the standard failure
 * write-back for every target node of a FINALLY-failed job.
 *
 * No real Redis — publishNodeEvent from @breatic/core is fully mocked
 * (same pattern as the sibling dispatch suites).
 */

import { vi, describe, it, expect, beforeEach } from "vitest";
import type * as coreModule from "@breatic/core";

const mockPublishNodeEvent = vi.hoisted(() => vi.fn());
const mockSettleTaskForNode = vi.hoisted(() => vi.fn());
const mockReleaseHold = vi.hoisted(() => vi.fn(async (..._args: unknown[]) => undefined));
const mockSettleSceneRowById = vi.hoisted(() => vi.fn());
const mockAnnounceSpaceTasksVersion = vi.hoisted(() => vi.fn(async (..._args: unknown[]) => undefined));
const mockMarkBilledAndCharge = vi.hoisted(() => vi.fn(async (..._args: unknown[]) => true));
const mockUpdateGenerationCredits = vi.hoisted(() => vi.fn(async (..._args: unknown[]) => undefined));
const mockPendingChargeRequestId = vi.hoisted(() => vi.fn(async (..._args: unknown[]) => "req-1"));
const mockSettleCharge = vi.hoisted(() => vi.fn(async (..._args: unknown[]) => ({ billed: true })));
// Ending the task under its person's lock; it fails by default, so a case
// reaches the row-by-row settling that stands in when it does.
const mockFailTask = vi.hoisted(() => vi.fn(async (..._args: unknown[]): Promise<{ failed: boolean; publishFailures: unknown[] }> => {
  throw new Error("running-slot lock unavailable");
}));

vi.mock("@breatic/core", async (importOriginal) => ({
  ...await importOriginal<typeof coreModule>(),
  publishNodeEvent: mockPublishNodeEvent,
  publishActivityNew: vi.fn(),
  announceSpaceTasksVersion: mockAnnounceSpaceTasksVersion,
  projectActivitiesRepo: {
    insertGenerationFailedIfAbsent: vi.fn(),
    upsertGenerationSucceeded: vi.fn(),
  },
  projectsRepo: { findOwnerStudioId: vi.fn(async () => "studio-1") },
  getStreamRedis: vi.fn(),
  getRedis: vi.fn(),
  env: { ENV: "test", CREDIT_MULTIPLIER: 1 },
  logger: {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  },
  getStorageAdapter: vi.fn(),
  storageKey: vi.fn(),
}));

vi.mock("@breatic/domain", async () => ({
  // The real texts a charge is written with.
  ...(await import("@domain/credit/charge-activity.js")),
  // The real grading, so a failed run is logged and stored as it is.
  ...(await import("@domain/provider/grade-failure.js")),
  // The real judgement of a charge that came up short.
  ...(await import("@domain/credit/shortfall-line.js")),
  // The real job name the worker routes run steps by.
  RUN_STEP_JOB: (await import("@domain/task/tasks-queue.js")).RUN_STEP_JOB,
  // The real emitter, so what this file asserts stays the shape of the event
  // rather than the fact that a function was called. It reaches
  // `publishNodeEvent` through the core mock above.
  ...(await vi.importActual<Record<string, unknown>>(
    "@domain/canvas-node/node-state-events.js",
  )),
  settleTaskForNode: mockSettleTaskForNode,
  materialFacts: async () => new Map(),
  sceneTaskService: {
    generationOutcome: (await import("@domain/node-task/scene-task.service.js")).generationOutcome,
    settleById: mockSettleSceneRowById,
  },
  creditHoldService: { releaseHold: mockReleaseHold },
  runningSlotService: { failTask: mockFailTask },
  creditLotService: { pendingChargeRequestId: mockPendingChargeRequestId, settleCharge: mockSettleCharge },
  creditsForUsd: (usd: number) => usd * 100,
  toChargeCredits: (await import("@domain/credit/credit-math.js")).toChargeCredits,
  taskService: {
    getByIdInternal: vi.fn(),
    markRunning: vi.fn(),
    markFailed: vi.fn(),
    markCompletedAndBill: vi.fn(),
    markBilledAndCharge: mockMarkBilledAndCharge,
    recordProviderResult: vi.fn(),
  },
  nodeHistoryService: {
    recordGenerationSuccess: vi.fn(),
    recordGenerationFailure: vi.fn(),
    updateGenerationCredits: mockUpdateGenerationCredits,
  },
  buildToolSet: vi.fn(),
  runAgentLoop: vi.fn(),
  getModelCatalog: vi.fn(),
  resolveModelPricing: vi.fn(),
}));

vi.mock("@breatic/shared", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  canvasSpaceDocName: (pid: string, sid: string) => `project-${pid}/canvas-${sid}`,
}));

// ai is pulled in transitively by handlers/dispatch.ts (which we import for
// emitNodeStateFailed) — mock it so the provider chains never load (same as
// the sibling dispatch suites).
vi.mock("ai", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  tool: (c: Record<string, unknown>) => c,
  generateText: vi.fn(),
  streamText: vi.fn(),
  stepCountIs: vi.fn(),
}));

import {
  cleanupFailedJobNodes,
  reclaimFailedJobById,
} from "@worker/handlers/failed-job-cleanup.js";
import type { TaskJobData } from "@worker/handlers/dispatch.js";
import { threeDSpaceDocName } from "@breatic/shared";
import { taskService, nodeHistoryService } from "@breatic/domain";
import { logger, projectActivitiesRepo } from "@breatic/core";

const streamRedis = {} as never;

/**
 * Build a minimal failed-job stand-in.
 *
 * Terminal-failure signal is `finishedOn` (BullMQ sets it for BOTH terminal
 * paths — processJob's non-retry branch AND the stalled-death Lua — but
 * NOT for a retryable failure; source-verified against bullmq 5.30.0). A
 * retryable failure has finishedOn undefined.
 * @param data - Job payload overrides.
 * @param finishedOn - Terminal-completion epoch ms; undefined = retry pending.
 * @returns A job-shaped object for the cleanup helper.
 */
function jobWith(
  data: Partial<TaskJobData>,
  finishedOn: number | undefined = 1_700_000_000_000,
): { data: TaskJobData; finishedOn?: number } {
  return {
    data: {
      taskId: "t1",
      taskType: "generate",
      userId: "u1",
      params: {},
      ...data,
    } as TaskJobData,
    finishedOn,
  };
}

describe("cleanupFailedJobNodes (#1569 worker silent-death safety net)", () => {
  beforeEach(() => {
    mockPublishNodeEvent.mockReset();
    mockSettleTaskForNode.mockReset();
    vi.mocked(taskService.getByIdInternal).mockReset();
    vi.mocked(nodeHistoryService.recordGenerationSuccess).mockReset();
    vi.mocked(projectActivitiesRepo.upsertGenerationSucceeded).mockReset();
  });

  it("settles every target node's row of a finally-failed job", async () => {
    const job = jobWith({
      projectId: "p1",
      spaceId: "s1",
      targetNodeIds: ["n1", "n2"],
    });
    const emitted = await cleanupFailedJobNodes(streamRedis, job, "job stalled more than allowable limit");
    expect(emitted).toBe(2);
    expect(mockSettleTaskForNode).toHaveBeenCalledTimes(2);
    const [, docName, opts] = mockSettleTaskForNode.mock.calls[0] as [
      unknown,
      string,
      Record<string, unknown>,
    ];
    expect(docName).toContain("canvas-s1");
    expect(opts).toMatchObject({ nodeId: "n1", outcome: "failed" });
    expect(opts.errorMessage).toContain("stalled");
  });

  it("fires for a STALLED-DEATH job (finishedOn set) — the exact case the attemptsMade gate missed (#1569 bug B)", async () => {
    // BullMQ's moveStalledJobsToWait Lua moves a maxStalledCount-exceeded
    // job straight to the failed set: it HMSETs finishedOn but does NOT
    // increment attemptsMade. The old gate `attemptsMade < attempts` was
    // therefore true → cleanup skipped → the node stayed a zombie, which
    // is the PRIMARY death this safety net targets. finishedOn is the
    // reliable terminal signal.
    const stalled = jobWith({
      projectId: "p1",
      spaceId: "s1",
      targetNodeIds: ["n1"],
    });
    expect(await cleanupFailedJobNodes(streamRedis, stalled, "job stalled more than allowable limit")).toBe(1);
    expect(mockSettleTaskForNode).toHaveBeenCalledTimes(1);
  });

  it("does NOT emit while a retry is pending (finishedOn absent — the retry re-drives the node)", async () => {
    // Built inline (not via jobWith, whose default-param would re-supply a
    // finishedOn when passed `undefined`) so finishedOn is genuinely absent.
    const job = {
      data: {
        taskId: "t1",
        taskType: "generate",
        userId: "u1",
        params: {},
        projectId: "p1",
        spaceId: "s1",
        targetNodeIds: ["n1"],
      } as TaskJobData,
      // finishedOn intentionally absent — BullMQ leaves it undefined for a
      // retryable failure (job moved to delayed/waiting, not finished).
    };
    expect(await cleanupFailedJobNodes(streamRedis, job, "boom")).toBe(0);
    expect(mockSettleTaskForNode).not.toHaveBeenCalled();
  });

  // A job the queue gave up on is over, wherever it ran (inner#1611).
  it("releases the credits held for a finally-failed job, canvas or not", async () => {
    mockReleaseHold.mockClear();
    await cleanupFailedJobNodes(streamRedis, jobWith({ projectId: "p1", spaceId: "s1", targetNodeIds: ["n1"] }), "x");
    await cleanupFailedJobNodes(streamRedis, jobWith({ taskId: "t2" }), "x");
    expect(mockReleaseHold.mock.calls).toEqual([["t1"], ["t2"]]);
  });

  it("keeps the credits held while a retry is pending", async () => {
    mockReleaseHold.mockClear();
    const job = { data: { taskId: "t1", taskType: "generate", userId: "u1", params: {} } as TaskJobData };
    await cleanupFailedJobNodes(streamRedis, job, "boom");
    expect(mockReleaseHold).not.toHaveBeenCalled();
  });

  it("no-ops for non-canvas jobs (no projectId/spaceId or no targetNodeIds)", async () => {
    expect(
      await cleanupFailedJobNodes(streamRedis, jobWith({ targetNodeIds: ["n1"] }), "x"),
    ).toBe(0);
    expect(
      await cleanupFailedJobNodes(
        streamRedis,
        jobWith({ projectId: "p1", spaceId: "s1", targetNodeIds: [] }),
        "x",
      ),
    ).toBe(0);
    expect(await cleanupFailedJobNodes(streamRedis, undefined, "x")).toBe(0);
    expect(mockSettleTaskForNode).not.toHaveBeenCalled();
  });

  it("swallows settle errors per node (best-effort — one bad node must not skip the rest)", async () => {
    mockSettleTaskForNode
      .mockRejectedValueOnce(new Error("stream down"))
      .mockResolvedValueOnce(undefined);
    const job = jobWith({
      projectId: "p1",
      spaceId: "s1",
      targetNodeIds: ["n1", "n2"],
    });
    const emitted = await cleanupFailedJobNodes(streamRedis, job, "boom");
    expect(emitted).toBe(1);
    expect(mockSettleTaskForNode).toHaveBeenCalledTimes(2);
  });

  it("re-records node_history + emits SUCCESS (not failure) for a BILLED terminal-failed task (#1618 A / hole ①)", async () => {
    // A task that billed (Stage 3) then terminally failed before Stage-4
    // recorded — the crash-net must recover the paid result, not stamp
    // 'failed' over it.
    vi.mocked(taskService.getByIdInternal).mockResolvedValue({
      id: "t1",
      userId: "u1",
      taskType: "image",
      billedAt: new Date(),
      billedCredits: 4,
      durationMs: 1000,
      params: {},
      result: {
        model: "resolved-m",
        cost: 0.04,
        outputs: [{ url: "https://x/done.png", cover_url: "https://x/cover.png" }],
      },
    } as never);
    const job = jobWith({
      projectId: "p1",
      spaceId: "s1",
      targetNodeIds: ["n1"],
    });

    await cleanupFailedJobNodes(streamRedis, job, "job stalled more than allowable limit");

    // The billed result is re-recorded to node_history (recoverable via #1619).
    expect(nodeHistoryService.recordGenerationSuccess).toHaveBeenCalledTimes(1);
    expect(
      vi.mocked(nodeHistoryService.recordGenerationSuccess).mock.calls[0]![0],
    ).toMatchObject({ nodeId: "n1", content: "https://x/done.png", taskId: "t1" });
    // The row settles as DONE with the paid result on it, not as a failure
    // over a result the user already paid for.
    const [, , opts] = mockSettleTaskForNode.mock.calls[0] as [
      unknown,
      string,
      { outcome: string; result?: { content: string } },
    ];
    expect(opts.outcome).toBe("done");
    expect(opts.result?.content).toBe("https://x/done.png");
  });

  // The paid result already holds what the media container measured, and this
  // is the only delivery the node will ever get for it. Dropping the numbers
  // leaves it measuring its own media in the browser for a generation whose
  // asset row has them.
  it("carries the media numbers the paid result already holds", async () => {
    vi.mocked(taskService.getByIdInternal).mockResolvedValue({
      id: "t1",
      userId: "u1",
      taskType: "video",
      billedAt: new Date(),
      billedCredits: 4,
      durationMs: 1000,
      params: {},
      result: {
        model: "resolved-m",
        cost: 0.04,
        outputs: [
          {
            url: "https://x/done.mp4",
            cover_url: "https://x/cover.png",
            width: 1920,
            height: 1080,
            duration_seconds: 12.25,
          },
        ],
      },
    } as never);
    const job = jobWith({ projectId: "p1", spaceId: "s1", targetNodeIds: ["n1"] });

    await cleanupFailedJobNodes(streamRedis, job, "job stalled more than allowable limit");

    const [, , opts] = mockSettleTaskForNode.mock.calls[0] as [
      unknown,
      string,
      { result?: { width?: number | null; height?: number | null; duration?: number | null } },
    ];
    expect(opts.result).toMatchObject({
      width: 1920,
      height: 1080,
      duration: 12.25,
    });
  });

  it("#1622: threads the media preview + ACTUAL billed credits into the recovered success activity row (parity with the dispatch redelivery path)", async () => {
    // Gate-2 finding: the crash-net recovery writer is the SECOND billed-then-
    // crashed recovery path (the first being dispatch.ts redelivery, which was
    // updated). It must thread the same preview fields so a recovered success
    // row is not preview-less / credit-less / modality-generic. Data source:
    // outputs + billedCredits from the persisted task, kind from the taskType.
    vi.mocked(taskService.getByIdInternal).mockResolvedValue({
      id: "t1",
      userId: "u1",
      taskType: "image",
      billedAt: new Date(),
      billedCredits: 1.5,
      durationMs: 1000,
      params: {},
      result: {
        model: "m",
        cost: 0.04,
        outputs: [{ url: "https://x/done.png", cover_url: "https://x/cover.png" }],
      },
    } as never);
    const job = jobWith({
      projectId: "p1",
      spaceId: "s1",
      taskType: "image",
      targetNodeIds: ["n1"],
    });

    await cleanupFailedJobNodes(streamRedis, job, "job stalled more than allowable limit");

    expect(vi.mocked(projectActivitiesRepo.upsertGenerationSucceeded)).toHaveBeenCalledTimes(1);
    const arg = vi.mocked(projectActivitiesRepo.upsertGenerationSucceeded).mock.calls[0]![0];
    expect(arg.payload).toMatchObject({
      source: "task",
      executedOn: "backend",
      kind: "image",
      fileUrl: "https://x/done.png",
      thumbnailUrl: "https://x/cover.png",
      credits: 1.5,
      outputCount: 1,
    });
  });
});

describe("reclaimFailedJobById (#1580 #6 cross-process QueueEvents handler)", () => {
  beforeEach(() => {
    mockPublishNodeEvent.mockReset();
    mockSettleTaskForNode.mockReset();
    vi.mocked(taskService.getByIdInternal).mockReset();
    vi.mocked(nodeHistoryService.recordGenerationSuccess).mockReset();
  });

  it("fetches the job by id and writes back every target node of a finally-failed job", async () => {
    // QueueEvents 'failed' delivers only { jobId, failedReason } cross-process;
    // this handler re-fetches the job (retained by removeOnFail age) to read
    // its data + finishedOn, then delegates to the shared write-back.
    const job = jobWith({
      projectId: "p1",
      spaceId: "s1",
      targetNodeIds: ["n1", "n2"],
    });
    const getJob = vi.fn(async (id: string) => (id === "job-42" ? job : undefined));
    const emitted = await reclaimFailedJobById(
      { getJob },
      streamRedis,
      "job-42",
      "boom",
    );
    expect(getJob).toHaveBeenCalledWith("job-42");
    expect(emitted).toBe(2);
    expect(mockSettleTaskForNode).toHaveBeenCalledTimes(2);
  });

  it("no-ops when the job cannot be fetched (removed / unknown id)", async () => {
    const getJob = vi.fn(async () => undefined);
    const emitted = await reclaimFailedJobById(
      { getJob },
      streamRedis,
      "gone",
      "boom",
    );
    expect(emitted).toBe(0);
    expect(mockSettleTaskForNode).not.toHaveBeenCalled();
  });

  it("still respects the finishedOn terminal gate (a retryable fetched job → no write-back)", async () => {
    const retryable = {
      data: {
        taskId: "t1",
        taskType: "generate",
        userId: "u1",
        params: {},
        projectId: "p1",
        spaceId: "s1",
        targetNodeIds: ["n1"],
      } as TaskJobData,
      // finishedOn absent — retry pending.
    };
    const getJob = vi.fn(async () => retryable);
    expect(
      await reclaimFailedJobById({ getJob }, streamRedis, "j", "boom"),
    ).toBe(0);
    expect(mockSettleTaskForNode).not.toHaveBeenCalled();
  });
});

/**
 * A 3D Space's generation row is settled by the crash net too (inner#1691,
 * design section 5). The job names the row by `sceneRowId` and targets no
 * node, so a billed result lands on that row as done with its asset, and an
 * unbilled death settles it as failed.
 */
describe("cleanupFailedJobNodes for a 3D Space generation (inner#1691)", () => {
  const ROW = {
    id: "row-1",
    projectId: "p1",
    spaceId: "s1",
    nodeId: null,
    kind: "generation",
    action: "generate",
    status: "running",
    startedByUserId: "u1",
    startedAt: new Date(1_700_000_000_000),
    settledAt: null,
    budgetMs: 7_200_000,
    label: "a wooden chair",
    errorMessage: null,
    nodeHistoryId: null,
    assetId: null,
  };

  /**
   * A finally-failed 3D generation job.
   * @returns The job.
   */
  function sceneJob(): { data: TaskJobData; finishedOn?: number } {
    return jobWith({
      taskType: "three_d",
      model: "tripo-h3.1-t23d",
      projectId: "p1",
      spaceId: "s1",
      targetNodeIds: [],
      sceneRowId: "row-1",
    });
  }

  beforeEach(() => {
    mockFailTask.mockClear();
    mockSettleTaskForNode.mockReset();
    mockSettleSceneRowById.mockReset();
    mockAnnounceSpaceTasksVersion.mockClear();
    vi.mocked(taskService.getByIdInternal).mockReset();
    vi.mocked(projectActivitiesRepo.upsertGenerationSucceeded).mockReset();
    vi.mocked(projectActivitiesRepo.insertGenerationFailedIfAbsent).mockReset();
    mockSettleSceneRowById.mockResolvedValue({ row: ROW, applied: true, assetWritten: true });
  });

  it("settles a billed result on the row as done and records a success, not a failure", async () => {
    vi.mocked(taskService.getByIdInternal).mockResolvedValue({
      id: "t1",
      userId: "u1",
      taskType: "three_d",
      billedAt: new Date(),
      billedCredits: 0.24,
      durationMs: 1000,
      params: {},
      result: {
        model: "tripo-h3.1-t23d",
        cost: 0.24,
        outputs: [{ url: "https://x/out.glb", asset_id: "asset-glb" }],
      },
    } as never);

    await cleanupFailedJobNodes(streamRedis, sceneJob(), "job stalled more than allowable limit");

    expect(mockSettleSceneRowById).toHaveBeenCalledExactlyOnceWith("row-1", { outcome: "done", assetId: "asset-glb", notice: null });
    expect(mockAnnounceSpaceTasksVersion).toHaveBeenCalledWith(threeDSpaceDocName("p1", "s1"));
    expect(vi.mocked(projectActivitiesRepo.upsertGenerationSucceeded)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(projectActivitiesRepo.upsertGenerationSucceeded).mock.calls[0]![0]).toMatchObject({
      projectId: "p1",
      type: "generation:succeeded",
      spaceId: "s1",
      nodeId: null,
      taskId: "t1",
      payload: { fileUrl: "https://x/out.glb", credits: 0.24, outputCount: 1 },
    });
    expect(vi.mocked(projectActivitiesRepo.insertGenerationFailedIfAbsent)).not.toHaveBeenCalled();
    expect(mockSettleTaskForNode).not.toHaveBeenCalled();
  });

  // inner#1692: a run whose optional rig failed stored the notice on its result.
  it("settles a billed result whose rig failed on the row with the notice", async () => {
    vi.mocked(taskService.getByIdInternal).mockResolvedValue({
      id: "t1",
      userId: "u1",
      taskType: "three_d",
      billedAt: new Date(),
      billedCredits: 0.24,
      durationMs: 1000,
      params: { rig_skeleton: true },
      result: {
        model: "tripo-h3.1-t23d",
        cost: 0.24,
        notice: "rig_failed",
        outputs: [{ url: "https://x/out.glb", asset_id: "asset-glb" }],
      },
    } as never);

    await cleanupFailedJobNodes(streamRedis, sceneJob(), "job stalled more than allowable limit");

    expect(mockSettleSceneRowById).toHaveBeenCalledExactlyOnceWith("row-1", { outcome: "done", assetId: "asset-glb", notice: "rig_failed" });
  });

  it("settles an unbilled death on the row as failed with a stored cause", async () => {
    vi.mocked(taskService.getByIdInternal).mockResolvedValue({
      id: "t1",
      userId: "u1",
      taskType: "three_d",
      billedAt: null,
      params: {},
      result: null,
    } as never);

    await cleanupFailedJobNodes(streamRedis, sceneJob(), "job stalled more than allowable limit");

    expect(mockSettleSceneRowById).toHaveBeenCalledExactlyOnceWith("row-1", { outcome: "failed", errorMessage: "internal" });
    expect(mockAnnounceSpaceTasksVersion).toHaveBeenCalledWith(threeDSpaceDocName("p1", "s1"));
    expect(vi.mocked(projectActivitiesRepo.upsertGenerationSucceeded)).not.toHaveBeenCalled();
    expect(mockSettleTaskForNode).not.toHaveBeenCalled();
  });
  it("leaves the rows to the running-slot ending when it ends the task, settling none of them a second time (inner#1968)", async () => {
    vi.mocked(taskService.getByIdInternal).mockResolvedValue({
      id: "t1",
      userId: "u1",
      taskType: "three_d",
      billedAt: null,
      params: {},
      result: null,
    } as never);
    mockFailTask.mockResolvedValueOnce({ failed: true, publishFailures: [] });

    await cleanupFailedJobNodes(streamRedis, sceneJob(), "job stalled more than allowable limit");

    expect(mockFailTask).toHaveBeenCalledExactlyOnceWith("t1", "Task failed: job stalled more than allowable limit");
    expect(mockSettleSceneRowById).not.toHaveBeenCalled();
    expect(mockSettleTaskForNode).not.toHaveBeenCalled();
    expect(vi.mocked(projectActivitiesRepo.insertGenerationFailedIfAbsent)).toHaveBeenCalled();
  });
});

describe("a task waiting on its cost whose job died (inner#1743)", () => {
  const RESULT = {
    model: "m",
    outputs: [{ url: "https://cdn/out.png" }],
    costWait: { credits: 10, attempts: 2, servedBy: "wavespeed", windowEndsAt: 0, delivered: true },
    pendingCosts: [
      { lookup: { upstream: "wavespeed", predictionId: "p-1" }, cost: { state: "known", usd: 0.05, source: "billing" } },
      { lookup: { upstream: "wavespeed", predictionId: "p-2" } },
    ],
  };
  const JOB = jobWith({ projectId: "p1", spaceId: "s1", targetNodeIds: ["n1"], taskType: "image" });

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(projectActivitiesRepo.upsertGenerationSucceeded).mockResolvedValue("activity-1");
  });

  it("bills what was known and what its lookups found, the unanswered one as nothing, and writes the final amount", async () => {
    vi.mocked(taskService.getByIdInternal).mockResolvedValue({ userId: "u1", billedAt: null, durationMs: 3_000, result: RESULT } as never);

    await cleanupFailedJobNodes(streamRedis, JOB, "stalled");

    expect(mockMarkBilledAndCharge).toHaveBeenCalledWith("t1", 15, expect.objectContaining({ amount: 15, provider: "wavespeed", releaseHold: "t1" }));
    expect(mockSettleCharge).toHaveBeenCalledWith("req-1");
    expect(mockUpdateGenerationCredits).toHaveBeenCalledWith("t1", 15);
    // The charge releases the hold; the net does not release it first, and the node is not failed over a delivered result.
    expect(mockReleaseHold).not.toHaveBeenCalled();
    expect(mockSettleTaskForNode).not.toHaveBeenCalled();
    expect(vi.mocked(projectActivitiesRepo.insertGenerationFailedIfAbsent)).not.toHaveBeenCalled();
  });

  it("delivers a result its run never delivered before billing it", async () => {
    vi.mocked(taskService.getByIdInternal).mockResolvedValue({
      userId: "u1",
      billedAt: null,
      durationMs: 3_000,
      result: { ...RESULT, costWait: { ...RESULT.costWait, delivered: false } },
    } as never);
    vi.mocked(nodeHistoryService.recordGenerationSuccess).mockResolvedValue({ id: "h-1" } as never);

    await cleanupFailedJobNodes(streamRedis, JOB, "stalled");

    expect(vi.mocked(nodeHistoryService.recordGenerationSuccess)).toHaveBeenCalledWith(
      expect.objectContaining({ metadata: expect.objectContaining({ credits: 10, billing: "pending" }) }),
    );
    expect(mockSettleTaskForNode).toHaveBeenCalledWith(expect.anything(), expect.any(String), expect.objectContaining({ outcome: "done" }));
    expect(mockMarkBilledAndCharge).toHaveBeenCalled();
  });

  it("still bills when delivering a result its run never delivered fails, and says so", async () => {
    vi.mocked(taskService.getByIdInternal).mockResolvedValue({
      userId: "u1",
      billedAt: null,
      durationMs: 3_000,
      result: { ...RESULT, costWait: { ...RESULT.costWait, delivered: false } },
    } as never);
    vi.mocked(nodeHistoryService.recordGenerationSuccess).mockRejectedValueOnce(new Error("db down"));

    await cleanupFailedJobNodes(streamRedis, JOB, "stalled");

    expect(mockMarkBilledAndCharge).toHaveBeenCalledWith("t1", 15, expect.anything());
    expect(mockSettleCharge).toHaveBeenCalledWith("req-1");
    expect(vi.mocked(logger.error)).toHaveBeenCalledWith(expect.objectContaining({ taskId: "t1" }), "crash_net_waiting_delivery_failed");
  });

  it("does every write after the charge however one of them fails, saying which", async () => {
    vi.mocked(taskService.getByIdInternal).mockResolvedValue({ userId: "u1", billedAt: null, durationMs: 3_000, result: RESULT } as never);
    mockUpdateGenerationCredits.mockRejectedValueOnce(new Error("db down"));

    await expect(cleanupFailedJobNodes(streamRedis, JOB, "stalled")).resolves.toBe(1);

    expect(mockSettleCharge).toHaveBeenCalledWith("req-1");
    expect(vi.mocked(projectActivitiesRepo.upsertGenerationSucceeded)).toHaveBeenCalled();
    expect(vi.mocked(logger.error)).toHaveBeenCalledWith(expect.objectContaining({ taskId: "t1", write: "history_credits" }), "waiting_task_write_failed");
  });

  it("delivers the known part rounded to the cent while it is still billing", async () => {
    vi.mocked(taskService.getByIdInternal).mockResolvedValue({
      userId: "u1",
      billedAt: null,
      durationMs: 3_000,
      result: { ...RESULT, costWait: { ...RESULT.costWait, credits: 0.004, delivered: false } },
    } as never);
    vi.mocked(nodeHistoryService.recordGenerationSuccess).mockResolvedValue({ id: "h-1" } as never);

    await cleanupFailedJobNodes(streamRedis, JOB, "stalled");

    expect(vi.mocked(nodeHistoryService.recordGenerationSuccess)).toHaveBeenCalledWith(
      expect.objectContaining({ metadata: expect.objectContaining({ credits: 0.01, billing: "pending" }) }),
    );
  });

  it("writes the billed amount on the rows of a task billed after waiting, when the net delivers it again", async () => {
    vi.mocked(taskService.getByIdInternal).mockResolvedValue({ userId: "u1", billedAt: new Date(), billedCredits: 15, durationMs: 3_000, result: RESULT } as never);
    vi.mocked(nodeHistoryService.recordGenerationSuccess).mockResolvedValue({ id: "h-1" } as never);

    await cleanupFailedJobNodes(streamRedis, JOB, "stalled");

    expect(mockUpdateGenerationCredits).toHaveBeenCalledWith("t1", 15);
    expect(mockMarkBilledAndCharge).not.toHaveBeenCalled();
  });
});
