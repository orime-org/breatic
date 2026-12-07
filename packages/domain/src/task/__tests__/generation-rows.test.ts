// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Opening the task rows a generation leaves on its target nodes (#186, §4.2), and ending a run that failed before its
 * job was queued.
 *
 * A generation and a mini-tool both write to nodes the caller named, and one request may name several, so this opens
 * one row per node, all carrying the same job id, and publishes each node's counts. A run that names no node opens
 * nothing: an append-mode generation whose result node the browser creates has no corner to count in yet.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  open: vi.fn(),
  settle: vi.fn(),
  emit: vi.fn(),
  releaseHold: vi.fn(),
  markFailed: vi.fn(),
}));

vi.mock("@breatic/core", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getStreamRedis: () => ({}),
  getNodeTaskConfig: () => ({ default_budget_ms: 7_200_000 }),
}));
vi.mock("@domain/node-task/node-task.service.js", () => ({ open: h.open, settle: h.settle }));
vi.mock("@domain/task/running-slot.service.js", () => ({
  withPendingTask: async <T>(_taskId: string, callback: () => Promise<T>): Promise<T> => callback(),
}));
vi.mock("@domain/canvas-node/node-state-events.js", () => ({ emitNodeTaskCounts: h.emit }));
vi.mock("@domain/credit/creditHold.service.js", () => ({ releaseHold: h.releaseHold }));
vi.mock("@domain/task/task.service.js", () => ({ markFailed: h.markFailed }));

import { RowOpenFailed, failOpenedRows, openGenerationRows, settleUnqueuedRun } from "@domain/task/generation-rows.js";

const PROJECT = "11111111-1111-4111-8111-111111111111";
const SPACE = "33333333-3333-4333-8333-333333333333";
const NODE_A = "44444444-4444-4444-8444-44444444444a";
const NODE_B = "44444444-4444-4444-8444-44444444444b";
const COUNTS = { running: 1, waiting: 0, done: 0, failed: 0, expired: 0 };

/**
 * Open the rows of a run on some nodes.
 * @param nodeIds - Its target nodes.
 * @returns What opening came to.
 */
function openOn(nodeIds: string[]): ReturnType<typeof openGenerationRows> {
  return openGenerationRows({ projectId: PROJECT, spaceId: SPACE, nodeIds, startedByUserId: "user-1", taskId: "job-1", action: "generate", label: "seedream-4" });
}

beforeEach(() => {
  vi.clearAllMocks();
  h.open.mockResolvedValue({ id: "task-row-1", counts: COUNTS });
  h.settle.mockResolvedValue({ counts: { ...COUNTS, running: 0, failed: 1 } });
  h.emit.mockResolvedValue(undefined);
});

describe("opening a generation's task rows", () => {
  it("opens one row per target node, all naming the same job, with the configured budget", async () => {
    const opened = await openOn([NODE_A, NODE_B]);

    expect(h.open.mock.calls.map((c) => (c[0] as { nodeId: string }).nodeId)).toEqual([NODE_A, NODE_B]);
    for (const [args] of h.open.mock.calls) {
      expect(args).toMatchObject({ projectId: PROJECT, spaceId: SPACE, kind: "generation", action: "generate", startedByUserId: "user-1", taskId: "job-1", label: "seedream-4", budgetMs: 7_200_000 });
    }
    expect(opened).toEqual({ rows: [{ nodeId: NODE_A, rowId: "task-row-1" }, { nodeId: NODE_B, rowId: "task-row-1" }], publishFailures: [] });
  });

  it("publishes each node's counts in the canvas document", async () => {
    await openOn([NODE_A, NODE_B]);

    expect(h.emit.mock.calls.map((c) => c[2])).toEqual([NODE_A, NODE_B]);
    expect(h.emit.mock.calls[0]?.[1]).toBe(`project-${PROJECT}/canvas-${SPACE}`);
  });

  it("hands back a count event that did not go out instead of failing the run", async () => {
    const lost = new Error("stream down");
    h.emit.mockRejectedValueOnce(lost);

    expect((await openOn([NODE_A])).publishFailures).toEqual([lost]);
  });

  it("opens nothing when the run names no node", async () => {
    expect(await openOn([])).toEqual({ rows: [], publishFailures: [] });
    expect(h.open).not.toHaveBeenCalled();
    expect(h.emit).not.toHaveBeenCalled();
  });

  it("stops the run with 503 when a node's row cannot be opened, carrying the node and the cause", async () => {
    // The row is the only path a result takes back to the node (design §4.6.5): carrying on would bill the user for a
    // result that can never be delivered, and the second node is never reached.
    const cause = new Error("no database");
    h.open.mockRejectedValueOnce(cause);

    const refused = await openOn([NODE_A, NODE_B]).catch((err: unknown) => err);

    expect(refused).toBeInstanceOf(RowOpenFailed);
    expect(refused).toMatchObject({ statusCode: 503, nodeId: NODE_A, cause });
    expect(h.open).toHaveBeenCalledTimes(1);
    expect(h.emit).not.toHaveBeenCalled();
  });

  it("leaves every row to the admission rollback when a later destination cannot open (inner#1968 H-41)", async () => {
    h.open.mockResolvedValueOnce({ id: "row-a", counts: COUNTS });
    h.open.mockRejectedValueOnce(new Error("no database"));

    await expect(openOn([NODE_A, NODE_B])).rejects.toMatchObject({ statusCode: 503 });
    expect(h.settle).not.toHaveBeenCalled();
    expect(h.emit).not.toHaveBeenCalled();
  });
});

describe("ending a run that was not queued", () => {
  it("settles each opened row as failed with the cause and publishes its counts", async () => {
    await failOpenedRows(PROJECT, SPACE, [{ nodeId: NODE_A, rowId: "row-a" }], "internal");

    expect(h.settle).toHaveBeenCalledWith({ taskId: "row-a", outcome: "failed", errorMessage: "internal" });
    expect(h.emit).toHaveBeenCalledWith({}, `project-${PROJECT}/canvas-${SPACE}`, NODE_A, expect.anything(), undefined);
  });

  it("releases the hold, fails the task and settles the rows, each whatever the others did, handing back what each threw", async () => {
    const holdLost = new Error("hold");
    const rowsLost = new Error("rows");
    h.releaseHold.mockRejectedValueOnce(holdLost);
    const settleRows = vi.fn(async () => { throw rowsLost; });

    const failures = await settleUnqueuedRun("job-1", "internal", settleRows);

    expect(h.markFailed).toHaveBeenCalledWith("job-1", "internal");
    expect(settleRows).toHaveBeenCalled();
    expect(failures).toEqual([holdLost, rowsLost]);
  });
});
