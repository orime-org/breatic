// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Putting a late media read on the canvas nodes holding the file (inner#2379).
 *
 * Nodes are found by the file's address, not by the task that brought it in:
 * a copied node, or one pasted into another Space, belongs to no task. Only
 * what a node lacks is written, so an event that comes again, or comes after
 * the node took other content, changes nothing, and it is written into nodes
 * that are there, so a deleted Space's document, which loads empty, takes
 * nothing.
 */

import * as Y from "yjs";
import { CANVAS_NODES_KEY, missingNodeMedia, type AssetMediaEvent } from "@breatic/shared";

/** The key a transaction carries in its `meta` when all it writes is a late read. */
const FILL_MARK = Symbol("asset-media-fill");

/**
 * Fill what a read found into every node that names the file, wherever in its data it keeps the file's media fields.
 * @param doc - The canvas document, inside the writer's transaction.
 * @param event - The file's address and what the read found.
 * @param event.content - The address.
 * @param event.media - What the read found.
 */
export function fillAssetMedia(doc: Y.Doc, { content, media }: Pick<AssetMediaEvent, "content" | "media">): void {
  const read = { ...media, mimeType: null, size: null };
  doc.getMap(CANVAS_NODES_KEY).forEach((node) => {
    const data = node instanceof Y.Map ? node.get("data") : undefined;
    if (!(data instanceof Y.Map)) return;
    for (const [key, value] of missingNodeMedia(Object.fromEntries(data.entries()), (address) => (address === content ? read : undefined))) data.set(key, value);
  });
}

/**
 * Mark the open transaction as writing late reads and nothing else, so that it does not count as an edit.
 * @param doc - The document, inside the writer's transaction.
 */
export function markAssetMediaFill(doc: Y.Doc): void {
  doc.transact((transaction) => transaction.meta.set(FILL_MARK, true));
}

/**
 * Whether a transaction wrote late reads and nothing else.
 * @param transaction - The transaction, once applied.
 * @returns True when {@link markAssetMediaFill} marked it.
 */
export function isAssetMediaFill(transaction: Y.Transaction): boolean {
  return transaction.meta.has(FILL_MARK);
}
