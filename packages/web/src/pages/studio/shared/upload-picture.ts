// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Upload a cropped picture — a project cover or a studio avatar — as an
 * ordinary asset.
 *
 * It is the same pipeline every asset takes (hash → ticket → the ingest
 * Worker, or nothing at all on a dedup hit), so the picture counts toward
 * storage and dedups like anything else. The backend points the project or the
 * studio at the picture when the upload registers (inner#2072 design 4.6a), so the
 * caller has nothing further to call.
 */

import type { UploadContext } from '@web/data/upload/ingest-upload';
import { UploadFailedError, uploadMedia, type UploadFailureReason } from '@web/data/upload/media-upload';

/** The sentences both pictures share, by failure; a transfer that broke off is one more failure a retry may fix. */
const SHARED_MESSAGE: Readonly<Record<Exclude<UploadFailureReason, 'storage' | 'transfer' | 'upload'>, string>> = {
  unsupportedType: 'studio.container.imageError.unsupported_type',
  hash: 'studio.container.imageError.hash_unavailable',
  rateLimited: 'studio.container.imageError.rate_limited',
  tooLarge: 'server.error.upload_too_large',
  projectArchived: 'server.project.archived',
};

/**
 * The sentence a failed cover or avatar upload shows in its crop dialog.
 *
 * A ticket our server refused with its own sentence (the Project was archived
 * while the crop dialog was open) shows that sentence as written. A full
 * account is told by the plan prompt over the dialog, which then shows
 * nothing itself.
 * @param err - What the upload threw.
 * @param t - The translator.
 * @param retryKey - The caller's message key for a failure a retry may fix, since it names the picture.
 * @returns The sentence to show, or null when it is told elsewhere.
 */
export function pictureErrorMessage(
  err: unknown,
  t: (key: string) => string,
  retryKey: string,
): string | null {
  if (!(err instanceof UploadFailedError)) return t(retryKey);
  if (err.serverMessage !== undefined) return err.serverMessage;
  if (err.reason === 'storage') return null;
  return t(err.reason === 'transfer' || err.reason === 'upload' ? retryKey : SHARED_MESSAGE[err.reason]);
}

/** The extension a picture's file is named with, by its type. */
const EXTENSION: Readonly<Record<string, string>> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
};

/**
 * Upload the picture.
 * @param picture - The encoded crop.
 * @param context - Where it lands and what it is for.
 * @param upload - The upload; tests pass a stand-in.
 * @returns Nothing, once the upload has registered.
 * @throws {UploadFailedError} When the upload fails.
 */
export async function uploadPicture(
  picture: Blob,
  context: UploadContext,
  upload: typeof uploadMedia = uploadMedia,
): Promise<void> {
  const file = new File([picture], `picture.${EXTENSION[picture.type] ?? 'png'}`, {
    type: picture.type,
  });
  await upload(file, context);
}
