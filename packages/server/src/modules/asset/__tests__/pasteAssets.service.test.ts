// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { beforeEach, describe, expect, it, vi } from "vitest";

const repo = vi.hoisted(() => ({
  findByStorageKeys: vi.fn(),
  findLiveByStorageKey: vi.fn(),
  findByStudioAndHashes: vi.fn(),
  findCoversOf: vi.fn(),
  registerManyWithDedup: vi.fn(),
}));

vi.mock("@breatic/core", () => ({
  accountActivityRepo: { recordActivity: vi.fn() },
  getStorageAdapter: async () => ({
    keyFromUrl: (url: string) => (url.startsWith("https://cdn.test/") ? url.slice("https://cdn.test/".length) : null),
    publicUrl: (key: string) => `https://cdn.test/${key}`,
  }),
  logger: { error: vi.fn() },
  projectAssetReferenceService: { recordProjectAssetReferences: vi.fn(async () => []) },
}));
vi.mock("@breatic/domain", () => ({
  assetRepo: repo,
  assetService: { resolveOwnerStudioId: async () => "studio-target" },
  ingestReportService: { settleDedupedCover: vi.fn() },
  materialFacts: async () => new Map(),
  nodeHistoryService: { recordCopies: vi.fn() },
}));
vi.mock("@server/modules/asset/storageQuota.service.js", () => ({ assertStudioStorageAllowance: vi.fn() }));

import { nodeHistoryService } from "@breatic/domain";
import { logger } from "@breatic/core";

import { pasteAssets } from "@server/modules/asset/pasteAssets.service.js";
import { assertStudioStorageAllowance } from "@server/modules/asset/storageQuota.service.js";

/**
 * An asset row as the repository returns it.
 * @param key - Its storage key.
 * @param kind - What it holds.
 * @returns The row.
 */
function row(key: string, kind: "image" | "video"): Record<string, unknown> {
  return {
    id: `id-${key}`,
    studioId: "studio-source",
    contentHash: `hash-${key}`,
    storageKey: key,
    fileUrl: `https://cdn.test/${key}`,
    sizeBytes: 10,
    mimeType: kind === "video" ? "video/mp4" : "image/png",
    kind,
    width: null,
    height: null,
    durationSeconds: null,
    mediaRead: { dueAt: null, attempts: 0 },
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  repo.findLiveByStorageKey.mockResolvedValue(null);
  repo.findByStudioAndHashes.mockResolvedValue(new Map());
  repo.findCoversOf.mockResolvedValue(new Map());
  repo.registerManyWithDedup.mockImplementation(async (_studio: string, inputs: { storageKey: string; fileUrl: string }[]) => inputs.map((input) => ({
    asset: { ...row(input.storageKey, "image"), id: `new-${input.storageKey}`, fileUrl: input.fileUrl },
  })));
  repo.findByStorageKeys.mockResolvedValue(
    new Map([
      ["a.png", { asset: row("a.png", "image"), cover: null }],
      ["b.png", { asset: row("b.png", "image"), cover: null }],
      ["v.mp4", { asset: row("v.mp4", "video"), cover: row("v.mp4.cover.jpg", "image") }],
    ]),
  );
});

describe("pasteAssets", () => {
  it("reads every address of a paste from the ledger in one lookup, checks the storage once and files them in batches", async () => {
    const answer = await pasteAssets({
      projectId: "project-1",
      userId: "user-1",
      urls: ["https://cdn.test/a.png", "https://cdn.test/b.png", "https://cdn.test/v.mp4"],
      pairs: [],
      history: [],
    });

    expect(repo.findByStorageKeys).toHaveBeenCalledTimes(1);
    expect(new Set(repo.findByStorageKeys.mock.calls[0]?.[0] as string[])).toEqual(
      new Set(["a.png", "b.png", "v.mp4"]),
    );
    expect(repo.findLiveByStorageKey).not.toHaveBeenCalled();
    expect(repo.findByStudioAndHashes.mock.calls).toEqual([["studio-target", ["hash-a.png", "hash-b.png", "hash-v.mp4", "hash-v.mp4.cover.jpg"]]]);
    expect(assertStudioStorageAllowance).toHaveBeenCalledTimes(1);
    // The covers, then the videos pointing at them, then everything else.
    expect(repo.registerManyWithDedup.mock.calls.map(([, inputs]) => (inputs as { storageKey: string; coverAssetId?: string }[]).map((each) => [each.storageKey, each.coverAssetId]))).toEqual([
      [["v.mp4.cover.jpg", undefined]],
      [["v.mp4", "new-v.mp4.cover.jpg"]],
      [["a.png", undefined], ["b.png", undefined]],
    ]);
    expect(answer.map).toEqual({
      "https://cdn.test/a.png": "https://cdn.test/a.png",
      "https://cdn.test/b.png": "https://cdn.test/b.png",
      "https://cdn.test/v.mp4": "https://cdn.test/v.mp4",
      "https://cdn.test/v.mp4.cover.jpg": "https://cdn.test/v.mp4.cover.jpg",
    });
  });

  it("answers a video's cover with the live cover its copy in the target Studio already has", async () => {
    const hit = { ...row("v.mp4", "video"), id: "hit-video", studioId: "studio-target" };
    repo.findByStudioAndHashes.mockResolvedValue(new Map([["hash-v.mp4", hit]]));
    repo.findCoversOf.mockResolvedValue(new Map([["hit-video", { ...row("standing-cover.jpg", "image"), id: "standing-cover" }]]));

    const answer = await pasteAssets({
      projectId: "project-1",
      userId: "user-1",
      urls: ["https://cdn.test/v.mp4"],
      pairs: [],
      history: [],
    });

    expect(repo.findCoversOf).toHaveBeenCalledWith([hit]);
    expect(answer.map["https://cdn.test/v.mp4.cover.jpg"]).toBe("https://cdn.test/standing-cover.jpg");
  });

  it("logs the failure of the covers' batch and still files each cover on its own", async () => {
    const failure = new Error("deadlock detected");
    repo.registerManyWithDedup.mockRejectedValueOnce(failure);

    const answer = await pasteAssets({ projectId: "project-1", userId: "user-1", urls: ["https://cdn.test/v.mp4"], pairs: [], history: [] });

    expect(vi.mocked(logger.error).mock.calls).toEqual([[{ err: failure, studioId: "studio-target", covers: 1 }, "paste_cover_batch_failed"]]);
    expect(answer.map["https://cdn.test/v.mp4.cover.jpg"]).toBe("https://cdn.test/v.mp4.cover.jpg");
  });

  // inner#2410 design 5.4: a pasted draft's history row says it is a draft, as the row the worker wrote did.
  it("records a media item's draft on its history row as metadata.draft, and none for an item with no draft", async () => {
    const draft = { taskId: "33333333-3333-4333-8333-333333333333", resultIndex: 0, createdAt: "2026-12-14T12:00:00.000Z", duration: 8, aspectRatio: "9:16", videoSeconds: 0 };
    await pasteAssets({
      projectId: "project-1",
      userId: "user-1",
      urls: ["https://cdn.test/v.mp4", "https://cdn.test/a.png"],
      pairs: [],
      history: [
        { node_id: "5e2f8c1a-3b4d-4e6f-8a9b-0c1d2e3f4a5b", kind: "media", content: "https://cdn.test/v.mp4", draft },
        { node_id: "6f3a9d2b-4c5e-4f7a-9b0c-1d2e3f4a5b6c", kind: "media", content: "https://cdn.test/a.png" },
      ] as never,
    });

    expect(nodeHistoryService.recordCopies).toHaveBeenCalledTimes(1);
    const calls = vi.mocked(nodeHistoryService.recordCopies).mock.calls[0]![0].copies;
    expect(calls.map((entry) => entry.content)).toEqual(["https://cdn.test/v.mp4", "https://cdn.test/a.png"]);
    expect(calls[0]?.metadata?.draft).toEqual(draft);
    expect(calls[1]?.metadata?.draft).toBeUndefined();
  });
});
