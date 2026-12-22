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
import { CANVAS_NODES_KEY, NODE_MEDIA_KEYS, nodeMediaEntries, type AssetMediaEvent, type AssetMediaFacts, type NodeResultCell } from "@breatic/shared";

/** Every node field such a write can change. */
const FILLED_KEYS: ReadonlySet<string | null> = new Set([...NODE_MEDIA_KEYS, "results"]);

/**
 * Fill what a read found into every node, and every result cell, that holds the file and lacks it.
 * @param doc - The canvas document, inside the writer's transaction.
 * @param event - The file's address and what the read found.
 * @param event.content - The address.
 * @param event.media - What the read found.
 */
export function fillAssetMedia(doc: Y.Doc, { content, media }: Pick<AssetMediaEvent, "content" | "media">): void {
  const fields = nodeMediaEntries({ ...media, mimeType: null, size: null }).filter(([, value]) => value !== null);
  const facts = Object.entries(media).filter(([, value]) => value !== null) as Array<[keyof AssetMediaFacts, string | number]>;
  doc.getMap(CANVAS_NODES_KEY).forEach((node) => {
    const data = node instanceof Y.Map ? node.get("data") : undefined;
    if (!(data instanceof Y.Map)) return;
    if (data.get("content") === content) {
      for (const [key, value] of fields) if ((data.get(key) ?? null) === null) data.set(key, value);
    }
    const cells = data.get("results") as NodeResultCell[] | undefined;
    const filled = cells?.map((cell) => {
      if (cell.status !== "done" || cell.result.content !== content) return cell;
      const missing = facts.filter(([fact]) => (cell.result[fact] ?? null) === null);
      return missing.length === 0 ? cell : { ...cell, result: { ...cell.result, ...Object.fromEntries(missing) } };
    });
    if (filled?.some((cell, at) => cell !== cells?.[at])) data.set("results", filled);
  });
}

/**
 * Whether a transaction did only what {@link fillAssetMedia} does. Told by
 * what it changed, not by who made it, so an instance the update was relayed
 * to knows it too; whatever else writes one of these fields on a node also
 * writes the content they describe.
 * @param transaction - The transaction, once applied.
 * @returns True when it changed only these fields of canvas nodes.
 */
export function isAssetMediaFill(transaction: Y.Transaction): boolean {
  const nodes = transaction.doc.share.get(CANVAS_NODES_KEY);
  if (nodes === undefined || transaction.changed.size === 0) return false;
  return [...transaction.changed].every(([type, keys]) =>
    type.parent?.parent === nodes && [...keys].every((key) => FILLED_KEYS.has(key)));
}
