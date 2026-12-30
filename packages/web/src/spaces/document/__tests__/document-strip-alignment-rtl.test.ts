// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * inner#2466: on a page laid out right to left every strip stands right of
 * what it stands for, as far out as it stands to the left on other pages.
 * The placement's options are run through floating-ui itself, so what counts
 * is where the strip ends up, not how the options get it there.
 */

import { afterEach, describe, expect, it } from 'vitest';
import { computePosition } from '@floating-ui/react';

import { COLUMN_DIVIDER_ZONE, COLUMN_GAP } from '@web/spaces/document/document-column-geometry';
import { STRIP_OUTSET, STRIP_SIZE, stripPlacement, TABLE_STRIP_OUTSET } from '@web/spaces/document/document-strip-alignment';
import { COLUMN_RESIZE_ZONE } from '@web/spaces/document/document-table-nodes';
import { layOutRightToLeft, standAt } from '@web/spaces/document/__tests__/rtl-fixtures';

afterEach(() => {
  document.body.innerHTML = '';
});

/**
 * Draws a body whose blocks run from 100 to 700, holding some elements.
 * @param inside - What its block group holds.
 * @param edges - The left and right edge of the element with each id.
 * @returns The body.
 */
function draw(inside: string, edges: Record<string, readonly [left: number, right: number]>): HTMLElement {
  const body = document.createElement('div');
  body.innerHTML = `<div id="group" class="bn-block-group">${inside}</div>`;
  document.body.append(body);
  for (const [id, [left, right]] of Object.entries({ group: [100, 700] as const, ...edges })) {
    standAt(body.querySelector(`#${id}`)!, [left, 50, right - left, 40]);
  }
  return body;
}

/**
 * Where a block's strip is put across the page.
 * @param body - The body.
 * @param id - The block's element.
 * @param beside - Where BlockNote's side menu asks for it on this page.
 * @returns The strip's left edge.
 */
async function stripOf(body: HTMLElement, id: string, beside: 'left-start' | 'right-start'): Promise<number> {
  const strip = document.createElement('div');
  document.body.append(strip);
  const options: { placement?: 'left-start' | 'right-start'; middleware: never[] } = stripPlacement(() => body).useFloatingOptions as never;
  const { x } = await computePosition(body.querySelector(`#${id}`)!, strip, {
    placement: beside,
    ...options,
    platform: {
      getElementRects: ({ reference }: { reference: Element }) => ({
        reference: reference.getBoundingClientRect(),
        floating: { x: 0, y: 0, width: STRIP_SIZE, height: STRIP_SIZE },
      }),
      getDimensions: () => ({ width: STRIP_SIZE, height: STRIP_SIZE }),
      getClippingRect: () => new DOMRect(0, 0, 2000, 2000),
      isRTL: () => beside === 'right-start',
    } as never,
  });
  return x;
}

/** A one-row table in its scroll frame, a block in its first and in its second cell. */
const TABLE =
  '<div id="table" data-node-type="docTable"><div id="frame" data-radix-scroll-area-viewport><table><tbody id="tbody"><tr>' +
  '<td id="first"><div id="inFirst"></div></td><td id="second"><div id="inSecond"></div></td></tr></tbody></table></div></div>';

/** Two columns, a block in each, a table in the second. */
const COLUMNS =
  '<div class="doc-columns"><div class="doc-columns-row"><div class="doc-column" id="one"><div id="inOne"></div></div>' +
  '<div class="doc-column" id="two"><div id="inTwo"></div><div id="table" data-node-type="docTable"></div></div></div></div>';

describe('where a strip stands on a page laid out right to left', () => {
  it.each([
    ['a block of the body', '<div id="block"></div>', { block: [100, 700] }, 'block', 700 + STRIP_OUTSET],
    ['a nested block, indented from the right', '<div id="block"></div>', { block: [100, 652] }, 'block', 700 + STRIP_OUTSET],
    ['a table', TABLE, { table: [100, 700] }, 'table', 700 + TABLE_STRIP_OUTSET],
    ['a block in a table’s first column', TABLE, { table: [100, 700], frame: [100, 700], tbody: [300, 700], first: [500, 700], inFirst: [510, 610] }, 'inFirst', 700 + STRIP_OUTSET],
    ['a block in its second column, left of the first', TABLE, { table: [100, 700], frame: [100, 700], tbody: [300, 700], second: [300, 500], inSecond: [310, 490] }, 'inSecond', 500 + COLUMN_RESIZE_ZONE + 1],
    ['a block in a cell scrolled partly out behind the frame’s right line', TABLE, { table: [100, 700], frame: [100, 700], tbody: [350, 950], second: [550, 750], inSecond: [560, 740] }, 'inSecond', 700 + STRIP_OUTSET],
    ['a block in the first of two columns', COLUMNS, { one: [436, 700], inOne: [436, 700] }, 'inOne', 700 + COLUMN_GAP / 2 - COLUMN_DIVIDER_ZONE - STRIP_SIZE],
    ['a block in the second, in the gap right of it', COLUMNS, { two: [100, 364], inTwo: [100, 364] }, 'inTwo', 364 + COLUMN_GAP / 2 - COLUMN_DIVIDER_ZONE - STRIP_SIZE],
    ['a table in the second, across the divider', COLUMNS, { two: [100, 364], table: [100, 364] }, 'table', 364 + COLUMN_GAP / 2 + COLUMN_DIVIDER_ZONE],
  ] as const)('%s', async (_what, inside, edges, id, left) => {
    layOutRightToLeft();

    expect(await stripOf(draw(inside, edges as never), id, 'right-start')).toBe(left);
  });
});

describe('where the same strips stand on a page laid out left to right', () => {
  it.each([
    ['a block of the body', '<div id="block"></div>', { block: [100, 700] }, 'block', 100 - STRIP_OUTSET],
    ['a table', TABLE, { table: [100, 700] }, 'table', 100 - TABLE_STRIP_OUTSET],
    ['a block in the second of two columns', COLUMNS, { two: [436, 700], inTwo: [436, 700] }, 'inTwo', 436 - COLUMN_GAP / 2 + COLUMN_DIVIDER_ZONE + STRIP_SIZE],
  ] as const)('%s', async (_what, inside, edges, id, right) => {
    expect((await stripOf(draw(inside, edges as never), id, 'left-start')) + STRIP_SIZE).toBe(right);
  });
});
