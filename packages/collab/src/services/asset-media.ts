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
import { CANVAS_NODES_KEY, type AssetMediaEvent, type AssetMediaFacts, type NodeResultCell } from "@breatic/shared";

/** Each fact, and the node field that holds it. */
const NODE_FIELDS = [
  ["coverUrl", "coverUrl"],
  ["width", "mediaWidth"],
  ["height", "mediaHeight"],
  ["duration", "duration"],
] as const satisfies ReadonlyArray<readonly [keyof AssetMediaFacts, string]>;

/** Every node field such a write can change. */
const FILLED_KEYS: ReadonlySet<string | null> = new Set([...NODE_FIELDS.map(([, key]) => key), "results"]);

/**
 * Fill what a read found into every node, and every result cell, that holds the file and lacks it.
 * @param doc - The canvas document, inside the writer's transaction.
 * @param event - The file's address and what the read found.
 */
export function fillAssetMedia(doc: Y.Doc, event: Pick<AssetMediaEvent, "content" | "media">): void {
  doc.getMap(CANVAS_NODES_KEY).forEach((node) => {
    const data = node instanceof Y.Map ? node.get("data") : undefined;
    if (!(data instanceof Y.Map)) return;
    if (data.get("content") === event.content) {
      for (const [fact, key] of NODE_FIELDS) {
        const value = event.media[fact];
        if (value !== null && (data.get(key) ?? null) === null) data.set(key, value);
      }
    }
    const cells = data.get("results") as NodeResultCell[] | undefined;
    if (cells?.some((cell) => lacks(cell, event))) {
      data.set("results", cells.map((cell) => (lacks(cell, event) ? { ...cell, result: { ...cell.result, ...missing(cell, event) } } : cell)));
    }
  });
}

/** A result cell that was delivered. */
type DoneCell = Extract<NodeResultCell, { status: "done" }>;

/**
 * The facts a cell holding the file has none of.
 * @param cell - The cell.
 * @param event - The file's address and what the read found.
 * @returns Those facts.
 */
function missing(cell: DoneCell, event: Pick<AssetMediaEvent, "media">): Partial<AssetMediaFacts> {
  return Object.fromEntries(NODE_FIELDS.flatMap(([fact]) =>
    event.media[fact] !== null && (cell.result[fact] ?? null) === null ? [[fact, event.media[fact]]] : []));
}

/**
 * Whether a cell holds the file and lacks something the read found.
 * @param cell - The cell.
 * @param event - The file's address and what the read found.
 * @returns True when there is something to fill.
 */
function lacks(cell: NodeResultCell, event: Pick<AssetMediaEvent, "content" | "media">): cell is DoneCell {
  return cell.status === "done" && cell.result.content === event.content && Object.keys(missing(cell, event)).length > 0;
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
