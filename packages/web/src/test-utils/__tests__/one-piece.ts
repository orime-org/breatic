// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Whether the parts of a line keep to themselves on a right-to-left page
 * (inner#2466), however the line says so: a direction mark pair around the
 * part, a `<bdi>` or an element with a direction of its own.
 */

import { render } from '@testing-library/react';
import { createElement, type ReactNode } from 'react';
import { expect } from 'vitest';

/** A mark that opens an isolated run, whichever direction it sets. */
const OPENS = /[\u2066-\u2068]/g;

/**
 * The text of a node, with a mark pair around what each element below it isolates.
 * @param node - The node.
 * @returns The text, every isolated run opened by the same mark.
 */
function marked(node: Node): string {
  if (node.nodeType === Node.TEXT_NODE) return (node.textContent ?? '').replace(OPENS, '\u2068');
  return [...node.childNodes]
    .map((child) => (child instanceof Element && child.matches('bdi, [dir]') ? `\u2068${marked(child)}\u2069` : marked(child)))
    .join('');
}

/**
 * The parts of a line that what stands beside them can pull apart in Arabic.
 * @param line - The element holding the line, or the line itself.
 * @param parts - Each part whole, as the line shows it.
 * @returns Those not isolated whole.
 */
export function pulledApart(line: Element | string, parts: readonly string[]): string[] {
  const text = typeof line === 'string' ? line.replace(OPENS, '\u2068') : marked(line);
  return parts.filter((part) => !text.includes(`\u2068${part}\u2069`));
}

/**
 * A sentence on screen that reads as the catalog writes it, with each part a
 * user or the Agent wrote in a `<bdi>` every time it stands there.
 * @param root - Where the sentence is.
 * @param sentence - The sentence, whole.
 * @param parts - The parts in it.
 */
export function expectPartsApart(root: Element, sentence: string, parts: readonly string[]): void {
  const line = [root, ...root.querySelectorAll('*')].filter((one) => one.textContent === sentence).at(-1);
  expect(line, `an element reading "${sentence}"`).toBeDefined();
  const words = line!.cloneNode(true) as Element;
  for (const part of words.querySelectorAll('bdi')) part.remove();
  expect([...pulledApart(line!, parts), ...parts.filter((part) => words.textContent!.includes(part))], 'the parts outside a <bdi>').toEqual([]);
}

/**
 * The same for a sentence handed to a toast.
 * @param said - What the toast was given.
 * @param sentence - The sentence, whole.
 * @param parts - The parts in it.
 */
export function expectSaidApart(said: unknown, sentence: string, parts: readonly string[]): void {
  const { container, unmount } = render(createElement('p', null, said as ReactNode));
  expectPartsApart(container, sentence, parts);
  unmount();
}

/**
 * A line of a label and a value that is cut short in the value alone: the
 * label stands whole beside it, and the value is cut in its own direction.
 * @param row - The element holding both.
 * @param value - The value.
 * @param dir - The direction the value is cut in.
 */
export function expectOnlyValueCut(row: Element, value: string, dir: 'auto' | 'ltr'): void {
  const cut = [row, ...row.querySelectorAll('*')].filter((one) => one.matches('.truncate'));
  expect.soft(cut.map((one) => one.textContent), 'what is cut short').toEqual([value]);
  expect.soft(cut[0]?.getAttribute('dir'), 'the direction it is cut in').toBe(dir);
}

/**
 * A sentence on one line that is cut short in the names it holds: each name
 * is cut at its own end, and the words around them stand whole.
 * @param root - Where the sentence is.
 * @param names - The names in it.
 */
export function expectNamesCut(root: Element, names: readonly string[]): void {
  const cut = [...root.querySelectorAll('span[dir="auto"]')].filter((one) => one.matches('.min-w-0.truncate') && one.childElementCount === 0);
  expect.soft(cut.map((one) => one.textContent), 'the names cut short').toEqual(names);
  for (const line of new Set(cut.map((one) => one.parentElement))) {
    expect.soft(line, 'the line they stand in').toHaveClass('flex', 'whitespace-pre');
    expect.soft(line, 'the line they stand in').not.toHaveClass('truncate');
  }
}

/**
 * Whether words on a line of their own stand on the side the lines beside them
 * stand on: the element they are in takes no direction, and they read in their
 * own inside it.
 * @param root - Where the line is.
 * @param words - The words, whole.
 * @param dir - The direction they always read in, for an address or a path.
 */
export function expectOnNeighboursSide(root: Element, words: string, dir?: 'ltr'): void {
  const apart = [...root.querySelectorAll('bdi')].filter((one) => one.textContent === words);
  expect.soft(apart.length, `"${words}" in a <bdi>`).toBeGreaterThan(0);
  for (const one of apart) {
    const line = one.parentElement!;
    expect.soft(line, `the line of "${words}"`).not.toHaveAttribute('dir');
    // A menu or a scrolled list around it sets the page's own direction, never one taken from words.
    expect.soft(line.closest('[dir]')?.getAttribute('dir'), `the direction around "${words}"`).not.toBe('auto');
    if (dir !== undefined) expect.soft(one, `the direction of "${words}"`).toHaveAttribute('dir', dir);
  }
}
