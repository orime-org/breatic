// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The server's side of a generation's task rows (#186, §4.2): opening and settling them is domain's
 * (`packages/domain/src/task/__tests__/generation-rows.test.ts`); here they are logged, and a rowed run's credits are
 * held before its row (inner#1968, design 3.10).
 */

import type * as coreModule from "@breatic/core";
import { describe, it, expect, vi, beforeEach } from "vitest";

const releaseHold = vi.fn(async (_taskId: string) => undefined);
const reserveForRun = vi.fn(async (_projectId: string, _userId: string, _taskId: string, _credits: number) => undefined);
const loggerError = vi.fn();
const openGenerationRows = vi.fn();

vi.mock("@breatic/domain", async () => {
  // The real lines, so a failure is logged under the event the wrapper names.
  const { failureLines } = await import("../../../../../domain/src/log-line.js");
  /** Domain's refusal of a row that could not be opened, as the wrapper tells it apart. */
  class RowOpenFailed extends Error {
    /**
     * Carry the node and the cause.
     * @param nodeId - The node.
     * @param cause - What opening it threw.
     */
    constructor(readonly nodeId: string, readonly cause: unknown) {
      super("row");
    }
  }
  return { RowOpenFailed, failureLines, openGenerationRows, creditHoldService: { releaseHold } };
});

vi.mock("@server/modules/credit/credit-precheck.service.js", () => ({ reserveForRun }));

vi.mock("@server/modules/project/project.service.js", () => ({ assertAccess: vi.fn() }));

vi.mock("@breatic/core", async () => {
  const actual = await vi.importActual<typeof coreModule>("@breatic/core");
  return {
    AppError: actual.AppError,
    generationAdmissionRepo: { assertOpen: async () => {}, assertOpenNow: async () => {} },
    withActorAdmission: async <T>(userId: string, callback: (tx: unknown, identity: { userId: string; accessVersion: number }) => Promise<T>, accessVersion = 0): Promise<T> => callback({}, { userId, accessVersion }),
    logger: { error: loggerError, warn: vi.fn(), info: vi.fn() },
  };
});

const { openGenerationTasks, holdRowedRun } = await import(
  "@server/modules/task/generation-task.js"
);
const { RowOpenFailed } = await import("@breatic/domain");

const PROJECT = "11111111-1111-4111-8111-111111111111";
const SPACE = "33333333-3333-4333-8333-333333333333";
const NODE_A = "44444444-4444-4444-8444-44444444444a";
const OPEN = { projectId: PROJECT, spaceId: SPACE, nodeIds: [NODE_A], startedByUserId: "user-1", taskId: "job-1", action: "generate" as const, label: "seedream-4" };

beforeEach(() => {
  vi.clearAllMocks();
});

describe("opening a generation's task rows", () => {
  it("answers the rows domain opened and logs each count event that did not go out", async () => {
    const lost = new Error("stream down");
    openGenerationRows.mockResolvedValueOnce({ rows: [{ nodeId: NODE_A, rowId: "row-a" }], publishFailures: [lost] });

    expect(await openGenerationTasks(OPEN)).toEqual([{ nodeId: NODE_A, rowId: "row-a" }]);
    expect(loggerError).toHaveBeenCalledWith(expect.objectContaining({ err: lost, taskId: "job-1" }), "node_task_counts_publish_failed");
  });

  it("logs why a node's row could not be opened and keeps the refusal", async () => {
    const cause = new Error("no database");
    const refusal = new RowOpenFailed(NODE_A, cause);
    openGenerationRows.mockRejectedValueOnce(refusal);

    await expect(openGenerationTasks(OPEN)).rejects.toBe(refusal);
    expect(loggerError).toHaveBeenCalledWith(expect.objectContaining({ err: cause, nodeId: NODE_A, taskId: "job-1" }), "node_task_open_failed");
  });
});

describe("holding a rowed run's credits before its row (inner#1968, design 3.10)", () => {
  const run = (create: () => Promise<string>): Promise<string> =>
    holdRowedRun({ taskId: "t1", projectId: PROJECT, userId: "u1", credits: async () => 2, create });

  it("releases nothing when the admission itself is refused, and keeps the refusal", async () => {
    const refusal = new Error("refused");
    reserveForRun.mockRejectedValueOnce(refusal);
    const create = vi.fn(async () => "row");

    await expect(run(create)).rejects.toBe(refusal);
    expect(create).not.toHaveBeenCalled();
    expect(releaseHold).not.toHaveBeenCalled();
  });

  it("preserves the row failure so the enclosing admission transaction rolls its hold back", async () => {
    const writeFailed = new Error("row write failed");

    await expect(run(async () => { throw writeFailed; })).rejects.toBe(writeFailed);
    expect(releaseHold).not.toHaveBeenCalled();
  });
});
