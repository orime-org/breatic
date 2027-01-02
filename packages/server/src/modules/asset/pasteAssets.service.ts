// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * A paste into a canvas counts as an upload into the Studio it lands in
 * (inner#1349, design 5.4).
 *
 * No bytes move. Every address the copy names is looked up by its storage key;
 * an address the target Studio already holds by content hash is used as it
 * is, and one it lacks is registered against the same key, counted toward its
 * storage. A video is handled with its cover, the way an upload files them:
 * cover first, then the video pointing at it; a video named without its cover
 * (a document block holds only the video's address) brings the cover the
 * ledger knows for its key. Each copy then gets one history row from its own
 * data, its addresses taken from this answer rather than the request, and
 * what the copy lacks taken from the target Studio's ledger. Every main asset
 * the paste maps (an address in `urls`, a pair's video) is related to the
 * Project in the same request, the way an upload relates what it registers;
 * a pair's cover is not (inner#2171 design §5.1).
 */

import { accountActivityRepo, getStorageAdapter, logger, projectAssetReferenceService, type MediaReadState, type AssetWithMediaRead } from "@breatic/core";
import { assetNameFromUrl, type CanvasPasteAnswer, type NodeMediaFields, type PasteHistoryItem, type PastePair, type StudioAssetEntity } from "@breatic/shared";
import { assetRepo, assetService, ingestReportService, materialFacts, mediaReadService, nodeHistoryService } from "@breatic/domain";

import { assertStudioStorageAllowance } from "@server/modules/asset/storageQuota.service.js";

/** What a paste asks for. */
export interface PasteInput {
  projectId: string;
  userId: string;
  urls: string[];
  pairs: PastePair[];
  history: PasteHistoryItem[];
}

/** One address the target Studio does not hold yet, and how it is filed. */
interface Miss {
  address: string;
  source: AssetWithMediaRead;
  as: "upload" | "cover";
}

/**
 * What a file filed here owes a read of its media (inner#2379): what its
 * source row does, and a film filed without the cover its source row has owes
 * one, which files it.
 * @param mediaRead - The source row's own state.
 * @param coverLeftOut - Whether it is filed without the cover its source row has.
 * @returns The state its row starts in.
 */
function mediaReadIn(mediaRead: MediaReadState, coverLeftOut: boolean): MediaReadState {
  return coverLeftOut && mediaRead.dueAt === null && mediaRead.attempts === 0 ? mediaReadService.owedMediaRead() : mediaRead;
}

/**
 * Register a paste's resources in the target Studio and write each copy's
 * history.
 * @param input - Where the paste lands, who pastes, and what the copy names.
 * @returns Old address → address in the target Studio (a cover that could
 *   not be filed maps to null; addresses no ledger knows are left out), and
 *   what the target Studio's ledger holds for each address it maps to.
 * @throws {AppError} 507 when something must be registered and the target
 *   Studio has no storage left; nothing is written then.
 */
export async function pasteAssets(input: PasteInput): Promise<CanvasPasteAnswer> {
  const studioId = await assetService.resolveOwnerStudioId(input.projectId);
  const storage = await getStorageAdapter();
  const map: Record<string, string | null> = {};
  // The target Studio's row behind each mapped address.
  const rowIds: Record<string, string> = {};

  // Every key the paste names is read from the ledger in one answer.
  const addresses = new Set([...input.urls, ...input.pairs.flatMap((pair) => [pair.url, pair.cover])]);
  const found = await assetRepo.findByStorageKeys(
    [...addresses].map((address) => storage.keyFromUrl(address)).filter((key) => key !== null),
  );

  // Cover rows found under a video's key, by the cover's own key.
  const covers = new Map<string, AssetWithMediaRead>();

  /**
   * The live row an address names, from any Studio.
   * @param address - A storage address.
   * @returns The row, or null.
   */
  const sourceOf = (address: string): AssetWithMediaRead | null => {
    const key = storage.keyFromUrl(address);
    if (key === null) return null;
    return found.get(key)?.asset ?? covers.get(key) ?? null;
  };

  // Read everything first; nothing is written until the storage gate passed.
  const misses = new Map<string, Miss>();
  // The cover row in the target Studio for each cover address that has one.
  const coverRows = new Map<string, StudioAssetEntity>();
  // Each video's source row and its hit in the target Studio, if any.
  const videos: Array<{ pair: PastePair; video: AssetWithMediaRead; hit: StudioAssetEntity | null }> = [];
  const pairs = [...input.pairs];
  const paired = new Set(pairs.flatMap((pair) => [pair.url, pair.cover]));
  for (const address of new Set(input.urls)) {
    const key = paired.has(address) ? null : storage.keyFromUrl(address);
    const cover = key === null ? null : (found.get(key)?.cover ?? null);
    if (cover !== null) {
      pairs.push({ url: address, cover: cover.fileUrl });
      covers.set(cover.storageKey, cover);
    }
  }
  // What the target Studio holds of all this, by content, and the cover each of its videos shows.
  const sources = [...new Set([...input.urls, ...pairs.flatMap((pair) => [pair.url, pair.cover])])].map(sourceOf);
  const held = await assetRepo.findByStudioAndHashes(studioId, [...new Set(sources.flatMap((source) => (source === null ? [] : [source.contentHash])))]);
  const standing = await assetRepo.findCoversOf([...held.values()]);
  for (const pair of pairs) {
    const video = sourceOf(pair.url);
    if (video === null) continue;
    const cover = sourceOf(pair.cover);
    const hit = held.get(video.contentHash) ?? null;
    videos.push({ pair, video, hit });
    if (hit === null) misses.set(pair.url, { address: pair.url, source: video, as: "upload" });
    else {
      map[pair.url] = hit.fileUrl;
      rowIds[pair.url] = hit.id;
    }
    if (cover === null) continue;
    const shown = hit === null ? undefined : standing.get(hit.id)?.fileUrl;
    if (shown !== undefined) {
      map[pair.cover] = shown;
      continue;
    }
    const coverHit = held.get(cover.contentHash);
    if (coverHit === undefined) {
      misses.set(pair.cover, { address: pair.cover, source: cover, as: "cover" });
      continue;
    }
    map[pair.cover] = coverHit.fileUrl;
    coverRows.set(pair.cover, coverHit);
  }
  for (const address of new Set(input.urls)) {
    if (address in map || misses.has(address)) continue;
    const source = sourceOf(address);
    if (source === null) continue;
    const hit = held.get(source.contentHash);
    if (hit === undefined) misses.set(address, { address, source, as: "upload" });
    else {
      map[address] = hit.fileUrl;
      rowIds[address] = hit.id;
    }
  }

  if (misses.size > 0) await assertStudioStorageAllowance(studioId, "upload", input.userId);
  await accountActivityRepo.recordActivity({ userId: input.userId, projectId: input.projectId, kind: "project_action" });

  /**
   * File missed addresses in the target Studio.
   * @param batch - Each address and its source row, with the cover a video points at, filed in the same insert.
   */
  const file = async (batch: ReadonlyArray<Miss & { coverAssetId?: string }>): Promise<void> => {
    const shown = await assetRepo.findCoversOf(batch.map(({ source }) => source));
    const filed = await assetRepo.registerManyWithDedup(studioId, batch.map(({ source, as, coverAssetId }) => ({
      producedByUserId: input.userId,
      contentHash: source.contentHash,
      storageKey: source.storageKey,
      fileUrl: storage.publicUrl(source.storageKey),
      sizeBytes: source.sizeBytes,
      mimeType: source.mimeType,
      kind: source.kind,
      source: as,
      width: source.width,
      height: source.height,
      durationSeconds: source.durationSeconds,
      mediaRead: mediaReadIn(source.mediaRead, coverAssetId === undefined && shown.has(source.id)),
      ...(coverAssetId !== undefined && { coverAssetId }),
    })));
    batch.forEach(({ address, as }, at) => {
      const { asset } = filed[at]!;
      map[address] = asset.fileUrl;
      rowIds[address] = asset.id;
      if (as === "cover") coverRows.set(address, asset);
    });
  };

  // Covers first, so a video can point at its cover in its own insert. A cover
  // that cannot be filed does not fail the paste: the video goes in without a
  // poster, as an upload's does. One that fails fails its whole batch, so they
  // are then filed one at a time and only that one is left out.
  const coverMisses = [...misses.values()].filter((miss) => miss.as === "cover");
  try {
    await file(coverMisses);
  } catch (err) {
    logger.error({ err, studioId, covers: coverMisses.length }, "paste_cover_batch_failed");
    for (const miss of coverMisses) {
      try {
        await file([miss]);
      } catch (err) {
        logger.error({ err, studioId, address: miss.address }, "paste_cover_register_failed");
        map[miss.address] = null;
      }
    }
  }
  await file(videos.filter(({ hit }) => hit === null).map(({ pair, video }) => {
    const cover = coverRows.get(pair.cover);
    return { address: pair.url, source: video, as: "upload", ...(cover !== undefined && { coverAssetId: cover.id }) };
  }));
  for (const { pair, hit } of videos) {
    // A video the Studio already held: keep the cover it shows, or give it
    // this one when it has none.
    const cover = coverRows.get(pair.cover);
    if (hit === null || cover === undefined) continue;
    const settled = await ingestReportService.settleDedupedCover(hit, { id: cover.id, url: cover.fileUrl });
    if (settled.failed) {
      logger.error({ studioId, videoAssetId: hit.id }, "paste_cover_link_failed");
      map[pair.cover] = null;
    }
  }
  await file([...misses.values()].filter((miss) => miss.as === "upload" && !(miss.address in map)));

  // The main assets join this Project now; covers show with their videos.
  const main = [...new Set([...input.urls, ...pairs.map((pair) => pair.url)])].filter((address) => rowIds[address] !== undefined);
  await projectAssetReferenceService.recordProjectAssetReferences({
    projectId: input.projectId,
    assetIds: main.map((address) => rowIds[address]!),
    displayNames: Object.fromEntries(main.flatMap((address) => {
      const name = assetNameFromUrl(address);
      return name === null ? [] : [[rowIds[address]!, name]];
    })),
  });

  // What the target Studio's ledger holds for every address the copy now names.
  const media: Record<string, NodeMediaFields> = {};
  const mapped = Object.values(map).filter((address): address is string => address !== null);
  for (const [address, facts] of await materialFacts(studioId, mapped)) {
    if (facts !== "missing") media[address] = facts.media;
  }

  await nodeHistoryService.recordCopies({
    projectId: input.projectId,
    userId: input.userId,
    copies: input.history.flatMap((item) => {
      if (item.kind === "text") return item.content.trim().length === 0 ? [] : [{ nodeId: item.node_id, content: item.content }];
      const content = map[item.content];
      if (content === undefined || content === null) return [];
      const facts = media[content];
      const thumbnail = item.coverUrl === undefined ? facts?.coverUrl : map[item.coverUrl];
      return [{
        nodeId: item.node_id,
        content,
        ...(typeof thumbnail === "string" && { thumbnailUrl: thumbnail }),
        metadata: { ...(item.draft !== undefined && { draft: item.draft }), ...(item.pose !== undefined && { pose: item.pose }) },
        media: {
          width: item.width ?? facts?.width ?? null,
          height: item.height ?? facts?.height ?? null,
          duration: item.duration ?? facts?.duration ?? null,
          mimeType: item.mimeType ?? facts?.mimeType ?? null,
          size: item.size ?? facts?.size ?? null,
        },
      }];
    }),
  });
  return { map, media };
}
