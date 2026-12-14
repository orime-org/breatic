// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Storing the upright copy a media container turned (inner#1367 §4.4): the
 * Cloudflare outbound handler `writeUpright` ends here. A platform whose
 * container writes the copy in parts reads its pixel size with
 * `uprightMetadata`.
 */

import { askedKey } from "@ingest/object-url.js";
import type { ObjectStore } from "@ingest/platform/types.js";
import { writeStreamedObject } from "@ingest/stored-object.js";
import { UPRIGHT_HEIGHT_HEADER, UPRIGHT_WIDTH_HEADER, type UprightWriteGrant } from "@ingest/upright-run.js";

/** The size of every part of an upright copy but the last. */
export const UPRIGHT_PART_SIZE = 8 * 1024 * 1024;

/**
 * A pixel size the container stated, as the object's metadata holds it.
 * @param stated - The header's value.
 * @returns The value, or null when it is not a positive integer.
 */
function pixelsStated(stated: string | null): string | null {
  return stated !== null && /^[1-9]\d{0,9}$/.test(stated) ? stated : null;
}

/**
 * The pixel size the container stated, as the stored copy's metadata holds it.
 * @param width - The stated width.
 * @param height - The stated height.
 * @returns `width` and `height`, each only when it is a positive integer.
 */
export function uprightMetadata(width: string | null, height: string | null): Record<string, string> {
  const w = pixelsStated(width);
  const h = pixelsStated(height);
  return { ...(w !== null && { width: w }), ...(h !== null && { height: h }) };
}

/**
 * Take the upright picture the container turned, and store it at the one key
 * this run was set up to write (inner#1367 §4.4).
 *
 * The pixel size the container measured goes onto the object, so a
 * re-delivery of the finish answers the copy's size from the object without
 * turning it again; it starts a run only to cut a preview that is missing.
 * @param request - The container's PUT.
 * @param store - The platform's object store.
 * @param grant - What the run may write.
 * @returns 200 once stored; 403 for another key; 413 over the ceiling.
 */
export async function storeUprightWrite(request: Request, store: ObjectStore, grant: UprightWriteGrant): Promise<Response> {
  if (request.method !== "PUT" || request.body === null) {
    return new Response("Not allowed", { status: 405 });
  }
  const asked = askedKey(request);
  if (asked !== grant.key) return new Response("Not this object", { status: 403 });

  const stored = await writeStreamedObject(store, grant.key, request.body, {
    contentType: grant.contentType,
    customMetadata: uprightMetadata(request.headers.get(UPRIGHT_WIDTH_HEADER), request.headers.get(UPRIGHT_HEIGHT_HEADER)),
    partSize: UPRIGHT_PART_SIZE,
    maxBytes: grant.maxBytes,
  });
  if (stored === "over_cap") return new Response("Too large", { status: 413 });
  return new Response(null, { status: 200 });
}
