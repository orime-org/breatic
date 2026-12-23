// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * A line's alignment between our document and HTML. The document stores `left`
 * for the side a line starts at, which is the right of the screen where its
 * words read right to left (`mirrorAlignment`); HTML's `left` and `right` are
 * sides of the screen. The two swap on the way in and on the way out.
 */

import { firstStrongDirection } from '@breatic/shared';

import { MATH_BLOCK_SOURCE_ATTR, MATH_SOURCE_ATTR } from '@web/lib/formula-source';
import { mirrorAlignment } from '@web/spaces/document/document-align-run';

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
 * Aligns an element, in both the forms BlockNote reads.
 * @param element - The element.
 * @param side - The alignment.
 */
function align(element: HTMLElement, side: string): void {
  element.style.textAlign = side;
  if (element.hasAttribute('data-text-alignment')) element.setAttribute('data-text-alignment', side);
}

/**
 * Swaps the sides of the lines that read right to left, in place: from sides
 * of the screen into what the document stores, or back.
 * @param root - What holds the HTML.
 */
export function swapSides(root: ParentNode): void {
  for (const element of root.querySelectorAll<HTMLElement>('[style*="text-align" i]')) {
    const side = element.style.textAlign;
    if (side === 'left' || side === 'right') align(element, mirrorAlignment(side, readsRightToLeft(element)));
  }
}

/**
 * The HTML our copy writes, naming the side of the screen each line that reads
 * right to left stands on: a program that reads no direction from the words
 * would put one that names none at the left.
 * @param html - The HTML, its alignments as the document stores them.
 * @returns It, its alignments as sides of the screen.
 */
export function withScreenSides(html: string): string {
  const template = document.createElement('template');
  template.innerHTML = html;
  swapSides(template.content);
  for (const line of template.content.querySelectorAll<HTMLElement>(LINES)) {
    // A list item's alignment is written on the item.
    const item = line.parentElement?.tagName === 'LI' ? line.parentElement.style.textAlign : '';
    if (line.style.textAlign === '' && item === '' && readsRightToLeft(line)) align(line, 'right');
  }
  return template.innerHTML;
}
