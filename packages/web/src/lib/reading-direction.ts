// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { useDirection } from '@radix-ui/react-direction';
import type { Node } from '@tiptap/pm/model';
import type { EditorView } from '@tiptap/pm/view';

/**
 * Whether an element is laid out right to left: the nearest `dir` around it
 * says so.
 * @param element - The element.
 * @returns True right to left.
 */
export function runsRightToLeft(element: Element): boolean {
  return element.closest('[dir]')?.getAttribute('dir') === 'rtl';
}

/**
 * A screen x counted along the reading direction, so the smaller of two is
 * always the one nearer the start of the line: its negative right to left.
 * @param x - The x on screen, or one counted this way, which it turns back.
 * @param rtl - Whether the layout runs right to left.
 * @returns The x along the reading direction.
 */
export function alongReading(x: number, rtl: boolean): number {
  return rtl ? 0 - x : x;
}

/** Where a box starts and ends sideways, counted along the reading direction. */
export interface ReadingExtent {
  readonly start: number;
  readonly end: number;
}

/**
 * A box's sides counted along the reading direction (`alongReading`).
 * @param box - The box on screen.
 * @param box.left - Its left side.
 * @param box.right - Its right side.
 * @param rtl - Whether the layout runs right to left.
 * @returns Its start and its end.
 */
export function readingExtent(box: { readonly left: number; readonly right: number }, rtl: boolean): ReadingExtent {
  return rtl ? { start: 0 - box.right, end: 0 - box.left } : { start: box.left, end: box.right };
}

/**
 * Whether the line of text at a position reads right to left. Each line takes
 * its own direction from its words (`dir="auto"`), so this is the line's as
 * drawn, whatever the page's.
 * @param view - The editor view.
 * @param pos - A position inside the line's text block.
 * @returns True right to left.
 */
function drawnRightToLeft(view: EditorView, pos: number): boolean {
  const { node } = view.domAtPos(pos);
  const line = node instanceof Element ? node : node.parentElement;
  return line !== null && getComputedStyle(line).direction === 'rtl';
}

/**
 * Whether the line of text a selection's head is in reads right to left. A
 * selection whose head is in no line is read at its other end.
 * @param view - The editor view.
 * @returns True right to left.
 */
export function lineRunsRightToLeft(view: EditorView): boolean {
  const { $head, $anchor } = view.state.selection;
  const $line = [$head, $anchor].find((end) => end.parent.isTextblock) ?? $head;
  return drawnRightToLeft(view, $line.parent.isTextblock ? $line.start() : $line.pos);
}

/**
 * Whether the first line of text in a cell reads right to left, by its words;
 * a cell with no line of text goes with its table.
 * @param cell - The cell.
 * @returns True right to left.
 */
export function cellRunsRightToLeft(cell: Element): boolean {
  return getComputedStyle(cell.querySelector('.bn-inline-content') ?? cell).direction === 'rtl';
}

/** The characters a line that reads right to left on a left-to-right page holds (`prosemirror-view` `maybeRTL`). */
const RIGHT_TO_LEFT_TEXT = /[\u0590-\u08ff\ufb1d-\ufdff\ufe70-\ufefc]/;

/**
 * Whether a text block reads right to left. On a page laid out left to right
 * the page is asked only about a block that holds such characters, since a
 * selection can cover the whole document.
 * @param view - The editor view.
 * @param node - The text block.
 * @param pos - The position before it.
 * @returns True right to left.
 */
export function blockRunsRightToLeft(view: EditorView, node: Node, pos: number): boolean {
  return (runsRightToLeft(view.dom) || RIGHT_TO_LEFT_TEXT.test(node.textContent)) && drawnRightToLeft(view, pos + 1);
}

/**
 * Whether a sideways arrow goes back in the text: an arrow moves the way it
 * points on screen, which in a line that reads right to left is back for the
 * right arrow.
 * @param view - The editor view.
 * @param key - The arrow.
 * @returns True toward the start of the text.
 */
export function arrowGoesBack(view: EditorView, key: 'ArrowLeft' | 'ArrowRight'): boolean {
  return (key === 'ArrowLeft') !== lineRunsRightToLeft(view);
}

/**
 * How far a sideways scroller has moved from the start of its content. The
 * browser's `scrollLeft` is 0 at the right edge and negative towards the left
 * where the scroller runs right to left.
 * @param scroller - The element that scrolls.
 * @returns The distance, never negative.
 */
export function scrollOffset(scroller: Element): number {
  return runsRightToLeft(scroller) ? 0 - scroller.scrollLeft : scroller.scrollLeft;
}

/**
 * The `scrollLeft` that rests a scroller a distance from the start of its content.
 * @param scroller - The element that scrolls.
 * @param offset - The distance.
 * @returns The value to scroll to.
 */
export function scrollLeftFor(scroller: Element, offset: number): number {
  return runsRightToLeft(scroller) ? 0 - offset : offset;
}

/**
 * The side of the screen an overlay opens on. Radix takes `left` and `right`
 * as sides of the screen; ours are written for a page that runs left to
 * right, so they swap where the trigger's region runs right to left.
 * @param side - The side as written.
 * @returns The side to hand to Radix.
 */
export function useReadingSide<Side extends string>(side: Side | undefined): Side | 'left' | 'right' | undefined {
  if (useDirection() !== 'rtl') return side;
  if (side === 'left') return 'right';
  return side === 'right' ? 'left' : side;
}
