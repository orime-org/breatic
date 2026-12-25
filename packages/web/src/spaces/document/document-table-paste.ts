// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Pasted HTML tables made even before BlockNote reads them (inner#1126 A16).
 *
 * A browser draws a table whose grid does not add up — a rowspan running past
 * the last row, a row with fewer cells than the others — and the clipboard
 * keeps it as written. Read as written, a short row would stay short in the
 * document: the table plugin's repairs that add cells are held back
 * (`holdTableRepairs` in `document-table-nodes.tsx`), so it would show
 * placeholder cells until a command on the table evens it.
 *
 * Here every rowspan is cut to the rows below it and every row is filled at
 * its end to the widest row, the shape the user saw on the page; a table
 * holding no cell at all goes, since ProseMirror builds no table from it. The
 * paste and the drop both do it while the HTML is made ready to read
 * (`document-paste-read.ts`).
 */

/**
 * Evens one table's grid, in place; a table holding no cell has no grid and
 * goes, since no table can be built from it. A caption becomes the first row:
 * the parser reads it as one, and fills that row up from the left.
 * @param table - The table.
 * @returns Whether anything changed.
 */
function evenTable(table: HTMLTableElement): boolean {
  let changed = false;
  const { caption } = table;
  if (caption !== null) {
    if (caption.hasChildNodes()) table.insertRow(0).insertCell().append(...Array.from(caption.childNodes));
    caption.remove();
    changed = true;
  }
  const rows = Array.from(table.rows);
  if (rows.every((row) => row.cells.length === 0)) {
    table.remove();
    return true;
  }
  const taken: Set<number>[] = rows.map(() => new Set());
  rows.forEach((row, r) => {
    let col = 0;
    for (const cell of Array.from(row.cells)) {
      while (taken[r]!.has(col)) col += 1;
      const span = Math.min(Math.max(cell.rowSpan, 1), rows.length - r);
      if (cell.rowSpan > span) {
        cell.rowSpan = span;
        changed = true;
      }
      const width = Math.max(cell.colSpan, 1);
      for (let down = 0; down < span; down += 1) {
        for (let across = 0; across < width; across += 1) taken[r + down]!.add(col + across);
      }
      col += width;
    }
  });
  const widest = Math.max(0, ...taken.map((cols) => cols.size));
  rows.forEach((row, r) => {
    for (let missing = widest - taken[r]!.size; missing > 0; missing -= 1) {
      row.insertCell();
      changed = true;
    }
  });
  return changed;
}

/**
 * Evens every table under a root, in place.
 * @param root - Where the tables are.
 * @returns Whether anything changed.
 */
export function evenTables(root: Element): boolean {
  let changed = false;
  for (const table of Array.from(root.querySelectorAll('table'))) {
    if (evenTable(table)) changed = true;
  }
  return changed;
}

/**
 * Evens the tables in HTML before a reader parses their blocks.
 * @param html - The pasted HTML.
 * @returns The evened HTML, unchanged when its tables were already even.
 */
export function evenPastedTables(html: string): string {
  if (!/<table\b/i.test(html)) return html;
  const body = new DOMParser().parseFromString(html, 'text/html').body;
  return evenTables(body) ? body.innerHTML : html;
}
