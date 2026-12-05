// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import type { Job } from "bullmq";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type * as coreModule from "@breatic/core";
import type * as domainModule from "@breatic/domain";

const wire = vi.hoisted(() => ({
  processor: undefined as ((job: Job<unknown>) => Promise<unknown>) | undefined,
  run: vi.fn(), read: vi.fn(), task: vi.fn(), credits: vi.fn(), error: vi.fn(),
}));
vi.mock("@breatic/core", async (original) => ({
  ...await original<typeof coreModule>(),
  getMiniToolsConfig: () => ({ settlement: { lease_ms: 60000, retry_ms: 30000, lookup_timeout_ms: 15000, discovery_interval_ms: 30000, discovery_page_size: 100 } }),
  createQueue: () => ({ add: vi.fn(), upsertJobScheduler: vi.fn() }),
  createWorker: (_name: string, processor: (job: Job<unknown>) => Promise<unknown>) => { wire.processor = processor; return { on: vi.fn(), close: vi.fn() }; },
  logger: { error: wire.error, warn: vi.fn(), info: vi.fn() },
}));
vi.mock("@breatic/domain", async (original) => {
  const actual = await original<typeof domainModule>();
  return {
    ...actual, runMiniToolSettlement: wire.run,
    miniToolDeliveryService: { ...actual.miniToolDeliveryService, readMiniToolDelivery: wire.read },
    taskService: { ...actual.taskService, getByIdInternal: wire.task },
    nodeHistoryService: { ...actual.nodeHistoryService, updateGenerationCredits: wire.credits },
  };
});
vi.mock("../lookup-consumption.js", () => ({ lookupMiniToolConsumption: vi.fn() }));

import { MINI_TOOL_SETTLEMENT_JOB } from "@breatic/core";
import { startMiniToolSettlementWorker } from "../settlement-worker.js";

const taskId = "10000000-0000-4000-8000-000000000001";
const wake = { name: MINI_TOOL_SETTLEMENT_JOB, data: { taskId, settlementVersion: 1 } } as Job<unknown>;

/**
 * A planned run's record with one registered output per node and one failed output.
 * @param nodes - How many outputs registered.
 * @returns The delivery context the worker reads.
 */
function contextOf(nodes: number): unknown {
  const outputs = Array.from({ length: nodes }, (_, outputIndex) => ({ outputIndex, nodeId: `node-${outputIndex}`, result: { status: "registered" } }));
  return { record: { outputs: [...outputs, { outputIndex: nodes, nodeId: "node-failed", result: { status: "failed", error: { code: "x" } } }] } };
}

beforeEach(async () => {
  vi.clearAllMocks();
  wire.read.mockResolvedValue(contextOf(3));
  wire.task.mockResolvedValue({ id: taskId, taskType: "mini_tool", billedCredits: 1 });
  wire.credits.mockResolvedValue(undefined);
  await startMiniToolSettlementWorker();
});

describe("a planned run's history rows once it is charged", () => {
  // inner#2082: the outputs are delivered before the run is charged, so the charge reaches their rows when it settles.
  it("get each registered output its share of the charge", async () => {
    wire.run.mockResolvedValue({ charge: { state: "settled", credits: 1, first: true }, nextWake: null });
    await wire.processor!(wake);
    expect(wire.credits.mock.calls).toEqual([[taskId, 0.34, undefined, "node-0"], [taskId, 0.33, undefined, "node-1"], [taskId, 0.33, undefined, "node-2"]]);
  });

  // inner#2082: a deploy's drain can put the job back after the charge committed and before the rows were written;
  // the rerun finds the run already charged, claims nothing, and still owes the rows their shares.
  it("get their shares from a rerun that finds the run already charged", async () => {
    wire.run.mockResolvedValue({ charge: null, nextWake: null });
    await wire.processor!(wake);
    expect(wire.credits.mock.calls).toEqual([[taskId, 0.34, undefined, "node-0"], [taskId, 0.33, undefined, "node-1"], [taskId, 0.33, undefined, "node-2"]]);
  });

  it("are left alone while the run is not charged yet", async () => {
    wire.task.mockResolvedValue({ id: taskId, taskType: "mini_tool", billedCredits: null });
    wire.run.mockResolvedValue({ charge: null, nextWake: null });
    await wire.processor!(wake);
    expect(wire.read).not.toHaveBeenCalled();
    expect(wire.credits).not.toHaveBeenCalled();
  });

  it("are not looked for while the charge still waits on its costs", async () => {
    wire.run.mockResolvedValue({ charge: { state: "pending" }, nextWake: null });
    await wire.processor!(wake);
    expect(wire.task).not.toHaveBeenCalled();
  });

  it("are not looked for on an analysis, which writes none", async () => {
    wire.task.mockResolvedValue({ id: taskId, taskType: "mini_tool_analysis", billedCredits: 1 });
    wire.run.mockResolvedValue({ charge: { state: "settled", credits: 1, first: true }, nextWake: null });
    await wire.processor!(wake);
    expect(wire.read).not.toHaveBeenCalled();
    expect(wire.credits).not.toHaveBeenCalled();
  });

  it("log a failed write without failing the settled job", async () => {
    wire.run.mockResolvedValue({ charge: { state: "settled", credits: 1, first: true }, nextWake: null });
    wire.credits.mockRejectedValueOnce(new Error("db down"));
    await expect(wire.processor!(wake)).resolves.toBeUndefined();
    expect(wire.error).toHaveBeenCalledWith(expect.objectContaining({ ctx: expect.objectContaining({ taskId }) }), "mini_tool_history_credits_failed");
  });
});
