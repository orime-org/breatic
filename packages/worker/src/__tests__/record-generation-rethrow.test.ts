// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * recordGenerationForNodes re-throw contract (#1618 A / adversarial hole ③).
 *
 * A billed generation MUST land in node_history. When the record INSERT
 * itself fails on a LIVE run (transient DB blip), the helper must RE-THROW
 * (rethrowOnRecordFailure) so BullMQ redelivers and the re-entry guard
 * re-records idempotently — closing the "best-effort warn-swallow leaves a
 * billed-but-unrecorded row with no retry" hole. The terminal crash-net path
 * passes best-effort (no retry left). The emit stays best-effort in both.
 *
 * No real Redis / DB — publishNodeEvent + nodeHistoryService are mocked
 * (same pattern as failed-job-cleanup.test.ts).
 */

import { vi, describe, it, expect, beforeEach } from "vitest";

const mockPublishNodeEvent = vi.hoisted(() => vi.fn());
const mockRecord = vi.hoisted(() => vi.fn());
const mockSettleTaskForNode = vi.hoisted(() => vi.fn());

vi.mock("@breatic/core", () => ({
  publishNodeEvent: mockPublishNodeEvent,
  projectsRepo: { findOwnerStudioId: vi.fn(async () => "studio-1") },
  getStreamRedis: vi.fn(),
  getRedis: vi.fn(),
  env: { ENV: "test", CREDIT_MULTIPLIER: 1 },
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
  getStorageAdapter: vi.fn(),
  storageKey: vi.fn(),
}));
vi.mock("@breatic/domain", async () => ({
  // The real grading, so a failed run is logged and stored as it is.
  ...(await import("@domain/provider/grade-failure.js")),
  // The real emitter, so this file keeps asserting the event that goes out
  // rather than that a function was called. It reaches `publishNodeEvent`
  // through the core mock above.
  ...(await vi.importActual<Record<string, unknown>>(
    "@domain/canvas-node/node-state-events.js",
  )),
  settleTaskForNode: mockSettleTaskForNode,
  materialFacts: async () => new Map(),
  taskService: {
    getByIdInternal: vi.fn(),
    markRunning: vi.fn(),
    markFailed: vi.fn(),
    markCompletedAndBill: vi.fn(),
    recordProviderResult: vi.fn(),
  },
  nodeHistoryService: { recordGenerationSuccess: mockRecord, recordGenerationFailure: vi.fn() },
  buildToolSet: vi.fn(),
  extractPromptText: vi.fn(),
}));
vi.mock("@breatic/shared", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  canvasSpaceDocName: (p: string, s: string) => `project-${p}/canvas-${s}`,
}));
vi.mock("ai", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  tool: (c: Record<string, unknown>) => c,
  generateText: vi.fn(),
  streamText: vi.fn(),
  stepCountIs: vi.fn(),
}));

import { recordGenerationForNodes } from "@worker/handlers/dispatch.js";

const streamRedis = {} as never;
const ctx = {
  projectId: "p1",
  userId: "u1",
  taskId: "t1",
  taskType: "image",
  metadata: {},
};
const outputs = [{ nodeId: "n1", content: "https://x/a.png", coverUrl: undefined }];

describe("recordGenerationForNodes re-throw contract (#1618 A / hole ③)", () => {
  beforeEach(() => {
    mockPublishNodeEvent.mockReset();
    mockSettleTaskForNode.mockReset();
    mockRecord.mockReset();
  });

  it("rethrowOnRecordFailure=true: a node_history record failure PROPAGATES (so BullMQ redelivers → case a re-records)", async () => {
    mockRecord.mockRejectedValueOnce(new Error("db blip"));
    await expect(
      recordGenerationForNodes(streamRedis, "project-p1/canvas-s1", ctx, outputs, {
        rethrowOnRecordFailure: true,
      }),
    ).rejects.toThrow("db blip");
  });

  it("default (best-effort, terminal path): a record failure is swallowed and the emit still runs", async () => {
    mockRecord.mockRejectedValueOnce(new Error("db blip"));
    await expect(
      recordGenerationForNodes(streamRedis, "project-p1/canvas-s1", ctx, outputs),
    ).resolves.toBeUndefined();
    // Settling is best-effort in both modes — a record failure must not
    // leave the node's row running forever.
    expect(mockSettleTaskForNode).toHaveBeenCalledTimes(1);
  });

  it("records + settles once per node when the insert succeeds", async () => {
    mockRecord.mockResolvedValue({});
    await recordGenerationForNodes(streamRedis, "project-p1/canvas-s1", ctx, outputs, {
      rethrowOnRecordFailure: true,
    });
    expect(mockRecord).toHaveBeenCalledTimes(1);
    expect(mockSettleTaskForNode).toHaveBeenCalledTimes(1);
  });

  // The ledger row holds them and the node has no other way to read them, so
  // the settle is where they reach it — a generated node left to measure its
  // own media shows nothing until the bytes have decoded (A1).
  // A run that reads a node's media answers with text, not a file. The node
  // gets that text the same way a generated file's address reaches it: as the
  // content this row settled with.
  it("settles the node with the text a read produced", async () => {
    mockRecord.mockResolvedValue({});

    await recordGenerationForNodes(
      streamRedis,
      "project-p1/canvas-s1",
      ctx,
      [{ nodeId: "n1", content: "A red bicycle against a brick wall." }],
      { rethrowOnRecordFailure: true },
    );

    expect(mockSettleTaskForNode).toHaveBeenCalledWith(
      streamRedis,
      "project-p1/canvas-s1",
      expect.objectContaining({
        outcome: "done",
        result: expect.objectContaining({
          content: "A red bicycle against a brick wall.",
        }),
      }),
    );
  });

  it("settles the node with what the row measured", async () => {
    mockRecord.mockResolvedValue({});

    await recordGenerationForNodes(
      streamRedis,
      "project-p1/canvas-s1",
      ctx,
      [
        {
          nodeId: "n1",
          content: "https://x/a.mp4",
          coverUrl: "https://x/a_cover.png",
          width: 1920,
          height: 1080,
          duration: 12.5,
          mimeType: "video/mp4",
          size: 4_194_304,
        },
      ],
      { rethrowOnRecordFailure: true },
    );

    expect(mockSettleTaskForNode).toHaveBeenCalledWith(
      streamRedis,
      "project-p1/canvas-s1",
      expect.objectContaining({
        result: {
          content: "https://x/a.mp4",
          coverUrl: "https://x/a_cover.png",
          width: 1920,
          height: 1080,
          duration: 12.5,
          // What the canvas gates Understand on. They reach the node only
          // through here, so a lane that drops them leaves a generated node
          // that cannot be gated except by guessing.
          mimeType: "video/mp4",
          size: 4_194_304,
        },
      }),
    );
  });
});
