// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The words each text node last drew, which are the words its measured size
 * belongs to.
 *
 * A node off screen is not drawn, so it keeps the size it had; when somebody
 * rewrites it meanwhile, that size is the old words'. Comparing the words
 * tells the two cases apart (`footprintOf`).
 */

import { createDocScopedCache } from '@web/data/yjs/doc-scoped-cache';
import { docName, getDoc } from '@web/data/yjs/manager';

const drawnWords = createDocScopedCache(
  () => new Map<string, string>(),
  (words) => words.clear(),
);

/**
 * Notes the words a text node has just drawn.
 * @param projectId - Project the canvas belongs to.
 * @param spaceId - The canvas.
 * @param nodeId - The text node.
 * @param words - Its words.
 */
export function noteDrawnWords(projectId: string, spaceId: string, nodeId: string, words: string): void {
  const name = docName.canvasSpace(projectId, spaceId);
  drawnWords.get(getDoc(name), name).set(nodeId, words);
}

/**
 * The words a text node last drew.
 * @param projectId - Project the canvas belongs to.
 * @param spaceId - The canvas.
 * @param nodeId - The node.
 * @returns Its words, or undefined when it is no text node or was never drawn.
 */
export function drawnWordsOf(projectId: string, spaceId: string, nodeId: string): string | undefined {
  return drawnWords.peek(docName.canvasSpace(projectId, spaceId))?.get(nodeId);
}
