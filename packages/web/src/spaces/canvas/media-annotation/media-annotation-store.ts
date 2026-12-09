// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * A media node's annotation threads (inner#2222 design §3.1): the collab-written thread store,
 * authorization and size gate Document comments and Motion annotations use, over the thread map in
 * the node's own data. No editor is involved: the dialog reads and writes the store directly.
 */

import * as React from 'react';
import * as Y from 'yjs';
import { CANVAS_NODES_KEY, MEDIA_ANNOTATION_THREADS_KEY } from '@breatic/shared';

import { documentCommentAuth, type DocumentCommentAuthInput } from '@web/spaces/document/document-comment-auth';
import { CollabThreadStore } from '@web/spaces/document/collab-thread-store';
import { sizeGated } from '@web/spaces/document/document-comment-thread-store';

/**
 * A node's thread map in a canvas document.
 * @param doc - The canvas document.
 * @param nodeId - The node.
 * @returns The map, or null when the node is gone or has none yet (collab adds it on load).
 * @throws {never} Never.
 */
export function mediaAnnotationThreadsOf(doc: Y.Doc, nodeId: string): Y.Map<unknown> | null {
  const node = doc.getMap<Y.Map<unknown>>(CANVAS_NODES_KEY).get(nodeId);
  const data = node?.get('data');
  const threads = data instanceof Y.Map ? data.get(MEDIA_ANNOTATION_THREADS_KEY) : undefined;
  return threads instanceof Y.Map ? threads : null;
}

/**
 * The thread store of one media node, rebuilt when the node's thread map comes or goes. The map
 * is read on every render, which the node's own changes cause, so a dialog opened before collab
 * gave an older node its map takes writes once the map arrives.
 * @param doc - The canvas document.
 * @param nodeId - The node.
 * @param readWho - Who is reading, asked afresh for every authorization answer.
 * @returns The size-gated store, or null while the node has no thread map.
 * @throws {never} Never.
 */
export function useMediaAnnotationStore(doc: Y.Doc, nodeId: string, readWho: () => DocumentCommentAuthInput): CollabThreadStore | null {
  const threads = mediaAnnotationThreadsOf(doc, nodeId);
  return React.useMemo(
    () => (threads === null ? null : sizeGated(new CollabThreadStore(readWho().viewerId ?? '', doc, threads, { surface: 'canvas-media', nodeId }, documentCommentAuth(readWho)), doc)),
    [doc, threads, nodeId, readWho],
  );
}
