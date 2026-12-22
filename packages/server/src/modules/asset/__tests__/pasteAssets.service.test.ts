// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { beforeEach, describe, expect, it, vi } from "vitest";

const repo = vi.hoisted(() => ({
  findByStorageKeys: vi.fn(),
  findLiveByStorageKey: vi.fn(),
  findByStudioAndHash: vi.fn(),
  findCoverUrlOf: vi.fn(),
  registerWithDedup: vi.fn(),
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
  nodeHistoryService: { recordSnapshot: vi.fn(), recordUpload: vi.fn() },
}));
vi.mock("@server/modules/asset/storageQuota.service.js", () => ({ assertStudioStorageAllowance: vi.fn() }));

import { nodeHistoryService } from "@breatic/domain";
import { pasteAssets } from "@server/modules/asset/pasteAssets.service.js";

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
  repo.findByStudioAndHash.mockResolvedValue(null);
  repo.findCoverUrlOf.mockResolvedValue(null);
  repo.registerWithDedup.mockImplementation(async (input: { storageKey: string; fileUrl: string }) => ({
    asset: { ...row(input.storageKey, "image"), id: `new-${input.storageKey}`, fileUrl: input.fileUrl },
  }));
  repo.findByStorageKeys.mockResolvedValue(
    new Map([
      ["a.png", { asset: row("a.png", "image"), cover: null }],
      ["b.png", { asset: row("b.png", "image"), cover: null }],
      ["v.mp4", { asset: row("v.mp4", "video"), cover: row("v.mp4.cover.jpg", "image") }],
    ]),
  );
});

describe("pasteAssets", () => {
  it("reads every address of a paste from the ledger in one lookup", async () => {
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
    expect(answer.map).toEqual({
      "https://cdn.test/a.png": "https://cdn.test/a.png",
      "https://cdn.test/b.png": "https://cdn.test/b.png",
      "https://cdn.test/v.mp4": "https://cdn.test/v.mp4",
      "https://cdn.test/v.mp4.cover.jpg": "https://cdn.test/v.mp4.cover.jpg",
    });
  });

  it("answers a video's cover with the live cover its copy in the target Studio already has", async () => {
    const hit = { ...row("v.mp4", "video"), id: "hit-video", studioId: "studio-target" };
    repo.findByStudioAndHash.mockImplementation(async (_studio: string, hash: string) => (hash === "hash-v.mp4" ? hit : null));
    repo.findCoverUrlOf.mockResolvedValue("https://cdn.test/standing-cover.jpg");

    const answer = await pasteAssets({
      projectId: "project-1",
      userId: "user-1",
      urls: ["https://cdn.test/v.mp4"],
      pairs: [],
      history: [],
    });

    expect(repo.findCoverUrlOf).toHaveBeenCalledWith(hit);
    expect(answer.map["https://cdn.test/v.mp4.cover.jpg"]).toBe("https://cdn.test/standing-cover.jpg");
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

    const calls = vi.mocked(nodeHistoryService.recordUpload).mock.calls.map(([entry]) => entry as { content: string; metadata?: Record<string, unknown> });
    expect(calls.map((entry) => entry.content)).toEqual(["https://cdn.test/v.mp4", "https://cdn.test/a.png"]);
    expect(calls[0]?.metadata?.draft).toEqual(draft);
    expect(calls[1]?.metadata?.draft).toBeUndefined();
  });
});
