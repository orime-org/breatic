// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Lets each block of rendered Markdown read in the direction of its own words
 * (inner#2466): an Arabic paragraph from the right, an English one from the
 * left, whatever the interface language is.
 */
import type { Element, Root, RootContent } from 'hast';

/** The blocks that hold prose. */
const BLOCKS = /^(?:p|h[1-6]|li|td|th)$/;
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
    for (const child of node.children) mark(child, tag);
  }
  return (tree) => mark(tree);
}
