// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { uploadMedia } from '@web/data/upload/media-upload';

/**
 * Upload an image made in the browser from canvas content: a mini-tool's
 * drawing, a 3D viewfinder shot. It has no node of its own, so there is no
 * handling to fence and nothing for the server to announce to; the address is
 * read from the answer. It is registered in the ledger for attribution and
 * dedup, without an activity-feed row of its own.
 * @param file - The image.
 * @param where - The project and Space it was made in.
 * @param where.projectId - The project.
 * @param where.spaceId - The Space.
 * @param where.generating - Whether the press that made it generates (a mini-tool's Run) rather than uploads.
 * @returns Where the image is kept.
 * @throws {UploadFailedError} When the upload does not complete, the reason
 *   naming why so the caller can say whether a retry helps.
 */
export async function uploadDerivedImage(file: File, where: { projectId: string; spaceId: string; generating: boolean }): Promise<string> {
  const { fileUrl } = await uploadMedia(file, { projectId: where.projectId, spaceId: where.spaceId, generating: where.generating, derived: true });
  return fileUrl;
}
