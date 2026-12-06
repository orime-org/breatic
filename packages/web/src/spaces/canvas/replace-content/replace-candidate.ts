// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { HISTORY_MODALITIES } from '@web/spaces/canvas/history/NodeHistoryRow';

/** A node as the canvas renders it, as far as a Replace pick reads it. */
export interface ReplacePickNode {
  id: string;
  type?: string;
  data: unknown;
}

/**
 * What a node holds, for comparing two nodes of one type.
 * @param node - The node.
 * @param words - Text bodies' words, by node id.
 * @returns A text node's words or a media node's content; empty when it holds nothing.
 */
function heldBy(node: ReplacePickNode, words: ReadonlyMap<string, string>): string {
  if (node.type === 'text') return (words.get(node.id) ?? '').trim();
  const content = (node.data as { content?: unknown }).content;
  return typeof content === 'string' ? content : '';
}

/**
 * Whether a Replace pick may take its content from a node (inner#2329, design
 * 7.1): another node of the target's type, one whose old content its history
 * can bring back, holding content the target does not hold.
 * @param node - The node under the pointer.
 * @param target - The node whose content is replaced.
 * @param words - Text bodies' words, by node id.
 * @returns True when the node can be picked.
 */
export function replaceCandidate(node: ReplacePickNode, target: ReplacePickNode, words: ReadonlyMap<string, string>): boolean {
  if (node.id === target.id || node.type !== target.type || !HISTORY_MODALITIES.has(node.type ?? '')) return false;
  const held = heldBy(node, words);
  return held !== '' && held !== heldBy(target, words);
}
