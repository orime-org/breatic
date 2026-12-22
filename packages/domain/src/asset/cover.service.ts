// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/** Filing a video's cover, and pointing the video at it. */

import { getStorageAdapter } from "@breatic/core";
import type { IngestMeasurements, StudioAssetEntity } from "@breatic/shared";
import * as assetRepo from "@domain/asset/asset.repo.js";
import * as assetService from "@domain/asset/asset.service.js";
import { owedMediaRead } from "@domain/asset/media-read.service.js";

/** A cover the ingest Worker wrote, as it measured it. */
export type StoredCover = NonNullable<IngestMeasurements["cover"]>;

/**
 * File a cover as an asset of its own (storage rule ③).
 *
 * Its size is the frame's own, read off the PNG at the edge, not the video's:
 * the cut is capped on the way out of ffmpeg, so anything shot larger comes
 * back smaller.
 * @param cover - The cover.
 * @param owner - Whose it is.
 * @param owner.studioId - The Studio it is filed in.
 * @param owner.userId - Who brought the video in.
 * @param owner.videoKey - The video's key.
 * @param owner.generationTaskId - The generation that made the video, when one did.
 * @returns The registration.
 * @throws {Error} When it cannot be filed.
 */
export async function registerCover(
  cover: StoredCover,
  owner: { studioId: string; userId: string; videoKey: string; generationTaskId: string | null },
): ReturnType<typeof assetService.register> {
  const width = cover.width ?? null;
  const height = cover.height ?? null;
  return assetService.register({
    originStorageKey: owner.videoKey,
    ownerStudioId: owner.studioId,
    actingUserId: owner.userId,
    contentHash: cover.sha256,
    storageKey: cover.storageKey,
    fileUrl: (await getStorageAdapter()).publicUrl(cover.storageKey),
    sizeBytes: cover.sizeBytes,
    mimeType: cover.contentType,
    kind: assetService.detectAssetKind(cover.contentType),
    source: "cover",
    width,
    height,
    ...(width === null && height === null && { mediaRead: owedMediaRead() }),
    ...(owner.generationTaskId !== null && { generationTaskId: owner.generationTaskId }),
  });
}

/**
 * Which cover a row that already stood ends up showing.
 *
 * Repointing a row that already carries one would swap a cover every node
 * shows for one nobody has seen. A row with none takes this upload's: nothing
 * else will ever give it one.
 *
 * The standing cover is read whether or not this upload filed one, because the
 * two are unrelated: a run that timed out leaves the node with no poster while
 * the row it resolved to has had one all along.
 *
 * Failing here is not the upload's failure, for the same reason filing a cover
 * is not: the video stands and is shown without a poster. The row is already
 * written by the time this runs, so throwing would report a stored, registered
 * upload as failed — and the caller hears about it through the same flag that
 * already carries a cover that could not be filed.
 * @param video - The row this upload resolved to.
 * @param filed - The cover this upload filed, when it filed one.
 * @param filed.id - Its ledger row.
 * @param filed.url - Where it is readable, which is what the node shows once
 *   the video points at it.
 * @returns The URL the node should show, and whether pointing at it failed.
 */
export async function settleDedupedCover(
  video: StudioAssetEntity,
  filed: { id: string | null; url: string | null },
): Promise<{ url: string | null; failed: boolean }> {
  try {
    const standing = await assetRepo.findCoverUrlOf(video);
    if (standing !== null) return { url: standing, failed: false };
    if (filed.id === null) return { url: null, failed: false };
    await assetRepo.setCoverAsset(video.id, filed.id);
    return { url: filed.url, failed: false };
  } catch {
    return { url: null, failed: true };
  }
}
