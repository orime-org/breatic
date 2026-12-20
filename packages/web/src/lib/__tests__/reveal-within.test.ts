// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { describe, expect, it, vi } from 'vitest';

import { renderHook } from '@testing-library/react';

import { revealWithin, useRevealHeld } from '@web/lib/reveal-within';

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

  it('aligns an item taller than the scroller to its top, also when it overflows both edges', () => {
    const viewport = boxed(100, 300);
    viewport.scrollTop = 50;
    const scrollTo = vi.fn();
    viewport.scrollTo = scrollTo as unknown as HTMLElement['scrollTo'];
    revealWithin(viewport, boxed(150, 600));
    expect(scrollTo).toHaveBeenLastCalledWith({ top: 100, behavior: 'smooth' });
    revealWithin(viewport, boxed(80, 600));
    expect(scrollTo).toHaveBeenLastCalledWith({ top: 30, behavior: 'smooth' });
  });

  it('measures in the scroller’s own pixels while an ancestor scales it, as a popover does while it opens', () => {
    // Drawn at half size: 200 visible pixels are 400 layout pixels, so the item 120 visible pixels below the bottom is 240 below.
    const viewport = boxed(100, 300);
    Object.defineProperty(viewport, 'offsetHeight', { value: 400 });
    viewport.scrollTop = 50;
    const scrollTo = vi.fn();
    viewport.scrollTo = scrollTo as unknown as HTMLElement['scrollTo'];
    revealWithin(viewport, boxed(350, 420));
    expect(scrollTo).toHaveBeenLastCalledWith({ top: 290, behavior: 'smooth' });
  });

  it('stops short of the edge by the scroller’s scroll padding, as the browser’s own scrolling does', () => {
    const viewport = boxed(100, 300);
    viewport.style.scrollPaddingTop = '4px';
    viewport.style.scrollPaddingBottom = '4px';
    viewport.scrollTop = 50;
    const scrollTo = vi.fn();
    viewport.scrollTo = scrollTo as unknown as HTMLElement['scrollTo'];
    revealWithin(viewport, boxed(350, 420));
    expect(scrollTo).toHaveBeenLastCalledWith({ top: 174, behavior: 'smooth' });
    revealWithin(viewport, boxed(60, 90));
    expect(scrollTo).toHaveBeenLastCalledWith({ top: 6, behavior: 'smooth' });
    scrollTo.mockClear();
    revealWithin(viewport, boxed(102, 298));
    expect(scrollTo).toHaveBeenCalled();
  });

  it('jumps when told to, for a list that opens already showing the item', () => {
    const viewport = boxed(100, 300);
    const scrollTo = vi.fn();
    viewport.scrollTo = scrollTo as unknown as HTMLElement['scrollTo'];
    revealWithin(viewport, boxed(350, 420), 'instant');
    expect(scrollTo).toHaveBeenLastCalledWith({ top: 120, behavior: 'instant' });
  });
});

describe('useRevealHeld', () => {
  it('brings the held row of a list that just opened into its scroller at once', () => {
    const viewport = boxed(0, 200);
    const held = boxed(500, 540);
    held.setAttribute('aria-pressed', 'true');
    viewport.append(boxed(0, 40), held);
    const scrollTo = vi.fn();
    viewport.scrollTo = scrollTo as unknown as HTMLElement['scrollTo'];
    renderHook(() => useRevealHeld(viewport));
    expect(scrollTo).toHaveBeenCalledWith({ top: 340, behavior: 'instant' });
  });

  it('leaves the list where it is when nothing is held or before the scroller exists', () => {
    const viewport = boxed(0, 200);
    viewport.append(boxed(500, 540));
    const scrollTo = vi.fn();
    viewport.scrollTo = scrollTo as unknown as HTMLElement['scrollTo'];
    renderHook(() => useRevealHeld(viewport));
    renderHook(() => useRevealHeld(null));
    expect(scrollTo).not.toHaveBeenCalled();
  });
});
