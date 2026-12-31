// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Table cells stored with an id another cell has too get one of their own on load (inner#2487
 * design 4.6). Splitting a merged cell used to give every part the id of the whole, and undoing
 * the removal of one then finds another in its place and leaves it out. Until this has run the
 * editor reads such a table as before.
 */

import * as Y from "yjs";

import { env } from "@breatic/core";
import { documentBodyFragment, newId } from "@breatic/shared";

import { ON_LOAD_UPGRADE_ORIGIN } from "@collab/services/change-tracking.js";
import type { ConversionOnLoad } from "@collab/services/legacy-table-conversion.js";

/**
 * The table cells whose id one ahead of them has.
 * @param doc - A document Space's document.
 * @returns The cells.
 * @throws {never} Never.
 */
function repeatedCells(doc: Y.Doc): Y.XmlElement[] {
  const seen = new Set<string>();
  const cells = documentBodyFragment(doc).createTreeWalker((node) => node instanceof Y.XmlElement && (node.nodeName === "docTableCell" || node.nodeName === "docTableHeader"));
  return ([...cells] as Y.XmlElement[]).filter((cell) => {
    const id = cell.getAttribute("id");
    if (id === undefined) return false;
    const repeated = seen.has(id);
    seen.add(id);
    return repeated;
  });
}

/**
 * Gives every table cell of a loaded document an id of its own, unless another instance is doing it.
 * @param load - The document and what the upgrade needs.
 * @returns How many cells this instance gave a new id.
 * @throws {Error} Whatever taking the lock or reading the stored document throws.
 */
export async function renewRepeatedCellIdsOnLoad(load: ConversionOnLoad): Promise<number> {
  if (repeatedCells(load.document).length === 0) return 0;
  if (!(await load.takeLock(`${env.ENV}:collab:lock:table-cell-ids:${load.documentName}`))) return 0;
  const stored = await load.readStored();
  if (stored !== null) Y.applyUpdate(load.document, stored, ON_LOAD_UPGRADE_ORIGIN);
  const cells = repeatedCells(load.document);
  if (cells.length === 0) return 0;
  load.document.transact(() => {
    for (const cell of cells) cell.setAttribute("id", newId());
  }, ON_LOAD_UPGRADE_ORIGIN);
  return cells.length;
}
