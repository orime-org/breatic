// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The two directions a body has, for tests of what follows which (inner#2466).
 *
 * The layout's (tables, columns, strips, scrollers) is the nearest `dir`
 * around the body: {@link layOutRightToLeft}. A line's is its own, which a
 * browser resolves from the words under `dir="auto"` and jsdom does not:
 * {@link textRuns} writes the answer the browser would give.
 */

import type { EditorView } from '@tiptap/pm/view';
import { onTestFinished } from 'vitest';

import { getLocale, setLocale } from '@breatic/shared';

/** An Arabic word for each cell or line these cases name, so a line is right to left by its words too. */
export const ARABIC = {
  lead: 'مقدمة',
  below: 'خاتمة',
  a1: 'واحد',
  b1: 'اثنان',
  a2: 'ثلاثة',
  b2: 'أربعة',
} as const;

/**
 * Lays everything opened from here on out right to left, as an Arabic page
 * does, until the test ends. The interface language goes with it: a table's
 * scroll frame, a React root of its own, reads its direction from there.
 */
export function layOutRightToLeft(): void {
  const before = getLocale();
  setLocale('ar');
  document.body.dir = 'rtl';
  onTestFinished(() => {
    setLocale(before);
    document.body.removeAttribute('dir');
  });
}

/**
 * Has every line of text read one way, whatever the page's direction. A rule,
 * not a style on the element, so it survives the editor drawing a line again.
 * @param direction - Which way.
 * @param line - The element each line of text is drawn in.
 */
export function textRuns(direction: 'ltr' | 'rtl', line = '.bn-inline-content'): void {
  const rule = document.createElement('style');
  rule.textContent = `${line} { direction: ${direction}; }`;
  document.head.append(rule);
  onTestFinished(() => {
    rule.remove();
  });
}

/**
 * Answers "is the caret at that end of its line" as a browser does: `left` and
 * `right` are sides of the screen, `backward` and `forward` ends of the text
 * (`prosemirror-view` `endOfTextblockHorizontal`). jsdom has no layout to ask.
 * @param view - The editor view.
 * @param direction - Which way the line reads.
 */
export function answerLineEnds(view: EditorView, direction: 'ltr' | 'rtl'): void {
  view.endOfTextblock = (dir): boolean => {
    if (dir === 'up' || dir === 'down') return true;
    const { $head } = view.state.selection;
    const back = dir === 'backward' || dir === (direction === 'rtl' ? 'right' : 'left');
    return back ? $head.parentOffset === 0 : $head.parentOffset === $head.parent.content.size;
  };
}

/**
 * A box from its left edge, its top, its width and its height, on the page.
 * @param element - The element drawn there.
 * @param box - Those four.
 */
export function standAt(element: Element, box: readonly [left: number, top: number, width: number, height: number]): void {
  element.getBoundingClientRect = () => new DOMRect(...box);
}
