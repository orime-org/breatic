// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Whether words a user wrote are left to read in their own direction
 * (inner#2466). A browser takes the direction of a `dir="auto"` element from
 * the first letter in it, so words follow themselves only when nothing else
 * stands in the element that takes its direction from them.
 */

/** Marks that turn or isolate text: they belong on screen, never in what is stored. */
export const DIRECTION_MARKS = /[\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/;

/** The direction some words take, and all the words that direction is worked out from. */
interface OwnDirection {
  readonly dir: string | null;
  readonly from: string;
}

/**
 * Whether the browser works a direction out for each line of an element by
 * itself: `<pre dir="auto">` does, and so does `unicode-bidi: plaintext`.
 * @param element - The element.
 * @returns True when each line follows its own words.
 */
function lineByLine(element: HTMLElement): boolean {
  return element.matches('pre[dir="auto"], [class*="unicode-bidi:plaintext"]') || element.style.unicodeBidi === 'plaintext';
}

/**
 * What decides the direction of some words on the page.
 * @param root - Where to look.
 * @param words - One line of text, whole, as it stands in one text node.
 * @returns The nearest direction set around them, and the text it is worked out from.
 * @throws {Error} When the words are not on the page.
 */
export function ownDirection(root: Element, words: string): OwnDirection {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
    if (node.textContent?.split('\n').includes(words) !== true) continue;
    const holder = node.parentElement?.closest<HTMLElement>('[dir], bdi') ?? null;
    if (holder === null) return { dir: null, from: '' };
    const all = holder.textContent ?? '';
    return {
      // A bare `<bdi>` answers null: it keeps its words apart inside a line, and
      // leaves the side they start and are cut off on to the box around it.
      dir: holder.getAttribute('dir'),
      from: lineByLine(holder) ? (all.split('\n').find((line) => line === words) ?? all) : all,
    };
  }
  throw new Error(`not on the page: ${words}`);
}

/**
 * What a sentence sets apart from its own words, in the order it reads.
 * @param root - The sentence.
 * @returns The text of each `<bdi>`.
 */
export function setApart(root: Element): string[] {
  return [...root.querySelectorAll('bdi')].map((one) => one.textContent ?? '');
}
