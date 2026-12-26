// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { alongReading, readingExtent, runsRightToLeft } from '@web/lib/reading-direction';

/**
 * The element a wide table holding some words scrolls sideways in, if they
 * are in one (`DocumentTableScroller`).
 * @param target - The words, in the body.
 * @returns The table's sideways scroller, or null outside a table.
 */
export function tableViewportOf(target: Element): HTMLElement | null {
  return target.closest('.doc-table-frame')?.querySelector<HTMLElement>('[data-radix-scroll-area-viewport]') ?? null;
}

/**
 * Scrolls the wide table holding some words sideways just far enough to show
 * the cell they are in, clear of the frame's "more to scroll" edges. A table
 * wider than the column scrolls inside its own frame (`DocumentTableScroller`),
 * which scrolling the body up and down never moves. Computed against that
 * frame from the two rectangles, as `scrollTabToEdge` does; a cell wider than
 * the frame shows from its start.
 * @param target - The words, in the body.
 */
export function revealInTable(target: HTMLElement): void {
  const frame = target.closest('.doc-table-frame');
  const viewport = tableViewportOf(target);
  if (frame === null || viewport === null) return;
  const edge = frame.querySelector<HTMLElement>('.doc-table-overflow-edge')?.offsetWidth ?? 0;
  const cell = target.closest<HTMLElement>('td, th') ?? target;
  const rtl = runsRightToLeft(viewport);
  const box = readingExtent(viewport.getBoundingClientRect(), rtl);
  const at = readingExtent(cell.getBoundingClientRect(), rtl);
  const start = box.start + edge;
  const end = box.end - edge;
  const by = at.start < start ? at.start - start : Math.min(Math.max(at.end - end, 0), at.start - start);
  if (by !== 0) viewport.scrollTo({ left: viewport.scrollLeft + alongReading(by, rtl), behavior: 'instant' });
}
