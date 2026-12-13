// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The key of a video tool's work object that a model reads (inner#2048 execution design §12.4 intermediate object key
 * row): the work key followed by its content type's extension, because a model service reads an input's type from the
 * end of its link. The work key itself stays bare for presentation and split jobs (`videoPresentationWorkKeyFor`).
 * A lip-sync `track_join` or `faces` job writes JSON as text/plain (inner#2047 execution design §13.4): a work object only,
 * never an uploadable type, so its `.txt` lives here and not in the upload table.
 */
import { extensionOfMediaType, MEDIA_EXTENSIONS } from "@shared/upload/media-type.js";
import { videoPresentationWorkKeyFor } from "@shared/upload/video-presentation-keys.js";

const TEXT_TYPE = "text/plain";
const TEXT_EXTENSION = ".txt";

/**
 * The key a model-read work object of one attempt is written under.
 * @param sourceKey - The registered source key.
 * @param jobIdOfAttempt - The attempt's full container job id.
 * @param contentType - The object's content type.
 * @returns The work key with the content type's extension.
 * @throws {Error} When the content type has no extension.
 */
export function modelReadWorkKeyFor(sourceKey: string, jobIdOfAttempt: string, contentType: string): string {
  const extension = contentType === TEXT_TYPE ? TEXT_EXTENSION : extensionOfMediaType(contentType);
  if (extension === undefined) throw new Error(`A model-read work object has no extension for ${contentType}`);
  return `${videoPresentationWorkKeyFor(sourceKey, jobIdOfAttempt)}${extension}`;
}

/**
 * Whether a key is an attempt's work key, bare or followed by a media extension or `.txt`.
 * @param key - The key.
 * @param sourceKey - The registered source key.
 * @param jobIdOfAttempt - The attempt's full container job id.
 * @returns True for the attempt's work key in either form.
 * @throws {never} Never.
 */
export function isWorkKeyOf(key: string, sourceKey: string, jobIdOfAttempt: string): boolean {
  const bare = videoPresentationWorkKeyFor(sourceKey, jobIdOfAttempt);
  return key === bare || (key.startsWith(bare) && (MEDIA_EXTENSIONS.has(key.slice(bare.length)) || key.slice(bare.length) === TEXT_EXTENSION));
}
