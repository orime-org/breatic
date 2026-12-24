// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Putting a media read that came late everywhere the file is shown
 * (inner#2379): the ledger rows, a film's cover, the node history a restore
 * reads, and the canvas nodes, which collab writes from an event.
 */

import { getStorageAdapter, getStreamRedis, publishNodeEvent } from "@breatic/core";
import { projectMetaDocName, type MediaNumbers } from "@breatic/shared";
import * as assetRepo from "@domain/asset/asset.repo.js";
import { detectAssetKind } from "@domain/asset/asset.service.js";
import { registerCover, type StoredCover } from "@domain/asset/cover.service.js";
import * as nodeHistoryRepo from "@domain/node-history/node-history.repo.js";

/** What a read of one stored object found. */
export interface MediaReadResult {
  storageKey: string;
  /** The type the object is. */
  contentType: string;
  media: MediaNumbers;
  /** The cover cut of a film, when one could be. */
  cover: StoredCover | null;
  /** Whether the read missed something, which the rows then go on owing. */
  owed?: boolean;
}

/**
 * Apply what a read found to every Studio's row of the object that waits for
 * it, and to every Project showing the file. With no such row nothing is
 * left to do, which is what a message delivered twice meets.
 *
 * The rows stop waiting last, so an application that broke off is done again
 * whole; each part of it changes nothing the second time. A read that missed
 * the cover leaves them waiting.
 * @param read - What the read found.
 * @returns Nothing, once applied.
 * @throws {Error} When the ledger or the history cannot be written, or a Project cannot be told.
 */
export async function applyMediaRead(read: MediaReadResult): Promise<void> {
  const { storageKey, contentType, media } = read;
  const rows = await assetRepo.fillUnreadMedia(storageKey, { contentType, kind: detectAssetKind(contentType), media });
  if (rows.length === 0) return;

  // Each Studio shows the cover its own row points at.
  const covers = new Map<string, string>();
  for (const { asset } of rows) {
    if (asset.kind !== "video") continue;
    const filed = read.cover === null ? null : await registerCover(read.cover, {
      studioId: asset.studioId, userId: asset.producedByUserId, videoKey: storageKey, generationTaskId: asset.generationTaskId,
    }).then((registered) => registered.asset, (err: unknown) => {
      // The key was reclaimed and can never be registered again, however often
      // the message is applied. The rest of the read still is.
      if (err instanceof assetRepo.StorageKeyRetiredError) return null;
      throw err;
    });
    let coverUrl = await assetRepo.findCoverUrlOf(asset);
    if (coverUrl === null && filed !== null) {
      await assetRepo.setCoverAsset(asset.id, filed.id);
      coverUrl = filed.fileUrl;
    }
    if (coverUrl !== null) covers.set(asset.studioId, coverUrl);
  }

  const content = (await getStorageAdapter()).publicUrl(storageKey);
  const projects = new Map(
    [...(await assetRepo.listProjectsKeepingStorageKey(storageKey)), ...(await nodeHistoryRepo.listProjectsHoldingContent(content))]
      .map(({ id, studioId }) => [id, studioId]),
  );
  for (const [projectId, studioId] of projects) {
    const facts = {
      coverUrl: covers.get(studioId) ?? [...covers.values()][0] ?? null,
      width: media.width, height: media.height, duration: media.durationSeconds,
    };
    await nodeHistoryRepo.fillEmptyMedia(projectId, content, facts);
    await publishNodeEvent(getStreamRedis(), { type: "asset-media", docName: projectMetaDocName(projectId), content, media: facts });
  }

  if (read.owed === true) return;
  for (const row of rows) await assetRepo.settleMediaRead(row);
}
