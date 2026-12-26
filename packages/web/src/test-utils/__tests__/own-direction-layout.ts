// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * What a direction of its own does to the layout around an element
 * (inner#2466): a side class on it follows the words' direction and not the
 * row's, and a line cut short starts on its row's side only where the
 * stylesheet says so. jsdom lays nothing out, so both are read from the page's
 * classes, attributes and stylesheet.
 */

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import postcss from 'postcss';
import { expect } from 'vitest';

/** A class that names the start or the end of a line. */
const SIDED = /^(?:.*:)?!?-?(?:m[se]-|p[se]-|border-[se](?:-|$)|inset-[se]-|rounded-[se](?:-|$)|text-(?:start|end)$)/;

/**
 * Classes that name a side on an element with a direction of its own, so the
 * space or line stands on whichever side the words read from.
 * @param root - Where to look, itself included.
 * @returns Each such class with the words it stands on.
 */
export function sidesTurnedByWords(root: Element): string[] {
  return [root, ...root.querySelectorAll('*')]
    .filter((one) => one.matches('[dir], bdi'))
    .flatMap((one) => [...one.classList].filter((name) => SIDED.test(name)).map((name) => `${name} on "${one.textContent ?? ''}"`));
}

/**
 * The nearest element from some words up that carries a class and has no direction of its own.
 * @param words - The element holding the words.
 * @param name - The class, or what it starts with.
 * @returns The element, or null when none stands between the words and the page.
 */
export function rowBoxWith(words: Element, name: RegExp): Element | null {
  for (let one: Element | null = words; one !== null; one = one.parentElement) {
    if (!one.matches('[dir], bdi') && [...one.classList].some((given) => name.test(given))) return one;
  }
  return null;
}

/** The selectors of every rule in the stylesheet that starts a line on its parent's side. */
const ROW_SIDE: string[] = [];
postcss.parse(readFileSync(resolve(import.meta.dirname, '../../index.css'), 'utf8')).walkDecls('text-align', (decl) => {
  if (decl.value.endsWith('match-parent') && decl.parent instanceof postcss.Rule) ROW_SIDE.push(decl.parent.selector);
});

/**
 * Some words on one line that may be cut short: the box that cuts them reads
 * in their direction, so what is lost is their end, and it still starts on the
 * side its row starts on.
 * @param words - The element holding the words.
 */
export function expectCutAtItsEnd(words: Element): void {
  const box = words.closest('.truncate');
  expect(box, 'the words are on a line that is cut short').not.toBeNull();
  expect.soft(box!.getAttribute('dir') ?? 'the page\'s', `the direction "${box!.textContent ?? ''}" is cut in`).toMatch(/^(?:auto|ltr)$/);
  expect.soft(
    !box!.hasAttribute('dir') || ROW_SIDE.some((selector) => box!.matches(selector)),
    `"${box!.textContent ?? ''}" starts on its row's side`,
  ).toBe(true);
}
