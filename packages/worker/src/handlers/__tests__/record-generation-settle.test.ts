// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Landing a finished generation on its node (#186, design §3.6).
 *
 * The settle that ends a generation carries the result with it: the content
 * url and the cover reach the node through that one call and no other. So a
 * failure there is the difference between the user seeing their image and the
 * node staying empty after they were charged for it, which is why the handler
 * fails its job rather than swallowing a failed publish.
 *
 * On a live run the throw is what makes BullMQ redeliver, and the redelivery
 * lands: `settle` reports `landed` for a row that already holds this outcome,
 * so the second pass republishes the result. On the terminal crash-net pass
 * there is no delivery left to make, so the failure is recorded and the net
 * carries on.
 *
 * No real Redis / DB — everything is mocked.
 */

import { vi, describe, it, expect, beforeEach } from "vitest";

const mockRecordSuccess = vi.hoisted(() => vi.fn());
const mockSettleTaskForNode = vi.hoisted(() => vi.fn());
const mockError = vi.hoisted(() => vi.fn());
const mockUpdateCredits = vi.hoisted(() => vi.fn());
const mockMaterialFacts = vi.hoisted(() => vi.fn());
const mockOwnerStudio = vi.hoisted(() => vi.fn());

vi.mock("@breatic/core", () => ({
  getStreamRedis: vi.fn(() => ({})),
  getWorkerConfig: vi.fn(() => ({})),
  getAgentConfig: vi.fn(() => ({})),
  projectActivitiesRepo: { insert: vi.fn() },
  projectsRepo: { findOwnerStudioId: mockOwnerStudio },
  publishActivityNew: vi.fn(),
  getStorageAdapter: vi.fn(),
  storageKey: vi.fn(),
  env: {},
  NotFoundError: class extends Error {},
  logger: { info: vi.fn(), warn: vi.fn(), error: mockError, debug: vi.fn() },
}));
vi.mock("@breatic/domain", async () => ({
  // The real grading, so a failed run is logged and stored as it is.
  ...(await import("@domain/provider/grade-failure.js")),
  buildAgentConfig: vi.fn(),
  taskService: {},
  assetService: {},
  creditLotService: {},
  nodeHistoryService: { recordGenerationSuccess: mockRecordSuccess, updateGenerationCredits: mockUpdateCredits },
  settleTaskForNode: mockSettleTaskForNode,
  materialFacts: mockMaterialFacts,
  toChargeCredits: (credits: number) => credits,
  extractPromptText: vi.fn(),
}));
vi.mock("@breatic/shared", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  canvasSpaceDocName: (p: string, s: string) => `project-${p}/canvas-${s}`,
}));

import { recordGenerationForNodes, writeBilledHistoryCredits } from "@worker/handlers/dispatch.js";

const CTX = {
  projectId: "proj-1",
  userId: "user-1",
  taskId: "task-1",
  taskType: "image",
  metadata: { model: "m", cost: 10 },
};

const OUTPUTS = [{ nodeId: "node-1", content: "https://cdn/image/result.png" }];

beforeEach(() => {
  vi.clearAllMocks();
  mockRecordSuccess.mockResolvedValue({ id: "history-1" });
  mockMaterialFacts.mockResolvedValue(new Map());
  mockOwnerStudio.mockResolvedValue("studio-1");
});

describe("recordGenerationForNodes, the settle that carries the result", () => {
  it("hands the row its history and the content the node will show", async () => {
    mockSettleTaskForNode.mockResolvedValue(undefined);

    await recordGenerationForNodes(
      {} as never,
      "project-proj-1/canvas-space-1",
      CTX,
      OUTPUTS,
      {},
    );

    // `nodeHistoryId` is what the list left-joins to read a row's content, so
    // without it every done row comes back empty and loses its Replace.
    expect(mockSettleTaskForNode).toHaveBeenCalledWith(
      {},
      "project-proj-1/canvas-space-1",
      expect.objectContaining({
        taskId: "task-1",
        nodeId: "node-1",
        outcome: "done",
        nodeHistoryId: "history-1",
        result: expect.objectContaining({ content: OUTPUTS[0]!.content }),
      }),
    );
  });

  it("keeps on the history row the same media the node is handed (#2184)", async () => {
    mockSettleTaskForNode.mockResolvedValue(undefined);
    const output = {
      nodeId: "node-1",
      content: "https://cdn/video/result.mp4",
      coverUrl: "https://cdn/video/result.jpg",
      width: 1920,
      height: 1080,
      duration: 5.04,
      mimeType: "video/mp4",
      size: 734_003,
    };

    await recordGenerationForNodes(
      {} as never,
      "project-proj-1/canvas-space-1",
      CTX,
      [output],
      {},
    );

    const handed = mockSettleTaskForNode.mock.calls[0]?.[2].result;
    expect(handed).toEqual({
      content: output.content,
      coverUrl: output.coverUrl,
      width: 1920,
      height: 1080,
      duration: 5.04,
      mimeType: "video/mp4",
      size: 734_003,
    });
    expect(mockRecordSuccess.mock.calls[0]?.[0].media).toEqual(handed);
  });

  it("settles an output that produced no content as failed, saying so (#196)", async () => {
    // Stage 3 has already charged for this run by the time this is reached
    // (`dispatch.ts` bills before it settles), so leaving the row alone costs
    // the user credits for a node that stays empty. The row does not sit in
    // `running` either — the next read of that node's list harvests it to
    // `expired`, which names the wrong cause: nothing timed out, the provider
    // came back without an artifact. Only `failed` says what happened.
    mockSettleTaskForNode.mockResolvedValue(undefined);

    await recordGenerationForNodes(
      {} as never,
      "project-proj-1/canvas-space-1",
      CTX,
      [{ nodeId: "node-1", content: undefined }],
      {},
    );

    expect(mockSettleTaskForNode).toHaveBeenCalledWith(
      {},
      "project-proj-1/canvas-space-1",
      expect.objectContaining({
        taskId: "task-1",
        nodeId: "node-1",
        outcome: "failed",
        // A cause we author travels as a code, so the sentence is written in
        // the user's language rather than frozen in the worker's (#186 §7.1).
        errorMessage: "no_result",
      }),
    );
    // A result is what carries content to the node; there is none to carry.
    expect(mockSettleTaskForNode.mock.calls[0]?.[2]).not.toHaveProperty("result");
    // No artifact means no history row to point at either.
    expect(mockRecordSuccess).not.toHaveBeenCalled();
  });

  it("settles a node the run left without an output with the reason the run gave (inner#2082)", async () => {
    mockSettleTaskForNode.mockResolvedValue(undefined);

    await recordGenerationForNodes({} as never, "project-proj-1/canvas-space-1", CTX, [{ nodeId: "node-1", content: undefined, failure: "track_missing" }], {});

    expect(mockSettleTaskForNode).toHaveBeenCalledWith({}, "project-proj-1/canvas-space-1", expect.objectContaining({ nodeId: "node-1", outcome: "failed", errorMessage: "track_missing" }));
  });

  it("fails the job on a live run so the delivery is made again", async () => {
    mockSettleTaskForNode.mockRejectedValue(new Error("stream is gone"));

    await expect(
      recordGenerationForNodes({} as never, "project-proj-1/canvas-space-1", CTX, OUTPUTS, {
        rethrowOnRecordFailure: true,
      }),
    ).rejects.toThrow("stream is gone");
  });

  it("records the failure and carries on past the crash-net pass", async () => {
    mockSettleTaskForNode.mockRejectedValue(new Error("stream is gone"));

    await recordGenerationForNodes(
      {} as never,
      "project-proj-1/canvas-space-1",
      CTX,
      OUTPUTS,
      {},
    );

    expect(mockError).toHaveBeenCalledWith(
      expect.objectContaining({ taskId: "task-1", nodeId: "node-1" }),
      expect.stringContaining("node_task settle"),
    );
  });
});

describe("results the edge could not read when they were stored (inner#2379)", () => {
  const FILM = "https://cdn/video/film.mp4";
  const SECOND = "https://cdn/video/second.mp4";
  const READ = { coverUrl: "https://cdn/video/film.jpg", width: 1920, height: 1080, duration: 5.04, mimeType: "video/mp4", size: 9 };
  /** A run of two results, stored before either could be read. */
  const RUN = [{
    nodeId: "node-1", content: FILM, mimeType: "video/mp4", size: 9,
    cells: [FILM, SECOND].map((url, index) => ({ index, status: "done" as const, output: { url, asset_id: `a-${index}`, width: null, height: null, duration_seconds: null, mime_type: "video/mp4", size_bytes: 9 }, credits: 1 })),
  }];

  beforeEach(() => mockSettleTaskForNode.mockResolvedValue(undefined));

  it("hands the node and its history what the ledger has learnt since, for every result of the run", async () => {
    mockMaterialFacts.mockResolvedValue(new Map([FILM, SECOND].map((url) => [url, { kind: "video", media: READ }])));

    await recordGenerationForNodes({} as never, "doc", { ...CTX, taskType: "video" }, RUN, {});

    expect(mockMaterialFacts.mock.calls).toEqual([["studio-1", [FILM, FILM, SECOND]]]);
    const results = [{ status: "done", result: { content: FILM, ...READ } }, { status: "done", result: { content: SECOND, ...READ } }];
    expect(mockSettleTaskForNode.mock.calls[0]?.[2]).toMatchObject({ result: { content: FILM, ...READ }, results });
    expect(mockRecordSuccess.mock.calls.map(([row]) => row)).toMatchObject([FILM, SECOND].map((content) => ({ content, media: { content, ...READ }, thumbnailUrl: READ.coverUrl, metadata: { results } })));
  });

  it("hands on what was stored when the Project was deleted or the ledger has no row", async () => {
    mockOwnerStudio.mockResolvedValueOnce(undefined);
    mockMaterialFacts.mockResolvedValue(new Map([[FILM, "missing"]]));

    for (const _ of ["deleted", "no row"]) await recordGenerationForNodes({} as never, "doc", CTX, RUN, { rethrowOnRecordFailure: true });

    expect(mockMaterialFacts).toHaveBeenCalledTimes(1);
    expect(mockSettleTaskForNode.mock.calls.map((call) => call[2])).toMatchObject([1, 2].map(() => ({ outcome: "done", result: { content: FILM, width: null } })));
  });

  it("fails a live run whose ledger cannot be read, and lands what was stored on the crash-net pass", async () => {
    mockMaterialFacts.mockRejectedValue(new Error("ledger is gone"));

    await expect(recordGenerationForNodes({} as never, "doc", CTX, RUN, { rethrowOnRecordFailure: true })).rejects.toThrow("ledger is gone");
    expect(mockRecordSuccess).not.toHaveBeenCalled();
    await recordGenerationForNodes({} as never, "doc", CTX, RUN, {});

    expect(mockError).toHaveBeenCalledWith(expect.objectContaining({ taskId: "task-1" }), expect.stringContaining("ledger"));
    expect(mockSettleTaskForNode.mock.calls[0]?.[2]).toMatchObject({ outcome: "done", result: { content: FILM, width: null } });
  });
});

describe("the history rows of a mini-tool run that writes several nodes", () => {
  const SPLIT = { ...CTX, taskType: "audio", metadata: { model: "seed-audio-1.5-stem-separation", credits: 1.59 } };
  const creditsRecorded = (): unknown[] => mockRecordSuccess.mock.calls.map(([row]) => (row as { metadata: { credits?: number } }).metadata.credits);

  beforeEach(() => mockSettleTaskForNode.mockResolvedValue(undefined));

  it("split what the run was charged across the nodes, adding up to it", async () => {
    const nodes = ["speech", "effects", "music"].map((name) => ({ nodeId: name, content: `https://cdn/${name}.mp3` }));

    await recordGenerationForNodes({} as never, "doc", SPLIT, nodes, {});

    expect(creditsRecorded()).toEqual([0.53, 0.53, 0.53]);
  });

  it("split it across the nodes that got a result, none to the node whose track never came", async () => {
    const nodes = [
      { nodeId: "speech", content: "https://cdn/speech.mp3" },
      { nodeId: "effects", content: undefined, failure: "track_missing" },
      { nodeId: "music", content: "https://cdn/music.mp3" },
    ];

    await recordGenerationForNodes({} as never, "doc", SPLIT, nodes, {});

    expect(creditsRecorded()).toEqual([0.8, 0.79]);
  });

  it("leaves a run of one node with the whole charge", async () => {
    await recordGenerationForNodes({} as never, "doc", SPLIT, [{ nodeId: "speech", content: "https://cdn/speech.mp3" }], {});

    expect(creditsRecorded()).toEqual([1.59]);
  });

  it("write the billed total after a cost wait the same way, node by node", async () => {
    const result = { outputs: [{ url: "https://cdn/speech.mp3" }, { url: "https://cdn/music.mp3" }], missing: [{ index: 1, reason: "track_missing" }] };

    await writeBilledHistoryCredits("task-1", result, [], 1.59, ["speech", "effects", "music"]);

    expect(mockUpdateCredits.mock.calls).toEqual([["task-1", 0.8, undefined, "speech"], ["task-1", 0.79, undefined, "music"]]);
  });

  it("write a run of one node's billed total on its rows, as before", async () => {
    await writeBilledHistoryCredits("task-1", { outputs: [{ url: "https://cdn/speech.mp3" }] }, [], 1.59, ["speech"]);

    expect(mockUpdateCredits.mock.calls).toEqual([["task-1", 1.59]]);
  });
});

// inner#2467: a mini-tool run whose one node takes every result has one version and one charge.
describe("the history row of a mini-tool run whose one node takes every result", () => {
  const CHARGED = { ...CTX, metadata: { model: "seedream-v5.5-layer-decomposition", credits: 33.06 } };
  const cells = Array.from({ length: 23 }, (_, index) => ({ index, status: "done" as const, output: { url: `https://cdn/layer-${String(index)}.png` } }));
  const node = { nodeId: "node-1", content: "https://cdn/layer-0.png", cells };

  beforeEach(() => mockSettleTaskForNode.mockResolvedValue(undefined));

  it("is one, holding the first result, the whole set and all the run was charged", async () => {
    await recordGenerationForNodes({} as never, "doc", CHARGED, [node], {});

    expect(mockRecordSuccess).toHaveBeenCalledTimes(1);
    const [row] = mockRecordSuccess.mock.calls[0]! as [{ content: string; resultIndex: number; metadata: { credits: number; resultIndex: number; results: { status: string; result: { content: string } }[] } }];
    expect(row.content).toBe("https://cdn/layer-0.png");
    expect(row.resultIndex).toBe(0);
    expect(row.metadata.credits).toBe(33.06);
    expect(row.metadata.resultIndex).toBe(0);
    expect(row.metadata.results.map((cell) => cell.result.content)).toEqual(cells.map((cell) => cell.output.url));
  });

  it("hands the node the whole set, showing the first", async () => {
    await recordGenerationForNodes({} as never, "doc", CHARGED, [node], {});

    const settled = mockSettleTaskForNode.mock.calls[0]?.[2] as { outcome: string; result: { content: string }; results: unknown[] };
    expect(settled.outcome).toBe("done");
    expect(settled.result.content).toBe("https://cdn/layer-0.png");
    expect(settled.results).toHaveLength(23);
  });

  it("takes the billed total once the cost is known", async () => {
    await writeBilledHistoryCredits("task-1", { outputs: cells.map((cell) => cell.output), cells }, [], 34.2, ["node-1"]);

    expect(mockUpdateCredits.mock.calls).toEqual([["task-1", 34.2]]);
  });
});
