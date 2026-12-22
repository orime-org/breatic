// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { useDirection } from '@radix-ui/react-direction';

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
