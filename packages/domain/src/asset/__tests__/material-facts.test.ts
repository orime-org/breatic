// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * What the registration behind a material address says (inner#1315): read for
 * every address an agent's proposal names, before the check runs.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import type { StudioAssetEntity } from "@breatic/shared";

const findLiveByKeysInStudio = vi.fn();

vi.mock("@breatic/core", () => ({
  getStorageAdapter: async () => ({
    keyFromUrl: (url: string) => (url.startsWith("https://ours.example/") ? url.slice("https://ours.example/".length) : null),
  }),
}));
vi.mock("@domain/asset/asset.repo.js", () => ({ findLiveByKeysInStudio }));

const { materialFacts } = await import("@domain/asset/material-facts.js");

/**
 * A registration row.
 * @param kind - What it holds.
 * @param extra - Fields to set.
 * @returns The row.
 */
function row(kind: StudioAssetEntity["kind"], extra: Partial<StudioAssetEntity> = {}): StudioAssetEntity {
  return {
    id: "a1",
    studioId: "s1",
    contentHash: "h",
    storageKey: "k",
    fileUrl: "https://ours.example/k",
    sizeBytes: 100,
    mimeType: kind === "video" ? "video/mp4" : "image/png",
    kind,
    source: "upload",
    producedByUserId: "u1",
    generationTaskId: null,
    width: 640,
    height: 480,
    durationSeconds: kind === "video" ? 5 : null,
    createdAt: new Date(0),
    deletedAt: null,
    ...extra,
  };
}

/**
 * Let the studio hold one row.
 * @param key - Its storage key.
 * @param asset - The row.
 * @param coverUrl - Its cover's address.
 */
function hold(key: string, asset: StudioAssetEntity, coverUrl: string | null = null): void {
  findLiveByKeysInStudio.mockResolvedValue(new Map([[key, { asset, coverUrl }]]));
}

beforeEach(() => {
  vi.clearAllMocks();
  findLiveByKeysInStudio.mockResolvedValue(new Map());
});

describe("materialFacts", () => {
  it("reads the studio's registration behind one of our addresses", async () => {
    hold("image/a.png", row("image"));

    const table = await materialFacts("s1", ["https://ours.example/image/a.png"]);

    expect(findLiveByKeysInStudio).toHaveBeenCalledWith("s1", ["image/a.png"]);
    expect(table.get("https://ours.example/image/a.png")).toEqual({
      kind: "image",
      media: { coverUrl: null, width: 640, height: 480, duration: null, mimeType: "image/png", size: 100 },
    });
  });

  it("reads a generation result registered in the studio like an upload, so a result on the canvas can be material (breatic#1361)", async () => {
    hold("image/result.png", row("image", { source: "ai", generationTaskId: "task-1" }));

    const table = await materialFacts("s1", ["https://ours.example/image/result.png"]);

    expect(findLiveByKeysInStudio).toHaveBeenCalledWith("s1", ["image/result.png"]);
    expect(table.get("https://ours.example/image/result.png")).toEqual({
      kind: "image",
      media: { coverUrl: null, width: 640, height: 480, duration: null, mimeType: "image/png", size: 100 },
    });
  });

  it("leaves out an address that is not ours, without asking the ledger for it", async () => {
    const table = await materialFacts("s1", ["https://elsewhere.example/a.png"]);

    expect(table.has("https://elsewhere.example/a.png")).toBe(false);
    expect(findLiveByKeysInStudio).toHaveBeenCalledWith("s1", []);
  });

  it("marks an address of ours with no live row in this studio as missing", async () => {
    const table = await materialFacts("s1", ["https://ours.example/image/b.png"]);

    expect(table.get("https://ours.example/image/b.png")).toBe("missing");
  });

  it("carries a video's cover", async () => {
    hold("video/c.mp4", row("video"), "https://ours.example/cover.png");

    const table = await materialFacts("s1", ["https://ours.example/video/c.mp4"]);

    expect(table.get("https://ours.example/video/c.mp4")).toMatchObject({ media: { coverUrl: "https://ours.example/cover.png", duration: 5 } });
  });

  it("reads every address in one question to the ledger", async () => {
    hold("image/a.png", row("image"));

    const table = await materialFacts("s1", ["https://ours.example/image/a.png", "https://ours.example/image/a.png", "https://ours.example/image/gone.png", "just words"]);

    expect(findLiveByKeysInStudio.mock.calls).toEqual([["s1", ["image/a.png", "image/gone.png"]]]);
    expect([...table.keys()]).toEqual(["https://ours.example/image/a.png", "https://ours.example/image/gone.png"]);
    expect(table.get("https://ours.example/image/gone.png")).toBe("missing");
  });
});
