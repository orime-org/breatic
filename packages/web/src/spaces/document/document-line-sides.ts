// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * A line's alignment between our document and HTML, whose `left` and `right`
 * are sides of the screen. The document's `right` is too; its `left` is a line
 * never aligned, which stands at the side its words start at, and the left of
 * the screen is `screen-left` (`STORED_ALIGNMENT`). The two part only over a
 * line that reads right to left. BlockNote's patch writes `screen-left` as
 * HTML's `left`, and reads it back from `data-text-alignment`.
 */

import { firstStrongDirection } from '@breatic/shared';

import { MATH_BLOCK_SOURCE_ATTR, MATH_SOURCE_ATTR } from '@web/lib/formula-source';
import { STORED_ALIGNMENT } from '@web/spaces/document/document-align-run';

/** A formula in HTML, whose letters say nothing about the line around it. */
const FORMULA = `math, .katex, [${MATH_SOURCE_ATTR}], [${MATH_BLOCK_SOURCE_ATTR}]`;

/** The lines of text our copy writes. */
const LINES = 'p, h1, h2, h3, h4, h5, h6';

/** Whether HTML aligns anything. */
export const HAS_ALIGNMENT = /text-align/i;

/**
 * Whether a line reads right to left, by its first word.
 * @param line - The line's element; what is nested in it comes after its own words.
 * @returns True right to left.
 */
function readsRightToLeft(line: Element): boolean {
  const words = line.cloneNode(true) as Element;
  for (const formula of words.querySelectorAll(FORMULA)) formula.remove();
  return firstStrongDirection(words.textContent ?? '') === 'rtl';
}

/**
 * Marks the lines web content stands at the left although their words read
 * right to left, in place: `left` alone is read as never aligned.
 * @param root - What holds the HTML.
 */
export function markScreenLeft(root: ParentNode): void {
  for (const element of root.querySelectorAll<HTMLElement>('[style*="text-align" i]')) {
    if (element.style.textAlign === 'left' && readsRightToLeft(element)) element.setAttribute('data-text-alignment', STORED_ALIGNMENT.left);
  }
}

/**
 * The HTML our copy writes, naming the side of the screen each line that reads
 * right to left and was never aligned stands on: a program that reads no
 * direction from the words would put it at the left.
 * @param html - The HTML.
 * @returns It, with those sides named.
 */
export function withScreenSides(html: string): string {
  const template = document.createElement('template');
  template.innerHTML = html;
  for (const line of template.content.querySelectorAll<HTMLElement>(LINES)) {
    // A list item's alignment is written on the item.
    const item = line.parentElement?.tagName === 'LI' ? line.parentElement.style.textAlign : '';
    if (line.style.textAlign === '' && item === '' && readsRightToLeft(line)) line.style.textAlign = 'right';
  }
  // The value is ours alone; the side beside it in `style` says the same.
  for (const line of template.content.querySelectorAll(`[data-text-alignment="${STORED_ALIGNMENT.left}"]`)) line.setAttribute('data-text-alignment', 'left');
  return template.innerHTML;
}
