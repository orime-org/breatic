// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/** Filing a video's cover, and pointing the video at it. */

import { getStorageAdapter } from "@breatic/core";
import type { IngestMeasurements } from "@breatic/shared";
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
