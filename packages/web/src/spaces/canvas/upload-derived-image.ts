// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: AGPL-3.0-only

import { uploadMedia } from '@web/data/upload/media-upload';
import type { FocusTicket } from '@web/data/upload/ingest-upload';

/**
 * Upload an image made in the browser from canvas content: a focus crop, a
 * mini-tool's drawing. It has no node of its own, so there is no handling to
 * fence and nothing for the server to announce to; the address is read from
 * the answer. It is registered in the ledger for attribution and dedup,
 * without an activity-feed row of its own.
 * @param file - The image.
 * @param where - The project and Space it was made in.
 * @param where.projectId - The project.
 * @param where.spaceId - The Space.
 * @param where.focus - For a focus crop, the node pool the backend lands it in.
 * @param onHandedOver - Told once the bytes are handed over and the server told.
 * @returns Where the image is kept.
 * @throws {UploadFailedError} When the upload does not complete, the reason
 *   naming why so the caller can say whether a retry helps.
 */
export async function uploadDerivedImage(
  file: File,
  where: { projectId: string; spaceId: string; focus?: FocusTicket },
  onHandedOver?: () => void,
): Promise<string> {
  const context = { projectId: where.projectId, spaceId: where.spaceId, derived: true as const, ...(where.focus !== undefined && { focus: where.focus }) };
  const { fileUrl } = onHandedOver === undefined
    ? await uploadMedia(file, context)
    : await uploadMedia(file, context, undefined, undefined, onHandedOver);
  return fileUrl;
}
