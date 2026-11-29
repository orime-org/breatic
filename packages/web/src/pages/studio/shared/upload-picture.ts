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

/**
 * What a failed picture upload tells the person: their account is full, the
 * format is not one we take, the page could not fingerprint the file (a reload
 * fixes it, a retry on this page does not), they are uploading too often (a
 * retry after a while goes through), the Project was archived before its cover
 * landed, or something else a retry may fix.
 */
export type PictureFailure = Exclude<UploadFailureReason, 'transfer'>;

/**
 * Reduce whatever a picture upload threw to what the person is told.
 * @param err - What the upload threw.
 * @returns The failure to show.
 */
export function pictureFailureOf(err: unknown): PictureFailure {
  if (!(err instanceof UploadFailedError)) return 'upload';
  // A transfer that broke off is one more failure a retry may fix.
  return err.reason === 'transfer' ? 'upload' : err.reason;
}

/** The sentences both pictures share, by failure. */
const SHARED_MESSAGE: Readonly<Record<Exclude<PictureFailure, keyof PictureMessageKeys>, string>> = {
  unsupportedType: 'studio.container.imageError.unsupported_type',
  hash: 'studio.container.imageError.hash_unavailable',
  rateLimited: 'studio.container.imageError.rate_limited',
  tooLarge: 'server.error.upload_too_large',
  projectArchived: 'server.project.archived',
};

/** The caller's own sentences: the two failures that name the picture. */
export interface PictureMessageKeys {
  /** The account is out of room. */
  storage: string;
  /** Anything else a retry may fix. */
  upload: string;
}

/**
 * The sentence a failed cover or avatar upload shows in its crop dialog.
 *
 * A ticket our server refused with its own sentence (the Project was archived
 * while the crop dialog was open) shows that sentence as written. A full
 * account and any other failure read in the
 * caller's own sentences, since they name the picture; a refused format and an
 * unhashable file are the same sentence for both pictures.
 * @param err - What the upload threw.
 * @param t - The translator.
 * @param keys - The caller's message keys, written out so every key in use is
 *   spelled somewhere a reader of the catalogs can find it.
 * @returns The sentence to show.
 */
export function pictureErrorMessage(
  err: unknown,
  t: (key: string) => string,
  keys: PictureMessageKeys,
): string {
  if (err instanceof UploadFailedError && err.serverMessage !== undefined) return err.serverMessage;
  const failure = pictureFailureOf(err);
  const messages: Record<PictureFailure, string> = { ...SHARED_MESSAGE, ...keys };
  return t(messages[failure]);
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
