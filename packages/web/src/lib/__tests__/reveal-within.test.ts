// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { describe, expect, it, vi } from 'vitest';

import { revealWithin } from '@web/lib/reveal-within';

/**
 * An element whose box is the given vertical span.
 * @param top - Its top.
 * @param bottom - Its bottom.
 * @returns The element.
 */
function boxed(top: number, bottom: number): HTMLElement {
  const element = document.createElement('div');
  element.getBoundingClientRect = () => ({ top, bottom, left: 0, right: 0, width: 0, height: bottom - top, x: 0, y: top, toJSON: () => ({}) });
  return element;
}

describe('revealWithin', () => {
  it('scrolls by the least distance that brings the item in, up or down, and not at all when it shows', () => {
    const viewport = boxed(100, 300);
    viewport.scrollTop = 50;
    const scrollTo = vi.fn();
    viewport.scrollTo = scrollTo as unknown as HTMLElement['scrollTo'];
    revealWithin(viewport, boxed(350, 420));
    expect(scrollTo).toHaveBeenLastCalledWith({ top: 170, behavior: 'smooth' });
    revealWithin(viewport, boxed(60, 90));
    expect(scrollTo).toHaveBeenLastCalledWith({ top: 10, behavior: 'smooth' });
    scrollTo.mockClear();
    revealWithin(viewport, boxed(120, 280));
    expect(scrollTo).not.toHaveBeenCalled();
  });

  it('brings the top of an item taller than the scroller into view, as scrollIntoView with block nearest does', () => {
    const viewport = boxed(100, 300);
    viewport.scrollTop = 50;
    const scrollTo = vi.fn();
    viewport.scrollTo = scrollTo as unknown as HTMLElement['scrollTo'];
    revealWithin(viewport, boxed(150, 600));
    expect(scrollTo).toHaveBeenLastCalledWith({ top: 100, behavior: 'smooth' });
    revealWithin(viewport, boxed(80, 600));
    expect(scrollTo).toHaveBeenLastCalledWith({ top: 30, behavior: 'smooth' });
  });
});
