// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * inner#2466: bringing a cell of a wide table into view in a frame laid out
 * right to left. A cell too wide for the frame is shown from where its words
 * start, its right edge; any other comes just inside the side it is past.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';

import { revealInTable } from '@web/spaces/document/document-table-reveal';
import { layOutRightToLeft, standAt } from '@web/spaces/document/__tests__/rtl-fixtures';

/** How wide the frame's "more to scroll" edges are in these cases. */
const EDGE = 12;

afterEach(() => {
  document.body.innerHTML = '';
});

/**
 * Brings a cell into view in a frame from 100 to 500, 100 from its start.
 * @param page - Which way the page is laid out.
 * @param left - The cell's left edge.
 * @param right - The cell's right edge.
 * @returns Where the cell stands then.
 */
function reveal(page: 'ltr' | 'rtl', left: number, right: number): [left: number, right: number] {
  if (page === 'rtl') layOutRightToLeft();
  document.body.innerHTML =
    '<div class="doc-table-frame"><div data-radix-scroll-area-viewport><table><tbody><tr><td><span></span></td></tr></tbody></table></div>' +
    '<span class="doc-table-overflow-edge"></span></div>';
  const viewport = document.querySelector<HTMLElement>('[data-radix-scroll-area-viewport]')!;
  const start = page === 'rtl' ? -100 : 100;
  viewport.scrollLeft = start;
  standAt(viewport, [100, 0, 400, 10]);
  standAt(document.querySelector('td')!, [left, 0, right - left, 10]);
  Object.defineProperty(document.querySelector('.doc-table-overflow-edge')!, 'offsetWidth', { value: EDGE });
  const scrollTo = vi.fn<(to: ScrollToOptions) => void>();
  viewport.scrollTo = scrollTo as unknown as typeof viewport.scrollTo;

  revealInTable(document.querySelector('span')!);

  const by = (scrollTo.mock.calls[0]?.[0].left ?? start) - start;
  return [left - by, right - by];
}

describe('a cell of a wide table brought into view', () => {
  it.each([
    ['rtl', 'past the left side comes just inside it', [40, 140], [100 + EDGE, 200 + EDGE]],
    ['rtl', 'past the right side comes just inside it', [450, 560], [390 - EDGE, 500 - EDGE]],
    ['rtl', 'in view stays', [200, 300], [200, 300]],
    ['rtl', 'wider than the frame and past its left side shows from its right edge', [-400, 150], [-50 - EDGE, 500 - EDGE]],
    ['rtl', 'wider than the frame and past its right side shows from its right edge', [450, 1000], [-50 - EDGE, 500 - EDGE]],
    ['rtl', 'wider than the frame and out at both sides shows from its right edge', [50, 600], [-50 - EDGE, 500 - EDGE]],
    ['ltr', 'past the left side comes just inside it', [40, 140], [100 + EDGE, 200 + EDGE]],
    ['ltr', 'past the right side comes just inside it', [450, 560], [390 - EDGE, 500 - EDGE]],
    ['ltr', 'wider than the frame and past its left side shows from its left edge', [-400, 150], [100 + EDGE, 650 + EDGE]],
    ['ltr', 'wider than the frame and out at both sides shows from its left edge', [50, 600], [100 + EDGE, 650 + EDGE]],
  ] as const)('%s: one %s', (page, _what, [left, right], shown) => {
    expect(reveal(page, left, right)).toEqual(shown);
  });
});
