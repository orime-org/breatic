// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * A canvas image, video or audio node saved before annotations existed gets its empty thread map
 * on load (inner#2222 design §3.1). The canvas creates the map with every new media node; a node
 * without one would have two people writing its first thread each create one, and the merge would
 * keep one of them (#1880). Until this has run the page reads such a node as having no threads.
 */

import * as Y from "yjs";

import { env } from "@breatic/core";
import { CANVAS_NODES_KEY, MEDIA_ANNOTATION_THREADS_KEY, isMediaAnnotationNodeType } from "@breatic/shared";

import type { ConversionOnLoad } from "@collab/services/legacy-table-conversion.js";

/** The transaction origin of the seeding. */
export const MEDIA_ANNOTATION_SEED_ORIGIN = "media-annotation-seed";

/**
 * The lock key for one document's seeding.
 * @param documentName - The document's full name.
 * @returns The key.
 * @throws {never} Never.
 */
function seedLockKey(documentName: string): string {
  return `${env.ENV}:collab:lock:media-annotation-seed:${documentName}`;
}

/**
 * The data maps of the media nodes that have no thread map.
 * @param doc - A canvas document.
 * @returns Their data maps.
 * @throws {never} Never.
 */
function unseeded(doc: Y.Doc): Y.Map<unknown>[] {
  const out: Y.Map<unknown>[] = [];
  doc.getMap(CANVAS_NODES_KEY).forEach((node) => {
    if (!(node instanceof Y.Map)) return;
    const type = node.get("type");
    if (typeof type !== "string" || !isMediaAnnotationNodeType(type)) return;
    const data = node.get("data");
    if (data instanceof Y.Map && !(data.get(MEDIA_ANNOTATION_THREADS_KEY) instanceof Y.Map)) out.push(data);
  });
  return out;
}

/**
 * Gives every media node of a loaded canvas document its thread map, unless another instance is doing it.
 * @param load - The document and what the seeding needs.
 * @returns How many nodes this instance gave a map.
 * @throws {Error} Whatever taking the lock or reading the stored document throws.
 */
export async function seedMediaAnnotationThreadsOnLoad(load: ConversionOnLoad): Promise<number> {
  if (unseeded(load.document).length === 0) return 0;
  if (!(await load.takeLock(seedLockKey(load.documentName)))) return 0;
  const stored = await load.readStored();
  if (stored !== null) Y.applyUpdate(load.document, stored, MEDIA_ANNOTATION_SEED_ORIGIN);
  const found = unseeded(load.document);
  if (found.length === 0) return 0;
  load.document.transact(() => {
    for (const data of found) data.set(MEDIA_ANNOTATION_THREADS_KEY, new Y.Map<unknown>());
  }, MEDIA_ANNOTATION_SEED_ORIGIN);
  return found.length;
}
