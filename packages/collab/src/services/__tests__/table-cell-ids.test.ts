// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * inner#2487 design 4.6: every table cell has an id of its own. Splitting a merged cell once gave
 * each part the id of the whole; when collab loads such a document, the first keeps it and the
 * others get new ones, under a per-document lock, the way the other on-load upgrades do.
 */

import { describe, expect, it, vi } from "vitest";
import * as Y from "yjs";

import { documentBodyFragment } from "@breatic/shared";

import { ON_LOAD_UPGRADE_ORIGIN } from "@collab/services/change-tracking.js";
import { renewRepeatedCellIdsOnLoad } from "@collab/services/table-cell-ids.js";

vi.mock("@breatic/core", () => ({ env: { ENV: "test" } }));

const NAME = "project-p/document-s";

/**
 * An element with an id and children.
 * @param name - Its node name.
 * @param id - Its id, or none.
 * @param children - What it holds.
 * @returns The element.
 */
function element(name: string, id: string | undefined, children: Y.XmlElement[] = []): Y.XmlElement {
  const made = new Y.XmlElement(name);
  if (id !== undefined) made.setAttribute("id", id);
  made.insert(0, children);
  return made;
}

/**
 * A document holding a table, inside a column as deep as the body goes.
 * @param rows - Each row's cell ids; one ahead of a colon is a header.
 * @returns The document.
 */
function documentWith(...rows: string[][]): Y.Doc {
  const doc = new Y.Doc();
  const table = element("docTable", "t", rows.map((cells, row) => element("docTableRow", `r${row}`, cells.map((id) =>
    element(id.startsWith("h:") ? "docTableHeader" : "docTableCell", id.replace("h:", ""), [element("blockContainer", `${id}-words-${row}`)])))));
  documentBodyFragment(doc).insert(0, [element("blockGroup", undefined, [element("docColumnList", "l", [element("docColumn", "c", [table])])])]);
  return doc;
}

/**
 * The ids of a document's cells, row by row.
 * @param doc - The document.
 * @returns The ids.
 */
function cellIds(doc: Y.Doc): string[] {
  const walker = documentBodyFragment(doc).createTreeWalker((node) => node instanceof Y.XmlElement && /^docTable(Cell|Header)$/.test(node.nodeName));
  return [...walker].map((cell) => (cell as Y.XmlElement).getAttribute("id")!);
}

describe("giving stored table cells ids of their own on load", () => {
  it("leaves the first of those that share one, and gives the others new ones", async () => {
    const doc = documentWith(["h:a", "h:a", "b"], ["a", "c", "d"]);
    const origins: unknown[] = [];
    doc.on("afterTransaction", (tr: Y.Transaction) => origins.push(tr.origin));

    expect(await renewRepeatedCellIdsOnLoad({ documentName: NAME, document: doc, takeLock: async () => true, readStored: async () => null })).toBe(2);

    const ids = cellIds(doc);
    expect([ids[0], ids[2], ids[4], ids[5]]).toEqual(["a", "b", "c", "d"]);
    expect(new Set(ids).size).toBe(6);
    expect(origins).toEqual([ON_LOAD_UPGRADE_ORIGIN]);
  });

  it("takes no lock and writes nothing when every cell has its own", async () => {
    const doc = documentWith(["a", "b"], ["c", "d"]);
    const before = Y.encodeStateAsUpdate(doc);
    const takeLock = vi.fn(async () => true);
    expect(await renewRepeatedCellIdsOnLoad({ documentName: NAME, document: doc, takeLock, readStored: async () => null })).toBe(0);
    expect(takeLock).not.toHaveBeenCalled();
    expect(Y.encodeStateAsUpdate(doc)).toEqual(before);
  });

  it("leaves it to the instance holding the document's lock", async () => {
    const doc = documentWith(["a", "a"]);
    const takeLock = vi.fn(async (_key: string) => false);
    expect(await renewRepeatedCellIdsOnLoad({ documentName: NAME, document: doc, takeLock, readStored: async () => null })).toBe(0);
    expect(takeLock).toHaveBeenCalledWith(`test:collab:lock:table-cell-ids:${NAME}`);
    expect(cellIds(doc)).toEqual(["a", "a"]);
  });

  it("reads the stored document again under the lock and keeps the ids another instance gave", async () => {
    const doc = documentWith(["a", "a"]);
    const other = new Y.Doc();
    Y.applyUpdate(other, Y.encodeStateAsUpdate(doc));
    await renewRepeatedCellIdsOnLoad({ documentName: NAME, document: other, takeLock: async () => true, readStored: async () => null });
    expect(await renewRepeatedCellIdsOnLoad({ documentName: NAME, document: doc, takeLock: async () => true, readStored: async () => Y.encodeStateAsUpdate(other) })).toBe(0);
    expect(cellIds(doc)).toEqual(cellIds(other));
  });
});
