// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * A media node's annotation threads live in its own data (inner#2222 design §3.1): born with
 * the node so concurrent first threads both survive (the #1880 race), deleted with it, back with
 * an undo of the delete, and never copied.
 */

import { DefaultThreadStoreAuth } from '@blocknote/core/comments';
import { YjsThreadStore } from '@blocknote/core/yjs';
import { beforeEach, describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { CANVAS_NODES_KEY, MEDIA_ANNOTATION_THREADS_KEY, type CanvasNodeFields, type NodeType } from '@breatic/shared';

import { addNode, getCanvasUndoManager, removeNode, writeSnapshotNodes } from '@web/data/yjs/canvas-space';
import { _resetForTests, docName, getDoc } from '@web/data/yjs/manager';
import { snapshotNodeData } from '@web/data/yjs/node-data-snapshot';
import { CLIPBOARD_VERSION, cloneForPaste, type ClipboardPayload } from '@web/spaces/canvas/node-clipboard';
import { asCommentBody } from '@web/spaces/document/document-comment-extension';

const PID = 'p1';
const SID = 's1';
const NAME = docName.canvasSpace(PID, SID);
const MEDIA = 'https://cdn.example/a.png';
const ANCHOR = { mediaAnchor: { media: MEDIA, time: null, frame: null, pin: { x: 0.5, y: 0.5 }, marks: [] } };

/**
 * A node of a kind, with a picture.
 * @param id - Its id.
 * @param type - Its kind.
 * @returns The wire fields.
 */
const nodeOf = (id: string, type: NodeType): CanvasNodeFields => ({
  id,
  type,
  position: { x: 0, y: 0 },
  data: { name: id, content: MEDIA, createdAt: 1, createdBy: 'u1', locked: false, attachments: [] },
});

/**
 * A node's thread map in a document.
 * @param doc - The document.
 * @param id - The node.
 * @returns The map, or undefined when the node has none.
 */
const threadsOf = (doc: Y.Doc, id: string): Y.Map<unknown> | undefined => {
  const data = doc.getMap<Y.Map<unknown>>(CANVAS_NODES_KEY).get(id)?.get('data') as Y.Map<unknown> | undefined;
  const threads = data?.get(MEDIA_ANNOTATION_THREADS_KEY);
  return threads instanceof Y.Map ? threads : undefined;
};

/**
 * Write one thread into a map the way the dialog does.
 * @param threads - The node's thread map.
 * @param userId - Who writes it.
 * @param words - What it says.
 */
async function writeThread(threads: Y.Map<unknown>, userId: string, words: string): Promise<void> {
  const store = new YjsThreadStore(userId, threads, new DefaultThreadStoreAuth(userId, 'editor'));
  await store.createThread({ initialComment: { body: asCommentBody(words) }, metadata: ANCHOR });
}

beforeEach(() => {
  _resetForTests();
});

describe('media node annotation threads', () => {
  it('are born with every image, video and audio node and with no other kind', () => {
    const kinds: NodeType[] = ['image', 'video', 'audio', 'text', 'annotation', 'group'];
    for (const type of kinds) addNode(PID, SID, nodeOf(type, type));
    const doc = getDoc(NAME);
    expect(kinds.filter((type) => threadsOf(doc, type) !== undefined)).toEqual(['image', 'video', 'audio']);
  });

  it('are born with a node written from a clipboard snapshot too', () => {
    writeSnapshotNodes(getDoc(NAME), [{ id: 'v', type: 'video', position: { x: 0, y: 0 }, data: { name: 'v', content: MEDIA } }], []);
    expect(threadsOf(getDoc(NAME), 'v')?.size).toBe(0);
  });

  it('keep both first threads two people write at once', async () => {
    addNode(PID, SID, nodeOf('n', 'image'));
    const base = Y.encodeStateAsUpdate(getDoc(NAME));
    const a = new Y.Doc();
    const b = new Y.Doc();
    Y.applyUpdate(a, base);
    Y.applyUpdate(b, base);
    await writeThread(threadsOf(a, 'n')!, 'ua', 'from a');
    await writeThread(threadsOf(b, 'n')!, 'ub', 'from b');
    Y.applyUpdate(a, Y.encodeStateAsUpdate(b));
    Y.applyUpdate(b, Y.encodeStateAsUpdate(a));
    expect(threadsOf(a, 'n')?.size).toBe(2);
    expect(threadsOf(b, 'n')?.size).toBe(2);
  });

  it('go with the node and come back with an undo of the delete', async () => {
    addNode(PID, SID, nodeOf('n', 'image'));
    const doc = getDoc(NAME);
    await writeThread(threadsOf(doc, 'n')!, 'u1', 'warmer');
    const undo = getCanvasUndoManager(doc, NAME);
    undo.clear();
    removeNode(PID, SID, 'n');
    expect(threadsOf(doc, 'n')).toBeUndefined();
    undo.undo();
    expect(threadsOf(doc, 'n')?.size).toBe(1);
  });

  it('are not on the canvas undo stack themselves', async () => {
    addNode(PID, SID, nodeOf('n', 'image'));
    const doc = getDoc(NAME);
    const undo = getCanvasUndoManager(doc, NAME);
    undo.clear();
    await writeThread(threadsOf(doc, 'n')!, 'u1', 'warmer');
    expect(undo.canUndo()).toBe(false);
  });

  it('are not copied with the node', async () => {
    addNode(PID, SID, nodeOf('n', 'image'));
    const doc = getDoc(NAME);
    await writeThread(threadsOf(doc, 'n')!, 'u1', 'warmer');
    const data = doc.getMap<Y.Map<unknown>>(CANVAS_NODES_KEY).get('n')?.get('data') as Y.Map<unknown>;
    const payload: ClipboardPayload = {
      version: CLIPBOARD_VERSION,
      picked: ['n'],
      nodes: [{ id: 'n', type: 'image', position: { x: 0, y: 0 }, data: snapshotNodeData(data) }],
      edges: [],
    };
    const { nodes } = cloneForPaste(payload, 'u2', { dx: 10, dy: 10 });
    expect(nodes[0]?.data).not.toHaveProperty(MEDIA_ANNOTATION_THREADS_KEY);
    writeSnapshotNodes(doc, nodes, []);
    expect(threadsOf(doc, nodes[0]!.id)?.size).toBe(0);
  });
});
