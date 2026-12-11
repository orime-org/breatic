// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { initCore } from "@breatic/core";
import { t } from "@breatic/shared";
import type * as DomainModule from "@breatic/domain";
import type * as CreditPrecheck from "@server/modules/credit/credit-precheck.service.js";

const open = vi.fn(async () => ({ id: "node-row", counts: { running: 1, done: 0, failed: 0, expired: 0 } }));
const settle = vi.fn(async (_opts: { taskId: string; outcome: string; errorMessage: string }) => ({ counts: { running: 0, done: 0, failed: 1, expired: 0 } }));
const setJobId = vi.fn(async () => undefined);
const markFailed = vi.fn(async (_taskId: string, _reason: string) => undefined);
const releaseHold = vi.fn(async (_taskId: string) => undefined);
const reserve = vi.fn(async (_project: string, _user: string, _task: string, _credits: number) => undefined);

// The rows' opening and settling are domain's (generation-rows.test.ts there); these doubles write through the
// fixtures above, so this suite sees which of them a rowed run's failure path reaches.
vi.mock("@breatic/domain", async (importOriginal) => {
  const actual = await importOriginal<typeof DomainModule>();
  return {
    ...actual,
    taskService: { ...actual.taskService, setJobId, markFailed },
    creditHoldService: { ...actual.creditHoldService, releaseHold },
    openGenerationRows: async (opts: { nodeIds: string[] }) => {
      const rows = [];
      for (const nodeId of opts.nodeIds) {
        try {
          rows.push({ nodeId, rowId: (await open()).id });
        } catch (err) {
          throw new actual.RowOpenFailed(nodeId, err);
        }
      }
      return { rows, publishFailures: [] };
    },
    failOpenedRows: async (_projectId: string, _spaceId: string, rows: Array<{ rowId: string }>, reason: string) => {
      for (const row of rows) await settle({ taskId: row.rowId, outcome: "failed", errorMessage: reason });
      return [];
    },
    settleUnqueuedRun: async (taskId: string, reason: string, settleRows: () => Promise<unknown>) => {
      await releaseHold(taskId);
      await markFailed(taskId, reason);
      await settleRows();
      return [];
    },
  };
});
vi.mock("@server/modules/credit/credit-precheck.service.js", async (importOriginal) => ({
  ...await importOriginal<typeof CreditPrecheck>(),
  reserveForRun: reserve,
}));
vi.mock("@server/modules/task/publish-counts.js", () => ({ publishCountsQuietly: vi.fn(async () => undefined) }));

const { startRowedRun } = await import("@server/modules/task/generation-task.js");

beforeAll(() => {
  initCore({ DATABASE_URL: "postgres://localhost:5432/breatic_test", NODE_ENV: "test" });
});
beforeEach(() => vi.clearAllMocks());

// A rowed run holds nothing itself: its admission held its credits before any row (inner#1968 design 3.10 U9).
describe("rowed run failure settlement", () => {
  it.each(["completed", "failed"] as const)("uses a lane's committed %s decision without legacy task or hold cleanup", async (status) => {
    const settleFailure = vi.fn(async () => status);
    const result = await startRowedRun({
      taskId: "task", projectId: "project", spaceId: "space", nodeIds: ["node"],
      userId: "user", action: "mini_tool", label: "analysis",
      enqueue: async () => { throw new Error("fixture_queue_acknowledgement_failed"); },
      logTag: "test", settleFailure,
    });
    expect(result).toBe(status === "completed" ? "pending" : "failed");
    expect(settleFailure).toHaveBeenCalledExactlyOnceWith("internal");
    expect(releaseHold).not.toHaveBeenCalled();
    expect(markFailed).not.toHaveBeenCalled();
    if (status === "completed") expect(settle).not.toHaveBeenCalled();
    else expect(settle).toHaveBeenCalledExactlyOnceWith({ taskId: "node-row", outcome: "failed", errorMessage: "internal" });
  });

  it("propagates a failed lane transaction without falling back to destructive cleanup", async () => {
    const queueError = new Error("fixture_queue_failure"); const transactionError = new Error("fixture_transaction_failure");
    const settleFailure = vi.fn(async () => { throw transactionError; });
    const result: unknown = await startRowedRun({
      taskId: "task", projectId: "project", spaceId: "space", nodeIds: ["node"],
      userId: "user", action: "mini_tool", label: "analysis",
      enqueue: async () => { throw queueError; }, logTag: "test", settleFailure,
    }).catch((error: unknown) => error);
    expect(result).toBeInstanceOf(AggregateError);
    expect((result as AggregateError).errors).toEqual([queueError, transactionError]);
    expect(settleFailure).toHaveBeenCalledExactlyOnceWith("internal");
    expect(releaseHold).not.toHaveBeenCalled();
    expect(markFailed).not.toHaveBeenCalled();
    expect(settle).not.toHaveBeenCalled();
  });

  it("runs the lane failure transaction when opening a node row fails and preserves its existing 503 refusal", async () => {
    const openError = new Error("fixture_open_failure"); open.mockRejectedValueOnce(openError);
    const settleFailure = vi.fn(async (): Promise<"failed"> => "failed");
    const enqueue = vi.fn(async () => ({ id: "job" }));
    await expect(startRowedRun({
      taskId: "task", projectId: "project", spaceId: "space", nodeIds: ["node"],
      userId: "user", action: "mini_tool", label: "analysis",
      enqueue, logTag: "test", settleFailure,
    })).rejects.toMatchObject({ name: "AppError", statusCode: 503, message: t("canvas.task.couldNotStart") });
    expect(settleFailure).toHaveBeenCalledExactlyOnceWith("internal");
    expect(enqueue).not.toHaveBeenCalled();
    expect(reserve).not.toHaveBeenCalled();
    expect(releaseHold).not.toHaveBeenCalled();
    expect(markFailed).not.toHaveBeenCalled();
    expect(settle).not.toHaveBeenCalled();
  });
});
