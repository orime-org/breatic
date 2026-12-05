// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Which uploads read their media numbers after they are finished (#299).
 *
 * A project cover, a studio avatar or an Agent avatar (inner#2250) has
 * nothing on screen that waits on its resolution, and reading one at finish
 * meant waiting on a media container's cold start. So those are finished without a read; their up_ instance
 * reads the stored object after its first message and writes a second one
 * carrying the numbers, which registration fills onto the row (inner#2072). Every
 * other upload still reads at finish.
 *
 * What a row's numbers are for is the next upload of the same bytes: a dedup
 * hit has no container run of its own and reads them off this row.
 */

import type { StudioAssetEntity } from "@breatic/shared";

import { detectAssetKind } from "@domain/asset/asset.service.js";

/** The uploads whose numbers are read after the upload returns. */
const READ_LATER: ReadonlySet<StudioAssetEntity["source"]> = new Set([
  "project_cover",
  "studio_avatar",
  "conversation_avatar",
]);

/**
 * Whether an upload's media numbers are read while it is being finished.
 * @param source - What the grant says the upload is, or null when it says
 *   nothing (a canvas upload).
 * @returns False for a project cover or a studio or Agent avatar, true for the rest.
 */
export function readsMediaAtFinish(
  source: StudioAssetEntity["source"] | null,
): boolean {
  return source === null || !READ_LATER.has(source);
}

/**
 * Whether an upload with a purpose may be of this type.
 *
 * A cover or an avatar can only ever be pointed at a picture, so a purpose is
 * taken for a picture alone — which is also what deferring its read rests on.
 * @param contentType - The type the ticket names, or the stored bytes read as.
 * @returns True for a picture.
 */
export function purposeAccepts(contentType: string): boolean {
  return detectAssetKind(contentType) === "image";
}

/**
 * Whether what the stored bytes read as may be registered under this source.
 *
 * The ticket's type is a claim; this is the one the edge read off the bytes.
 * An upload with a purpose is held to a picture here too, so one whose bytes
 * turn out to be a film is refused rather than filed without its numbers.
 * @param source - What the grant says the upload is.
 * @param contentType - What the stored bytes read as.
 * @returns False only for an upload with a purpose whose bytes are no picture.
 */
export function storedTypeAccepted(
  source: StudioAssetEntity["source"] | null,
  contentType: string,
): boolean {
  return readsMediaAtFinish(source) || purposeAccepts(contentType);
}
