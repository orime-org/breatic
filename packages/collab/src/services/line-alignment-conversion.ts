// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Bringing a document's stored line alignments to the form that follows each
 * line's own direction (inner#2466), when collab loads the document.
 *
 * `right` used to name a side of the screen and now names the side a line ends
 * at, which for a right-to-left line is the left edge. So such a line stored
 * `right` becomes `left`, the side it starts at, and stays where the user put
 * it. Only `right` moves: `left` is also what a line that was never aligned
 * holds, and it always stood at the line's own start.
 *
 * The document then carries a mark, set in the same transaction, because a
 * `right` written after it means the new thing. The lock and the second read
 * of the stored document work as in `legacy-table-conversion.ts`.
 */

import * as Y from "yjs";

import { env } from "@breatic/core";
import { documentBodyFragment, documentFormat, firstStrongDirection } from "@breatic/shared";

import { hasLegacyTable, type ConversionOnLoad } from "@collab/services/legacy-table-conversion.js";

/** The transaction origin of a conversion, so a debugger can see who wrote it. */
const LINE_ALIGNMENT_CONVERSION_ORIGIN = "line-alignment-migrate";

/** The mark in {@link documentFormat} of a document that needs no conversion. */
const MARK = "lineAlignment";

/** The nodes that carry an alignment and hold a line of words. */
const LINES: ReadonlySet<string> = new Set(["paragraph", "heading", "bulletListItem", "numberedListItem", "checkListItem"]);

/**
 * The words of a line, without its formulas and other inline nodes.
 * @param line - The line's element.
 * @returns The words.
 */
function wordsOf(line: Y.XmlElement): string {
  return line
    .toArray()
    .filter((child): child is Y.XmlText => child instanceof Y.XmlText)
    .flatMap((text) => (text.toDelta() as { insert: unknown }[]).map(({ insert }) => (typeof insert === "string" ? insert : "")))
    .join("");
}

/**
 * Whether a node is a right-to-left line stored at the right.
 * @param node - A node of the body.
 * @returns True when its alignment has to move.
 */
function hasToMove(node: unknown): node is Y.XmlElement {
  return node instanceof Y.XmlElement
    && LINES.has(node.nodeName)
    && node.getAttribute("textAlignment") === "right"
    && firstStrongDirection(wordsOf(node)) === "rtl";
}

/**
 * Converts a loaded document's stored alignments, unless it is marked or
 * another instance is doing it. A document whose stored tables are still to be
 * converted waits for the load that converts them: their cells hold the
 * alignment of lines this would otherwise pass over and mark as done.
 * @param load - The document and what the conversion needs.
 * @returns How many lines changed.
 * @throws {Error} Whatever taking the lock or reading the stored document
 *   throws.
 */
export async function convertStoredAlignmentsOnLoad(load: ConversionOnLoad): Promise<number> {
  const doc = load.document;
  /**
   * Whether there is nothing to do to the document now.
   * @returns True when it is marked, or waits for its tables.
   */
  const settled = (): boolean => documentFormat(doc).get(MARK) === true || hasLegacyTable(doc);
  if (settled()) return 0;
  if (!(await load.takeLock(`${env.ENV}:collab:lock:line-alignment-migrate:${load.documentName}`))) return 0;
  const stored = await load.readStored();
  if (stored !== null) Y.applyUpdate(doc, stored, LINE_ALIGNMENT_CONVERSION_ORIGIN);
  if (settled()) return 0;
  const lines = [...documentBodyFragment(doc).createTreeWalker(hasToMove)] as Y.XmlElement[];
  doc.transact(() => {
    for (const line of lines) line.setAttribute("textAlignment", "left");
    documentFormat(doc).set(MARK, true);
  }, LINE_ALIGNMENT_CONVERSION_ORIGIN);
  return lines.length;
}
