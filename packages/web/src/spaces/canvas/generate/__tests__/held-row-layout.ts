// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { vi, type Mock } from 'vitest';

/** The scroller's visible span in these cases: 200px from the top of the screen. */
const VIEW = { top: 0, bottom: 200 };

/**
 * A rect spanning the given vertical range.
 * @param top - Its top.
 * @param bottom - Its bottom.
 * @returns The rect.
 */
function span(top: number, bottom: number): DOMRect {
  return { top, bottom, left: 0, right: 0, width: 0, height: bottom - top, x: 0, y: top, toJSON: () => ({}) };
}

/**
 * Lays a list out for jsdom, which has no layout: every ScrollArea viewport shows
 * 0–200px and the held row (`aria-pressed="true"`) sits at the given span, and
 * records the viewport's `scrollTo` calls. Call the returned `restore` in `afterEach`.
 * @param held - Where the held row sits, as a vertical span.
 * @param held.top - Its top.
 * @param held.bottom - Its bottom.
 * @returns The `scrollTo` recorder and the undo.
 */
export function layOutHeldRow(held: { top: number; bottom: number }): { scrollTo: Mock; restore: () => void } {
  const rects = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function rectOf(this: HTMLElement): DOMRect {
    if (this.hasAttribute('data-radix-scroll-area-viewport')) return span(VIEW.top, VIEW.bottom);
    if (this.getAttribute('aria-pressed') === 'true') return span(held.top, held.bottom);
    return span(0, 0);
  });
  const saved = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollTo');
  const scrollTo = vi.fn();
  Object.defineProperty(Element.prototype, 'scrollTo', { value: scrollTo, configurable: true, writable: true });
  return {
    scrollTo,
    restore: () => {
      rects.mockRestore();
      if (saved) Object.defineProperty(Element.prototype, 'scrollTo', saved);
      else delete (Element.prototype as { scrollTo?: unknown }).scrollTo;
    },
  };
}

/** A held row below the 200px view: revealing it scrolls by 540 − 200. */
export const BELOW = { top: 500, bottom: 540 };

/** A held row already inside the 200px view. */
export const SHOWN = { top: 40, bottom: 80 };

/**
 * Whether every ScrollArea viewport on screen keeps a gap between a revealed row and its edge.
 * @returns True when each viewport carries the scroll padding class.
 */
export function viewportsKeepAGap(): boolean {
  const viewports = [...document.querySelectorAll('[data-radix-scroll-area-viewport]')];
  return viewports.length > 0 && viewports.every((viewport) => viewport.classList.contains('scroll-py-1'));
}
