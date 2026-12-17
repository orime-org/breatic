// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * What a failed run does to finish.
 *
 * Four things end a run that did not produce anything: the task row is
 * marked failed, each target node gets a history entry, the node's own row is
 * settled so the count stops saying a run is happening, and the project feed
 * gets the outcome. Each of the handler's exits used to spell all four out
 * for itself, and no two spelled them the same way — one skipped the history
 * and the feed entirely, two dropped the node id from the feed row, and one
 * stamped different text on the task row than on everything else.
 *
 * Two of the four record the ATTEMPT and two record the OUTCOME, which is why
 * only the second pair is gated: a retry still to come has not produced an
 * outcome yet, and settling the row then marks it failed while the next
 * attempt is still on its way.
 *
 * No real Redis / DB — everything is mocked.
 */

import { vi, describe, it, expect, beforeEach } from "vitest";

const mockMarkFailed = vi.hoisted(() => vi.fn(async () => true));
const mockRecordAttemptError = vi.hoisted(() => vi.fn(async () => true));
const mockRecordFailure = vi.hoisted(() => vi.fn());
const mockSettleTaskForNode = vi.hoisted(() => vi.fn());
const mockInsertActivity = vi.hoisted(() => vi.fn());
const mockPublishActivity = vi.hoisted(() => vi.fn());
const mockFailOpenSteps = vi.hoisted(() => vi.fn());
const mockReleaseHold = vi.hoisted(() => vi.fn(async (..._args: unknown[]) => undefined));
const mockLogError = vi.hoisted(() => vi.fn());

vi.mock("@breatic/core", () => ({
  getStreamRedis: vi.fn(() => ({})),
  getWorkerConfig: vi.fn(() => ({})),
  getAgentConfig: vi.fn(() => ({})),
  projectActivitiesRepo: {
    insertGenerationFailedIfAbsent: mockInsertActivity,
    upsertGenerationSucceeded: vi.fn(),
  },
  publishActivityNew: mockPublishActivity,
  getStorageAdapter: vi.fn(),
  getRawEnvVar: vi.fn(),
  getUnderstandConfig: vi.fn(() => ({})),
  storageKey: vi.fn(),
  env: {},
  NotFoundError: class extends Error {},
  logger: { info: vi.fn(), warn: vi.fn(), error: mockLogError, debug: vi.fn() },
}));
vi.mock("@breatic/domain", async () => ({
  // The real grading, so a failed run is logged and stored as it is.
  ...(await import("@domain/provider/grade-failure.js")),
  creditHoldService: { releaseHold: mockReleaseHold },
  buildAgentConfig: vi.fn(),
  generateTextRetry: vi.fn(),
  taskService: { markFailed: mockMarkFailed },
  // An attempt with a retry to come keeps the task running (inner#1968 design 3.9).
  taskRepo: { recordAttemptError: mockRecordAttemptError },
  upstreamStepRepo: { failOpenSteps: mockFailOpenSteps },
  assetService: {},
  creditLotService: {},
  nodeHistoryService: { recordGenerationFailure: mockRecordFailure },
  settleTaskForNode: mockSettleTaskForNode,
  understandMediaAt: vi.fn(),
  UNDERSTAND_PINS: {},
  extractPromptText: vi.fn(),
}));
vi.mock("@breatic/shared", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  canvasSpaceDocName: (p: string, s: string) => `project-${p}/canvas-${s}`,
  extractPromptText: vi.fn(),
}));

import { finishFailedRun } from "@worker/handlers/dispatch.js";

const END = {
  streamRedis: {} as never,
  taskId: "task-1",
  projectId: "proj-1",
  spaceId: "space-1",
  canvasDocName: "project-proj-1/canvas-space-1",
  nodeIds: ["node-1"],
  userId: "user-1",
  model: "some-model",
  params: { a: 1 },
  // One word from the lane vocabulary. Widened to `string` by inference, this
  // fixture would stop saying which lane it stands for.
  source: "task" as const,
  toolId: undefined,
  errorMessage: "it broke",
  settles: true,
};

describe("a stale run that fails a task waiting on its cost (inner#1743)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  // The task's result is delivered and its own job bills it: the failure writes nothing.
  it("leaves the steps, the hold, the history, the node and the feed alone", async () => {
    mockMarkFailed.mockResolvedValueOnce(false);

    await finishFailedRun(END);

    expect(mockFailOpenSteps).not.toHaveBeenCalled();
    expect(mockReleaseHold).not.toHaveBeenCalled();
    expect(mockRecordFailure).not.toHaveBeenCalled();
    expect(mockSettleTaskForNode).not.toHaveBeenCalled();
    expect(mockInsertActivity).not.toHaveBeenCalled();
  });
});

describe("a failed run that is the last word", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("marks the task row failed with the same text everything else carries", async () => {
    await finishFailedRun(END);

    expect(mockMarkFailed).toHaveBeenCalledWith("task-1", "it broke", { settles: true });
    expect(mockRecordFailure).toHaveBeenCalledWith(
      expect.objectContaining({ errorMessage: "it broke" }),
    );
    expect(mockSettleTaskForNode).toHaveBeenCalledWith(
      expect.anything(),
      expect.any(String),
      expect.objectContaining({ errorMessage: "it broke" }),
    );
  });

  // A step still pending or submitted will not run again once the run is
  // over, so it is closed with the run's own reason.
  it("fails the upstream steps the run leaves open", async () => {
    await finishFailedRun(END);

    expect(mockFailOpenSteps).toHaveBeenCalledWith("task-1", "it broke");
  });

  // The run is over, so what was held for it is free again (inner#1611).
  it("releases the credits held for the run", async () => {
    await finishFailedRun(END);

    expect(mockReleaseHold).toHaveBeenCalledWith("task-1");
  });

  it("still records the outcome when the release fails, and logs it", async () => {
    mockReleaseHold.mockRejectedValueOnce(new Error("db down"));
    await finishFailedRun(END);

    expect(mockSettleTaskForNode).toHaveBeenCalled();
    expect(mockLogError).toHaveBeenCalledWith(
      expect.objectContaining({ taskId: "task-1" }),
      "credit_hold_release_failed",
    );
  });

  it("gives every target node a history entry", async () => {
    await finishFailedRun({ ...END, nodeIds: ["node-1", "node-2"] });

    expect(mockRecordFailure).toHaveBeenCalledTimes(2);
  });

  it("settles the row each node opened", async () => {
    await finishFailedRun({ ...END, nodeIds: ["node-1", "node-2"] });

    expect(mockSettleTaskForNode).toHaveBeenCalledTimes(2);
  });

  // A feed row that names its node is one the user can open from. The
  // handler's exits disagreed on this: one passed the id, two did not, so
  // the same single-node failure landed pinned or unpinned depending on
  // which way out the run took.
  it("pins the feed row to the node when the run had exactly one", async () => {
    await finishFailedRun(END);

    expect(mockInsertActivity).toHaveBeenCalledWith(
      expect.objectContaining({ nodeId: "node-1", type: "generation:failed" }),
    );
  });

  // Several nodes have no single one to pin to, and the feed row says so
  // rather than picking one of them.
  it("leaves the feed row unpinned when the run had several", async () => {
    await finishFailedRun({ ...END, nodeIds: ["node-1", "node-2"] });

    expect(mockInsertActivity).toHaveBeenCalledWith(
      expect.objectContaining({ nodeId: null }),
    );
  });
});

describe("a failed attempt with a retry still to come", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  // The first pair records the attempt, which happened: its cause on the
  // task row, which stays running and keeps its running slot (inner#1968
  // design 3.9), and its history entry. The second pair records the outcome,
  // which has not been reached: settling now marks the row failed while the
  // next attempt is on its way, and the feed records outcomes rather than
  // attempts.
  it("records the attempt and leaves the outcome open", async () => {
    await finishFailedRun({ ...END, settles: false });

    expect(mockRecordAttemptError).toHaveBeenCalledWith("task-1", "it broke");
    expect(mockMarkFailed).not.toHaveBeenCalled();
    expect(mockRecordFailure).toHaveBeenCalledTimes(1);
    expect(mockSettleTaskForNode).not.toHaveBeenCalled();
    expect(mockInsertActivity).not.toHaveBeenCalled();
  });

  // The retry resumes from the steps: a submitted one keeps polling its
  // prediction, a pending one is sent again.
  it("leaves the upstream steps open for the retry", async () => {
    await finishFailedRun({ ...END, settles: false });

    expect(mockFailOpenSteps).not.toHaveBeenCalled();
  });

  // The retry will still be charged, so its credits stay held.
  it("keeps the run's credits held", async () => {
    await finishFailedRun({ ...END, settles: false });

    expect(mockReleaseHold).not.toHaveBeenCalled();
  });
});

describe("a failed run with nothing on the canvas", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("writes no history and settles nothing when it named no node", async () => {
    await finishFailedRun({ ...END, nodeIds: [] });

    expect(mockMarkFailed).toHaveBeenCalledTimes(1);
    expect(mockRecordFailure).not.toHaveBeenCalled();
    expect(mockSettleTaskForNode).not.toHaveBeenCalled();
  });

  it("settles nothing when the run belongs to no canvas space", async () => {
    await finishFailedRun({ ...END, canvasDocName: undefined });

    expect(mockSettleTaskForNode).not.toHaveBeenCalled();
    expect(mockRecordFailure).toHaveBeenCalledTimes(1);
  });

  it("records no feed row for a run with no project", async () => {
    await finishFailedRun({ ...END, projectId: undefined });

    expect(mockInsertActivity).not.toHaveBeenCalled();
  });
});
