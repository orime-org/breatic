// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { beforeEach, describe, expect, it, vi } from "vitest";
import type * as coreModule from "@breatic/core";
import type * as domainModule from "@breatic/domain";
import type { MiniToolDeliveryContext } from "@breatic/domain";

const h = vi.hoisted(() => ({ record: vi.fn(), task: vi.fn(), credits: vi.fn() }));
vi.mock("@breatic/domain", async (original) => {
  const actual = await original<typeof domainModule>();
  return { ...actual, taskService: { ...actual.taskService, getByIdInternal: h.task }, nodeHistoryService: { ...actual.nodeHistoryService, updateGenerationCredits: h.credits } };
});
vi.mock("@breatic/core", async (original) => ({ ...await original<typeof coreModule>(),
  getStreamRedis: () => ({}), logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn() } }));
vi.mock("@worker/handlers/dispatch.js", () => ({ recordGenerationForNodes: h.record }));

import { deliverMiniToolOutput } from "../delivery-worker.js";

/**
 * A finished planned run that wrote one clip to each of `nodes` nodes.
 * @param billed - What the run was charged.
 * @param nodes - How many outputs it registered.
 * @returns The delivery context the worker reads.
 */
function contextOf(billed: number | null, nodes: number): MiniToolDeliveryContext {
  const outputs = Array.from({ length: nodes }, (_, outputIndex) => ({
    outputIndex, nodeId: `node-${outputIndex}`,
    result: { status: "registered", kind: "video", canonicalURL: `https://cdn.test/${outputIndex}.mp4`, assetId: `a${outputIndex}`, width: 1, height: 1, duration: 1, mimeType: "video/mp4", size: 1 },
  }));
  return {
    task: { id: "t1", userId: "u1", taskType: "mini_tool", billedCredits: billed, durationMs: 1 },
    execution: { projectId: "p1", spaceId: "s1", model: "m", tool: "split", draft: {}, analysisRefs: [], outputs: [], planFingerprint: "f" },
    record: { outputs },
    delivery: null,
  } as unknown as MiniToolDeliveryContext;
}

beforeEach(() => {
  h.record.mockReset(); h.task.mockReset(); h.credits.mockReset();
  h.credits.mockResolvedValue(undefined);
  h.record.mockImplementation(async (_r: unknown, _d: unknown, _o: unknown, _n: unknown, opts: { onNodeSettled: (v: { landed: boolean }) => void }) => {
    opts.onNodeSettled({ landed: true });
  });
});

describe("a planned run's history rows", () => {
  // inner#2082: each output lands as its own history row, so the rows of one run add up to what it was charged.
  it("split what the run was charged across its outputs", async () => {
    const context = contextOf(1, 3);
    for (const index of [0, 1, 2]) await deliverMiniToolOutput(context, index, {} as never);
    const credits = h.record.mock.calls.map(([, , run]) => (run as { metadata: { credits?: number } }).metadata.credits);
    expect(credits).toEqual([0.34, 0.33, 0.33]);
  });

  it("give a run with one output all it was charged", async () => {
    await deliverMiniToolOutput(contextOf(2.5, 1), 0, {} as never);
    expect((h.record.mock.calls[0]?.[2] as { metadata: { credits?: number } }).metadata.credits).toBe(2.5);
  });

  // inner#2082: the run can be charged between the read this delivery started from and the row it inserts; the
  // settlement's write-back then missed the row, so the delivery reads the charge again once its row exists.
  it("write a row's share when the run was charged after the delivery read it", async () => {
    h.task.mockResolvedValue({ id: "t1", billedCredits: 1 });
    await deliverMiniToolOutput(contextOf(null, 3), 0, {} as never);
    expect((h.record.mock.calls[0]?.[2] as { metadata: { credits?: number } }).metadata.credits).toBeUndefined();
    expect(h.credits).toHaveBeenCalledExactlyOnceWith("t1", 0.34, undefined, "node-0");
  });

  it("leave a row for the settlement to write while the run is not charged yet", async () => {
    h.task.mockResolvedValue({ id: "t1", billedCredits: null });
    await deliverMiniToolOutput(contextOf(null, 3), 1, {} as never);
    expect(h.credits).not.toHaveBeenCalled();
  });
});
