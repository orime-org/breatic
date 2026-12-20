// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import * as React from 'react';

/**
 * Scroll an item into a panel's scroller and nothing else: by the least distance, and not at all when it already shows
 * clear of the scroller's `scroll-padding`, which keeps that much room between the item and the edge, as the browser's own
 * scrolling does.
 * An item taller than the scroller is aligned to its top, so it is read from its start.
 * @param viewport - The scroller.
 * @param item - The item.
 * @param behavior - How the scroller moves there.
 * @throws {never} Never.
 */
export function revealWithin(viewport: HTMLElement, item: HTMLElement, behavior: ScrollBehavior = 'smooth'): void {
  const view = viewport.getBoundingClientRect();
  const box = item.getBoundingClientRect();
  // Rects are drawn pixels and scrollTop is layout pixels; they differ while an ancestor scales the scroller (a popover's open zoom).
  const scale = viewport.offsetHeight > 0 ? view.height / viewport.offsetHeight : 1;
  const style = getComputedStyle(viewport);
  const top = view.top + (parseFloat(style.scrollPaddingTop) || 0) * scale;
  const bottom = view.bottom - (parseFloat(style.scrollPaddingBottom) || 0) * scale;
  const shift = box.top < top ? box.top - top
    : box.bottom > bottom ? Math.min(box.top - top, box.bottom - bottom) : null;
  if (shift !== null) viewport.scrollTo({ top: viewport.scrollTop + shift / scale, behavior });
}

/**
 * Opens a single-choice list on its held row (`aria-pressed="true"`), as a native select does: when the scroller
 * appears, the held row is brought into it at once. The scroller arrives through `ScrollArea`'s `viewportRef` as state,
 * since a list inside a popover mounts in a portal after the render that opens it.
 * @param viewport - The list's scroller, or null before it exists.
 * @throws {never} Never.
 */
export function useRevealHeld(viewport: HTMLElement | null): void {
  React.useLayoutEffect(() => {
    const held = viewport?.querySelector<HTMLElement>('[aria-pressed="true"]');
    if (viewport && held) revealWithin(viewport, held, 'instant');
  }, [viewport]);
}
