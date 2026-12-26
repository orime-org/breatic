// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * How a planned remove-background, erase or expand pickup ends on a failure (inner#2048 execution design §12.3, §12.4;
 * execution design §11.4 run end):
 *
 * - the pickup reads the payer's key (`keysById`) only when a model step sends or recovers its ticket; a key row replaced or
 *   deleted since admission throws a bare `AccountKeyFailure` out of the tool runner, and the execution task's catch stores
 *   it as the key's own sentence (`keyFailureStored`, its owner from `keyOwnerOf(task.keyId)`) before it falls to `internal`;
 *   a key failure that lasts settles at once, one that passes goes back to the queue on the same key;
 * - before the failed final state is written, every model step still unresolved is abandoned (`timeout` when the run's
 *   deadline ended it); a pickup that only waits abandons nothing.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DelayedError, type Job } from "bullmq";
import type * as coreModule from "@breatic/core";
import type * as domainModule from "@breatic/domain";
import type { MiniToolExecutionCompletion, MiniToolExecutionJob } from "@breatic/domain";
import { markTold } from "@breatic/domain";
import { AccountKeyFailure } from "@breatic/provider";
import { DeadlinePassed, readTaskFailure } from "@breatic/shared";
import { StillRunning } from "@worker/handlers/still-running.js";
import { runMiniToolExecutionTask } from "../run-execution-task.js";

const h = vi.hoisted(() => ({ start: vi.fn(), mark: vi.fn(), deadline: vi.fn(), finish: vi.fn(), run: vi.fn(), register: vi.fn(), terminal: vi.fn(),
  owner: vi.fn(), abandon: vi.fn(), lock: vi.fn(), logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() } }));
vi.mock("@breatic/core", async (original) => {
  const actual = await original<typeof coreModule>();
  return { ...actual, logger: h.logger as unknown as typeof actual.logger, getStreamRedis: () => ({}) };
});
vi.mock("@breatic/domain", async (original) => {
  const actual = await original<typeof domainModule>();
  return { ...actual, keyOwnerOf: h.owner,
    runningSlotService: { ...actual.runningSlotService, startWithinLimit: async () => ({ outcome: "started", started: new Date(), publishFailures: [] }) },
    miniToolExecutionService: { ...actual.miniToolExecutionService, startMiniToolExecution: h.start, markMiniToolExecutionCommitPoint: h.mark } };
});
vi.mock("@worker/handlers/task-deadline.js", () => ({ taskDeadline: h.deadline }));
vi.mock("@worker/handlers/mini-tool/run-video-tool.js", async (original) => ({ ...await original<Record<string, unknown>>(), runMiniToolVideoTool: h.run, registerReportedOutputs: h.register }));
vi.mock("@worker/handlers/mini-tool/execution-completion.js", () => ({ finishMiniToolExecutionAndNotify: h.finish }));
vi.mock("@worker/handlers/mini-tool/run-end.js", () => ({ abandonUnresolvedModelSteps: h.abandon }));
vi.mock("@worker/handlers/dispatch.js", () => ({ isTerminalAttempt: h.terminal, verifyJobLockOwnership: h.lock }));

const TASK = "50000000-0000-4000-8000-000000000021";
const KEY_ROW = "70000000-0000-4000-8000-000000000021";
const OWNER = "80000000-0000-4000-8000-000000000021";
const NODES = ["40000000-0000-4000-8000-000000000021", "40000000-0000-4000-8000-000000000022"];

/**
 * A queue delivery of the accepted run.
 * @returns The job.
 */
function job(): Job<MiniToolExecutionJob> {
  return { id: "queue-job", data: { taskId: TASK, source: "mini_tool", executionKind: "planned" }, attemptsMade: 0, stalledCounter: 0, moveToDelayed: vi.fn() } as unknown as Job<MiniToolExecutionJob>;
}

/**
 * The completion the pickup committed.
 * @returns It.
 */
function committed(): MiniToolExecutionCompletion {
  expect(h.finish).toHaveBeenCalledTimes(1);
  return h.finish.mock.calls[0]![1] as MiniToolExecutionCompletion;
}

beforeEach(() => {
  vi.resetAllMocks();
  const outputs = NODES.map((nodeId, outputIndex) => ({ outputIndex, nodeId, recipe: { kind: "erase" }, result: null }));
  h.start.mockResolvedValue({ task: { userId: "u", createdAt: new Date(), startedAt: new Date(), keyId: KEY_ROW },
    execution: { projectId: "p", spaceId: "s", planFingerprint: "f".repeat(64), outputs: outputs.map(({ result: _r, ...output }) => output) },
    record: { status: "running", resultVersion: 0, outputs } });
  h.deadline.mockResolvedValue(Date.now() + 3_600_000);
  h.terminal.mockReturnValue(false);
  h.owner.mockResolvedValue(OWNER);
  h.abandon.mockResolvedValue(undefined);
  h.lock.mockResolvedValue(true);
  h.finish.mockResolvedValue({ record: { status: "failed" } });
});
afterEach(() => vi.restoreAllMocks());

describe("a key row gone at pickup (execution design §12.3 row 1, §12.4 worker pickup)", () => {
  it("EF01 fails every output with the key's sentence naming the upstream and whose key it was, on the first attempt", async () => {
    h.run.mockRejectedValue(new AccountKeyFailure("", "account_key_missing", { upstream: "wavespeed" }));
    await runMiniToolExecutionTask(job(), "token");
    const completion = committed();
    expect(h.owner).toHaveBeenCalledExactlyOnceWith(KEY_ROW);
    expect(completion.error?.code).toBe("mini_tool_failed");
    expect(readTaskFailure((completion.error?.message ?? null) as string | null)).toMatchObject({ reason: "account_key_missing", upstream: "wavespeed", keyOwner: OWNER });
    expect(completion.outputs.map((output) => output.result)).toEqual([
      { status: "failed", error: completion.error }, { status: "failed", error: completion.error },
    ]);
  });

  it("EF02 a key the upstream turned down for good is stored as account_key_failed with why", async () => {
    h.run.mockRejectedValue(new AccountKeyFailure("bria-video-eraser-mask", "account_key_failed", { upstream: "wavespeed", reason: "invalid" }));
    await runMiniToolExecutionTask(job(), "token");
    expect(readTaskFailure((committed().error?.message ?? null) as string | null)).toMatchObject({ reason: "account_key_failed", upstream: "wavespeed", keyReason: "invalid", keyOwner: OWNER });
  });

  it("EF03 a passing key failure is stored at once on a first attempt (inner#2177)", async () => {
    h.run.mockRejectedValue(new AccountKeyFailure("bria-video-eraser-mask", "account_key_failed", { upstream: "wavespeed", reason: "rate_limited", lasting: false }));
    await runMiniToolExecutionTask(job(), "token");
    expect(readTaskFailure((committed().error?.message ?? null) as string | null)).toMatchObject({ reason: "account_key_failed", upstream: "wavespeed", keyReason: "rate_limited", keyOwner: OWNER });
  });

  it("EF09 logs a failure the upstream caused as a warning and one of ours as an error, going back to the queue or not (inner#2417)", async () => {
    for (const [last, event] of [[true, "mini_tool_execution_computation_failed"], [false, "mini_tool_execution_pickup_failed"]] as const) {
      for (const [level, cause, thrown] of [["warn", "upstream_unavailable", markTold(new Error("the provider-sync job failed"), "upstream_unavailable")], ["error", undefined, new TypeError("x is undefined")]] as const) {
        h.logger.warn.mockClear(); h.logger.error.mockClear(); h.terminal.mockReturnValue(last); h.run.mockRejectedValue(thrown);
        await runMiniToolExecutionTask(job(), "token").catch(() => undefined);
        expect(h.logger[level]).toHaveBeenCalledWith(expect.objectContaining({ err: thrown, cause }), event);
        expect(h.logger[level === "warn" ? "error" : "warn"]).not.toHaveBeenCalled();
      }
    }
  });

  it("EF10 logs a run that ran out of time as a warning", async () => {
    h.run.mockRejectedValue(new StillRunning(0)); h.deadline.mockResolvedValue(0);
    await runMiniToolExecutionTask(job(), "token");
    expect(h.logger.warn).toHaveBeenCalledWith(expect.objectContaining({ cause: "deadline" }), "mini_tool_execution_computation_failed");
    expect(h.logger.error).not.toHaveBeenCalled();
  });

  it("EF04 any other throw on the last attempt still fails as internal", async () => {
    h.terminal.mockReturnValue(true); h.run.mockRejectedValue(new Error("grant store unavailable"));
    await runMiniToolExecutionTask(job(), "token");
    expect(committed().error).toEqual({ code: "internal" });
    expect(h.owner).not.toHaveBeenCalled();
  });
});

describe("the run's end abandons its unresolved model steps first (execution design §11.4, §12.4 运行终态入口)", () => {
  it("EF05 a run failed by an output abandons them before committing failed", async () => {
    const error = { code: "mini_tool_failed", message: "erase_rejected", step: "generate" };
    h.run.mockResolvedValue({ results: new Map([[0, { status: "failed", error }]]), waiting: false });
    await runMiniToolExecutionTask(job(), "token");
    expect(h.abandon).toHaveBeenCalledExactlyOnceWith(TASK, "failed");
    expect(h.abandon.mock.invocationCallOrder[0]).toBeLessThan(h.finish.mock.invocationCallOrder[0]!);
    expect(committed().error).toEqual(error);
  });

  it("EF06 a run that ran out of time abandons them as its deadline", async () => {
    h.terminal.mockReturnValue(true); h.run.mockRejectedValue(new DeadlinePassed());
    await runMiniToolExecutionTask(job(), "token");
    expect(h.abandon).toHaveBeenCalledExactlyOnceWith(TASK, "deadline");
    expect(committed().error).toMatchObject({ code: "expired" });
  });

  it("EF08 a failing pickup that lost its job lock abandons nothing and is discarded", async () => {
    const error = { code: "mini_tool_failed", message: "erase_rejected", step: "generate" };
    h.run.mockResolvedValue({ results: new Map([[0, { status: "failed", error }]]), waiting: false });
    h.lock.mockResolvedValue(false);
    expect(await runMiniToolExecutionTask(job(), "token")).toEqual({ discarded: true });
    expect(h.abandon).not.toHaveBeenCalled(); expect(h.finish).not.toHaveBeenCalled();
  });

  it("EF07 a pickup that only waits abandons nothing", async () => {
    h.run.mockRejectedValue(new StillRunning(Date.now() + 1000));
    await expect(runMiniToolExecutionTask(job(), "token")).rejects.toBeInstanceOf(DelayedError);
    expect(h.abandon).not.toHaveBeenCalled(); expect(h.finish).not.toHaveBeenCalled();
  });
});
