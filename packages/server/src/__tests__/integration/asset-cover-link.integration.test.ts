// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The link from a video to the cover extracted for it — real-PG integration (#173).
 *
 * Until now the relationship existed only inside the one report that carried
 * both: the browser sent `cover_hash` alongside the video and the endpoint
 * resolved a cover URL from it on the spot. Nothing in the database recorded
 * which row was whose cover.
 *
 * Once the cover is produced server-side that stops working, and the path it
 * breaks on is dedup: a second upload of a video the studio already holds gets
 * the existing row back, and there is no cover_hash in that request to resolve
 * from. Without a stored link the node comes back showing a video that has a
 * cover, without it.
 *
 * These pin the two halves: the worker writes the link after registering the
 * cover, and a dedup hit reads a cover back through it.
 */

import { describe, it, expect, beforeAll, afterAll, inject, vi } from "vitest";

// `ai` is stubbed: the real SDK is replaced with a double that reaches no
// network, so this suite needs no API key and the SDK stays out of its
// module graph.
vi.mock("ai", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  generateText: async () => ({ text: "", steps: [], usage: { totalTokens: 0 } }),
  streamText: () => ({
    fullStream: (async function* () {})(),
    text: Promise.resolve(""),
    usage: Promise.resolve({ totalTokens: 0 }),
  }),
  stepCountIs: (_n: number) => () => false,
  tool: (config: Record<string, unknown>) => config,
}));

import crypto from "node:crypto";
import postgres from "postgres";
import { initCore } from "@breatic/core";
import { assetRepo, ingestReportService } from "@breatic/domain";

try {
  initCore(process.env);
} catch {
  // already initialised by a sibling suite in this worker — fine.
}

let sql: ReturnType<typeof postgres>;

beforeAll(() => {
  sql = postgres(inject("DATABASE_URL"), {
    max: 2,
    prepare: false,
    connection: { application_name: "asset-cover-link-test-driver" },
  });
});

afterAll(async () => {
  await sql?.end({ timeout: 1 });
});

let seq = 0;

/** Insert a user plus a team studio; returns both ids. */
async function insertStudio(): Promise<{ userId: string; studioId: string }> {
  const email = `cover-${seq++}@example.com`;
  const users = await sql<{ id: string }[]>`
    INSERT INTO users (email, email_verified) VALUES (${email}, true) RETURNING id
  `;
  const userId = users[0]!.id;
  const slug = `cover-s-${seq++}`;
  const studios = await sql<{ id: string }[]>`
    INSERT INTO studios (created_by_user_id, slug, type, name)
    VALUES (${userId}, ${slug}, 'team', ${`S ${slug}`}) RETURNING id
  `;
  return { userId, studioId: studios[0]!.id };
}

/** Register one asset row directly, bypassing project-based attribution. */
async function registerAsset(
  studioId: string,
  userId: string,
  kind: "video" | "image",
): Promise<string> {
  const hash = crypto.randomBytes(32).toString("hex");
  const { asset } = await assetRepo.registerWithDedup({
    studioId,
    producedByUserId: userId,
    contentHash: hash,
    storageKey: `uploads/${crypto.randomUUID()}.${kind === "video" ? "mp4" : "png"}`,
    fileUrl: `https://cdn.example.com/${hash.slice(0, 8)}`,
    sizeBytes: 1024,
    mimeType: kind === "video" ? "video/mp4" : "image/png",
    kind,
    source: kind === "video" ? "upload" : "cover",
  });
  return asset.id;
}

describe("linking a video to its cover (#173)", () => {
  /**
   * The address a registered asset is served at.
   * @param id - The asset.
   * @returns Its address.
   */
  async function fileUrlOf(id: string): Promise<string> {
    const rows = await sql<{ file_url: string }[]>`SELECT file_url FROM studio_assets WHERE id = ${id}`;
    return rows[0]!.file_url;
  }

  it("a freshly registered video has no cover yet", async () => {
    const { userId, studioId } = await insertStudio();
    const videoId = await registerAsset(studioId, userId, "video");

    expect(await assetRepo.findCoverUrlOf({ id: videoId, kind: "video" })).toBeNull();
  });

  it("setCoverAsset makes the cover's registered address readable back from the video", async () => {
    const { userId, studioId } = await insertStudio();
    const videoId = await registerAsset(studioId, userId, "video");
    const coverId = await registerAsset(studioId, userId, "image");

    await assetRepo.setCoverAsset(videoId, coverId);

    expect(await assetRepo.findCoverUrlOf({ id: videoId, kind: "video" })).toBe(await fileUrlOf(coverId));
  });

  // A repeated report reaches a cover key derived from the video's own key, so
  // the edge answers the object it already holds and the dedup resolves to the
  // same cover row, which writes the same id again.
  it("writing the same cover twice leaves the link unchanged", async () => {
    const { userId, studioId } = await insertStudio();
    const videoId = await registerAsset(studioId, userId, "video");
    const coverId = await registerAsset(studioId, userId, "image");

    await assetRepo.setCoverAsset(videoId, coverId);
    await assetRepo.setCoverAsset(videoId, coverId);

    expect(await assetRepo.findCoverUrlOf({ id: videoId, kind: "video" })).toBe(await fileUrlOf(coverId));
  });

  it("an id that names no asset reads as no cover", async () => {
    expect(await assetRepo.findCoverUrlOf({ id: crypto.randomUUID(), kind: "video" })).toBeNull();
  });

  it("a deduped video pointing at another Studio's cover settles on the cover this Studio filed (inner#2171 implementation round 2)", async () => {
    const { userId, studioId } = await insertStudio();
    const other = await insertStudio();
    const videoId = await registerAsset(studioId, userId, "video");
    await assetRepo.setCoverAsset(videoId, await registerAsset(other.studioId, other.userId, "image"));
    const filed = await registerAsset(studioId, userId, "image");
    const video = await assetRepo.findById(videoId);

    const settled = await ingestReportService.settleDedupedCover(video!, { id: filed, url: await fileUrlOf(filed) });

    expect(settled).toEqual({ url: await fileUrlOf(filed), failed: false });
    expect(await assetRepo.findCoverUrlOf({ id: videoId, kind: "video" })).toBe(await fileUrlOf(filed));
  });
});

describe("a video's cover address, as every entry hands it out (inner#2171 implementation round 1)", () => {
  it("reads the linked cover's address for a video", async () => {
    const { userId, studioId } = await insertStudio();
    const videoId = await registerAsset(studioId, userId, "video");
    const coverId = await registerAsset(studioId, userId, "image");
    await assetRepo.setCoverAsset(videoId, coverId);
    const rows = await sql<{ file_url: string }[]>`SELECT file_url FROM studio_assets WHERE id = ${coverId}`;
    expect(await assetRepo.findCoverUrlOf({ id: videoId, kind: "video" })).toBe(rows[0]!.file_url);
  });

  it("reads none for a picture, without asking", async () => {
    const { userId, studioId } = await insertStudio();
    const imageId = await registerAsset(studioId, userId, "image");
    expect(await assetRepo.findCoverUrlOf({ id: imageId, kind: "image" })).toBeNull();
  });

  it("reads none for a video whose cover was deleted or sits in another Studio", async () => {
    const { userId, studioId } = await insertStudio();
    const other = await insertStudio();
    const videoId = await registerAsset(studioId, userId, "video");
    const elsewhere = await registerAsset(other.studioId, other.userId, "image");
    await assetRepo.setCoverAsset(videoId, elsewhere);
    expect(await assetRepo.findCoverUrlOf({ id: videoId, kind: "video" })).toBeNull();
    const coverId = await registerAsset(studioId, userId, "image");
    await assetRepo.setCoverAsset(videoId, coverId);
    await sql`UPDATE studio_assets SET deleted_at = now() WHERE id = ${coverId}`;
    expect(await assetRepo.findCoverUrlOf({ id: videoId, kind: "video" })).toBeNull();
  });
});
