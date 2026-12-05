// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Scroll an item into a panel's scroller and nothing else: by the least distance, and not at all when it shows already.
 * An item taller than the scroller shows from its top, as `scrollIntoView({ block: 'nearest' })` does.
 * @param viewport - The scroller.
 * @param item - The item.
 * @throws {never} Never.
 */
export function revealWithin(viewport: HTMLElement, item: HTMLElement): void {
  const view = viewport.getBoundingClientRect();
  const box = item.getBoundingClientRect();
  const tooTall = box.bottom - box.top > view.bottom - view.top;
  const top = box.top < view.top || (tooTall && box.top > view.top) ? viewport.scrollTop + box.top - view.top
    : box.bottom > view.bottom ? viewport.scrollTop + box.bottom - view.bottom : null;
  if (top !== null) viewport.scrollTo({ top, behavior: 'smooth' });
}
