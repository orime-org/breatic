// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * #113 A2: the strip stands on the middle of the row's FIRST line.
 *
 * The geometry is a browser's to produce, so what is pinned here is the
 * arithmetic on top of it — with the numbers taken from a real browser on
 * 2026-09-17, so a change to either side of the subtraction turns this red.
 * The measurements themselves are in
 * `engineering/demo/2026-09-17-strip-box.probe.spec.ts`.
 */

import { describe, it, expect, vi } from 'vitest';

import type { MiddlewareState } from '@floating-ui/react';

import {
  firstLineOf,
  STRIP_OUTSET,
  stripPlacement,
  stripOffsetFromRowTop,
  TABLE_STRIP_OUTSET,
  tableStripLeft,
} from '@web/spaces/document/document-strip-alignment';
import { COLUMN_RESIZE_ZONE } from '@web/spaces/document/document-table-nodes';

/** The strip's measured height: one 24px handle in a flex wrapper. */
const STRIP = 24;

describe('where the strip stands', () => {
  it('centres on the first line of a level-one heading', () => {
    // Measured: container top 96, first line 96 → 125.19 (29px of text).
    expect(
      stripOffsetFromRowTop({ top: 96, height: 29 }, 96, STRIP),
    ).toBeCloseTo(96 + 14.5 - 12 - 96, 5);
  });

  it('counts the space above a block, which is not the carrier’s', () => {
    // Measured on a level-two heading: the carrier lands on the container's
    // top edge at 173.69 while the words start at 207.69, 34px below, because
    // the space above the block is a margin on the content element.
    const offset = stripOffsetFromRowTop(
      { top: 207.69, height: 24 },
      173.69,
      STRIP,
    );
    expect(offset).toBeCloseTo(207.69 + 12 - 12 - 173.69, 2);
    // And it is that gap that the user saw as the strip standing too high:
    // without it the strip would be a whole heading's margin above the words.
    expect(offset).toBeGreaterThan(30);
  });

  it('takes the first line of a wrapped row, not the middle of the row', () => {
    // Measured: a paragraph wrapping onto three lines of 19px text at 22.5px
    // pitch. The first line's box is the one that decides.
    const firstLine = { top: 482, height: 19 };
    const wholeRow = { top: 482, height: 19 + 22.5 * 2 };
    expect(stripOffsetFromRowTop(firstLine, 482, STRIP)).toBeLessThan(
      stripOffsetFromRowTop(wholeRow, 482, STRIP),
    );
    expect(stripOffsetFromRowTop(firstLine, 482, STRIP)).toBeCloseTo(
      482 + 9.5 - 12 - 482,
      5,
    );
  });

  it('leaves a row with nothing to measure where it was placed', () => {
    expect(stripOffsetFromRowTop(undefined, 400, STRIP)).toBe(0);
    // A collapsed line reports a box of no height; centring on it would lift
    // the strip by half its own.
    expect(stripOffsetFromRowTop({ top: 400, height: 0 }, 400, STRIP)).toBe(0);
  });

  it('replaces the library’s table of per-type offsets', () => {
    // The table is 39 / 27 / 18.5 for headings against a 30px strip — see the
    // module's own comment. The one middleware left moves the carrier
    // sideways only, so it stays on the container's top edge for the strip to
    // measure from.
    const { middleware } = stripPlacement(() => undefined).useFloatingOptions;
    expect(middleware.map((m) => m.name)).toEqual(['bodyEdge']);
  });
});

/**
 * Runs the placement's middleware for a carrier floating-ui put at `x`
 * against a row container whose viewport left edge is `rowLeft`.
 * @param bodyLeft - The left edge of the body's root block group.
 * @param rowLeft - The row container's left edge.
 * @param x - Where floating-ui placed the carrier.
 * @returns The middleware's whole result, so a y it should not set shows up.
 */
async function placeAt(bodyLeft: number, rowLeft: number, x: number): Promise<unknown> {
  const body = document.createElement('div');
  const root = document.createElement('div');
  root.className = 'bn-block-group';
  body.appendChild(root);
  root.getBoundingClientRect = (): DOMRect => ({ left: bodyLeft }) as DOMRect;
  const [edge] = stripPlacement(() => body).useFloatingOptions.middleware;
  // floating-ui's own `rects` are in the carrier's offset-parent coordinates,
  // so they are set apart from the viewport here: only the reference
  // element's viewport box may be compared with the body's.
  const reference = { getBoundingClientRect: (): DOMRect => ({ left: rowLeft }) as DOMRect };
  const state = {
    x,
    rects: { reference: { x: rowLeft - 300 }, floating: { width: 24 } },
    elements: { reference },
  } as unknown as MiddlewareState;
  const result = await edge.fn(state);
  return result;
}

describe('the strip stands 12px out from the body\'s left edge (#1097 A13, inner#1126)', () => {
  it('puts a nested row\'s carrier where a top-level row\'s goes', async () => {
    // Body at 400, row indented to 448 (two levels), strip 24 wide: the
    // library's left-start put the carrier at 424.
    expect(await placeAt(400, 448, 424)).toEqual({ x: 364 });
  });

  it('moves a top-level row\'s carrier 12px out', async () => {
    expect(await placeAt(400, 400, 376)).toEqual({ x: 364 });
  });

  it.each([['a block', undefined], ['a table', 'docTable']])('measures %s from the lines, not from what a refused composition is written in ahead of them (inner#2487)', async (_what, nodeType) => {
    const body = document.createElement('div');
    body.innerHTML = '<span data-composition-spot=""></span><div class="bn-block-group"></div>';
    body.lastElementChild!.getBoundingClientRect = (): DOMRect => ({ left: 400 }) as DOMRect;
    const block = document.createElement('div');
    if (nodeType !== undefined) block.setAttribute('data-node-type', nodeType);
    const [edge] = stripPlacement(() => body).useFloatingOptions.middleware;
    const reference = { getBoundingClientRect: (): DOMRect => ({ left: 400 }) as DOMRect, contextElement: block };
    const state = { x: 376, rects: { reference: { x: 100 }, floating: { width: STRIP } }, elements: { reference } } as unknown as MiddlewareState;
    expect(await edge.fn(state)).toEqual({ x: 400 - (nodeType === undefined ? STRIP_OUTSET : TABLE_STRIP_OUTSET) - STRIP });
    expect(tableStripLeft(body)).toBe(400 - TABLE_STRIP_OUTSET - STRIP);
  });

  it('leaves the carrier alone while there is no body to measure', async () => {
    const [edge] = stripPlacement(() => undefined).useFloatingOptions.middleware;
    const state = { x: 424, rects: { reference: { x: 448 } } } as unknown as MiddlewareState;
    expect((await edge.fn(state)).x).toBeUndefined();
  });
});

describe('the first line of a table (inner#1278)', () => {
  it('is the first line of the first cell, so a tall first row keeps the strip at the table\'s top', () => {
    // Measured 2026-10-06 (`engineering/demo/2026-10-06-1278-table-handle-probe.spec.ts`):
    // a first row 283px tall, its cells' words starting 8px below the table's
    // top line. Centring on the row put the strip 142px down.
    const block = document.createElement('div');
    block.setAttribute('data-content-type', 'table');
    block.innerHTML =
      '<div class="doc-table-scroller"><table><tbody><tr><td><p>a</p></td><td><p>b</p></td></tr></tbody></table></div>';
    block.querySelector('tr')!.getBoundingClientRect = (): DOMRect => new DOMRect(0, 100, 240, 283);
    const line = new DOMRect(8, 108, 40, 19);
    const ranged: Node[] = [];
    const spy = vi.spyOn(document, 'createRange').mockReturnValue({
      selectNodeContents: (node: Node) => ranged.push(node),
      getClientRects: () => [line],
    } as unknown as Range);

    expect(firstLineOf(block)).toBe(line);
    expect(ranged).toEqual([block.querySelector('td p')]);
    spy.mockRestore();
  });
});

describe('the first line of a media block (inner#1127)', () => {
  it('is one line of body text at the media\'s top edge, so a tall picture keeps the strip at its top', () => {
    const block = document.createElement('div');
    block.setAttribute('data-content-type', 'image');
    block.style.lineHeight = '22.5px';
    block.innerHTML = '<div><div data-media-frame=""><img></div></div>';
    block.querySelector('[data-media-frame]')!.getBoundingClientRect = (): DOMRect =>
      new DOMRect(100, 200, 400, 300);
    document.body.appendChild(block);

    const line = firstLineOf(block);

    expect(line?.top).toBe(200);
    expect(line?.height).toBe(22.5);
    block.remove();
  });
});

/**
 * Places the strip of a block in a cell.
 * @param cellLeft - The cell's left line.
 * @param tableLeft - The table body's left line.
 * @param frameLeft - The left edge of the table's scroll frame.
 * @returns What the placement hands back.
 */
async function placeInCell(cellLeft: number, tableLeft: number, frameLeft = tableLeft): Promise<{ x?: number }> {
  const body = document.createElement('div');
  const root = document.createElement('div');
  root.className = 'bn-block-group';
  body.appendChild(root);
  root.getBoundingClientRect = (): DOMRect => ({ left: 300 }) as DOMRect;
  const frame = document.createElement('div');
  frame.setAttribute('data-radix-scroll-area-viewport', '');
  frame.getBoundingClientRect = (): DOMRect => ({ left: frameLeft }) as DOMRect;
  const tbody = document.createElement('tbody');
  frame.appendChild(tbody);
  tbody.getBoundingClientRect = (): DOMRect => ({ left: tableLeft }) as DOMRect;
  const tr = document.createElement('tr');
  const cell = document.createElement('td');
  cell.getBoundingClientRect = (): DOMRect => ({ left: cellLeft }) as DOMRect;
  const block = document.createElement('div');
  tbody.appendChild(tr);
  tr.appendChild(cell);
  cell.appendChild(block);
  const [edge] = stripPlacement(() => body).useFloatingOptions.middleware;
  // A block nested once in the cell, 80px in; a 24px carrier left-start beside it.
  const reference = { getBoundingClientRect: (): DOMRect => ({ left: cellLeft + 80 }) as DOMRect, contextElement: block };
  const state = {
    x: cellLeft + 80 - STRIP,
    rects: { reference: { x: 0 }, floating: { width: STRIP } },
    elements: { reference },
  } as unknown as MiddlewareState;
  return edge.fn(state);
}

describe('a block in a table cell has its strip outside the cell\'s left line (inner#1619 T13)', () => {
  it('puts the strip in the cell to the left, clear of the line\'s column-resize zone, whatever the block\'s nesting', async () => {
    expect(await placeInCell(600, 400)).toEqual({ x: 600 - COLUMN_RESIZE_ZONE - 1 - STRIP });
  });

  it('puts the strip where every other block\'s goes in the first column, 12px out from the table\'s left line (user 2026-10-21)', async () => {
    expect(await placeInCell(400, 400)).toEqual({ x: 400 - STRIP_OUTSET - STRIP });
  });

  it('takes a cell scrolled partly out of the frame for the first column, its strip outside the frame', async () => {
    expect(await placeInCell(350, 250, 400)).toEqual({ x: 400 - STRIP_OUTSET - STRIP });
  });
});

describe('a table\'s own strip stands out past a first-column block\'s (inner#1619 T13)', () => {
  it('moves the table\'s carrier one strip and a gap further out than other blocks\'', async () => {
    const body = document.createElement('div');
    const root = document.createElement('div');
    root.className = 'bn-block-group';
    root.className = 'bn-block-group';
    body.appendChild(root);
    root.getBoundingClientRect = (): DOMRect => ({ left: 400 }) as DOMRect;
    const table = document.createElement('div');
    table.setAttribute('data-node-type', 'docTable');
    const [edge] = stripPlacement(() => body).useFloatingOptions.middleware;
    const reference = { getBoundingClientRect: (): DOMRect => ({ left: 400 }) as DOMRect, contextElement: table };
    const state = { x: 376, rects: { reference: { x: 100 }, floating: { width: STRIP } }, elements: { reference } } as unknown as MiddlewareState;

    expect(await edge.fn(state)).toEqual({ x: 400 - TABLE_STRIP_OUTSET - STRIP });
  });
});

