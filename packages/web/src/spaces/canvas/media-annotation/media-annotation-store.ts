// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * A media node's annotation threads (inner#2222 design §3.1): the BlockNote `YjsThreadStore`,
 * authorization and size gate Document comments and Motion annotations use, over the thread map in
 * the node's own data. No editor is involved: the dialog reads and writes the store directly.
 */

import { YjsThreadStore } from '@blocknote/core/yjs';
import * as Y from 'yjs';
import { CANVAS_NODES_KEY, MEDIA_ANNOTATION_THREADS_KEY } from '@breatic/shared';

import { documentCommentAuth, type DocumentCommentAuthInput } from '@web/spaces/document/document-comment-auth';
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

/** What the store is built from. */
export interface MediaAnnotationStoreOptions {
  /** The canvas document. */
  readonly doc: Y.Doc;
  readonly nodeId: string;
  /** Who is reading, asked afresh for every authorization answer. */
  readonly readWho: () => DocumentCommentAuthInput;
}

/**
 * The thread store of one media node.
 * @param options - The document, the node and who reads it.
 * @returns The size-gated store, or null while the node has no thread map.
 * @throws {never} Never.
 */
export function mediaAnnotationStore(options: MediaAnnotationStoreOptions): YjsThreadStore | null {
  const threads = mediaAnnotationThreadsOf(options.doc, options.nodeId);
  if (threads === null) return null;
  return sizeGated(new YjsThreadStore(options.readWho().viewerId ?? '', threads, documentCommentAuth(options.readWho)), options.doc, () => threads);
}
