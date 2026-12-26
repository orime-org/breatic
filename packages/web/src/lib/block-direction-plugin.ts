// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Lets each block of rendered Markdown read in the direction of its own words
 * (inner#2466): an Arabic paragraph from the right, an English one from the
 * left, whatever the interface language is. A size such as 1920×1080 keeps its
 * order in an Arabic sentence, which would otherwise show it as 1080×1920.
 */
import type { Element, ElementContent, Root, RootContent } from 'hast';

/** The blocks that hold prose. */
const BLOCKS = /^(?:p|h[1-6]|li|td|th)$/;

/** Numbers multiplied, in the one group a split keeps. */
const SIZE = /(\d+(?:\s*[×*]\s*\d+)+)/;

/**
 * Set the sizes of a text apart, each running left to right.
 * @param value - The text.
 * @returns The text in pieces, the same words in the same order.
 */
function sizesApart(value: string): ElementContent[] {
  return value.split(SIZE).flatMap((piece, i): ElementContent[] => {
    if (piece === '') return [];
    const text = { type: 'text' as const, value: piece };
    return i % 2 === 0 ? [text] : [{ type: 'element', tagName: 'bdi', properties: { dir: 'ltr' }, children: [text] }];
  });
}

/**
 * Whether an element shows its text as written: code, or a formula KaTeX set.
 * @param node - The element.
 * @returns Whether its text is left alone.
 */
function isVerbatim(node: Element): boolean {
  const classes = node.properties.className;
  return node.tagName === 'code' || node.tagName === 'pre' || (Array.isArray(classes) && classes.includes('katex'));
}

/**
 * Mark the prose blocks of a tree.
 * @returns A rehype transformer.
 */
export function blockDirectionPlugin(): (tree: Root) => void {
  /**
   * Mark one node and what is under it. A list item's paragraphs take their
   * direction from the item: its marker stands on the item's side, and
   * `dir="auto"` does not look into a child that says its own direction.
   * @param node - The node.
   * @param parent - The tag it stands in.
   */
  function mark(node: Root | RootContent, parent?: string): void {
    if (!('children' in node)) return;
    const tag = (node as Element).tagName;
    if (node.type === 'element' && BLOCKS.test(tag) && !(tag === 'p' && parent === 'li')) node.properties.dir = 'auto';
    if (node.type === 'element' && isVerbatim(node)) return;
    for (const child of node.children) mark(child, tag);
    if (node.type === 'element') node.children = node.children.flatMap((child) => child.type === 'text' ? sizesApart(child.value) : [child]);
  }
  return (tree) => mark(tree);
}
