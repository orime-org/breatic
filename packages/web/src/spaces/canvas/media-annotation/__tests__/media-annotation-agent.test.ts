// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * A media node handed to the Agent carries every annotation on it (inner#2222 design §4.1): the
 * words, the replies, where each points, whether it is resolved, and whether it was written on the
 * picture the node shows now.
 */

import { DefaultThreadStoreAuth } from '@blocknote/core/comments';
import { YjsThreadStore } from '@blocknote/core/yjs';
import { QueryClient } from '@tanstack/react-query';
import { beforeEach, describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { CANVAS_NODES_KEY, MEDIA_ANNOTATION_THREADS_KEY, type ModelCatalog } from '@breatic/shared';

import { addNode, readEdges, readNodes } from '@web/data/yjs/canvas-space';
import { _resetForTests, docName, getDoc } from '@web/data/yjs/manager';
import { fitPartsOf } from '@web/pages/project/chat/canvas-fields';
import { snapshotOfPick } from '@web/spaces/canvas/attach-nodes';
import { pickReaders } from '@web/spaces/canvas/pick-for-agent';
import { annotationsForAgent } from '@web/spaces/canvas/media-annotation/media-annotation-agent';
import { asCommentBody } from '@web/spaces/document/document-comment-extension';
import { cachedFirstVoiceOf } from '@web/spaces/canvas/generate/first-voice-query';

const PID = 'p1';
const SID = 's1';
const V1 = 'https://cdn.example/v1.png';
const V2 = 'https://cdn.example/v2.png';
const CATALOG = { image: [], video: [], audio: [], tts: [], three_d: [], total: 0, credit_multiplier: 1 } as unknown as ModelCatalog;

/**
 * A plain stored thread, as `toJSON` reads one.
 * @param id - Its id.
 * @param media - The picture it was written on.
 * @param words - Its comments' words, the opening one first; null for a deleted comment.
 * @param extra - Other thread fields.
 * @returns The thread.
 */
function stored(id: string, media: string, words: (string | null)[], extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    type: 'thread',
    id,
    createdAt: 1,
    updatedAt: 1,
    resolved: false,
    metadata: { mediaAnchor: { media, time: null, frame: null, pin: { x: 0.3, y: 0.2 }, marks: [] } },
    comments: words.map((w, i) => ({
      type: 'comment',
      id: `${id}-${String(i)}`,
      userId: `u${String(i)}`,
      createdAt: 1 + i,
      updatedAt: 1 + i,
      body: w === null ? undefined : asCommentBody(w),
      ...(w === null ? { deletedAt: 5 } : {}),
      metadata: {},
    })),
    ...extra,
  };
}

describe('annotationsForAgent', () => {
  it('hands over every thread, marking which ones are on the picture shown now', () => {
    const raw = {
      a: stored('a', V1, ['warmer sky', 'ok']),
      b: stored('b', V2, ['add rocks'], { resolved: true }),
    };
    expect(annotationsForAgent(raw, { kind: 'image', content: V1 })).toEqual([
      { id: 'a', current: true, resolved: false, time: null, frame: null, pin: { x: 0.3, y: 0.2 }, marks: [], author: 'u0', text: 'warmer sky', replies: [{ author: 'u1', text: 'ok' }] },
      { id: 'b', current: false, resolved: true, time: null, frame: null, pin: { x: 0.3, y: 0.2 }, marks: [], author: 'u0', text: 'add rocks', replies: [] },
    ]);
  });

  it('leaves out deleted threads, deleted replies and unreadable anchors', () => {
    const raw = {
      a: stored('a', V1, ['keep', null, 'yes']),
      b: stored('b', V1, ['gone'], { deletedAt: 9 }),
      c: { ...stored('c', V1, ['bad']), metadata: { mediaAnchor: { media: V1 } } },
    };
    const out = annotationsForAgent(raw, { kind: 'image', content: V1 });
    expect(out.map((t) => t.id)).toEqual(['a']);
    expect(out[0]?.replies).toEqual([{ author: 'u2', text: 'yes' }]);
  });

  it('is empty for a node with no thread map', () => {
    expect(annotationsForAgent(undefined, { kind: 'video', content: V1 })).toEqual([]);
  });
});

describe('a media node as the Agent receives it', () => {
  beforeEach(() => {
    _resetForTests();
  });

  it('carries its annotations, and their words and replies may be cut like any other words', async () => {
    addNode(PID, SID, { id: 'n1', type: 'image', position: { x: 0, y: 0 }, data: { name: 'Shot', content: V1, createdAt: 1, createdBy: 'u0', locked: false, attachments: [] } });
    const doc = getDoc(docName.canvasSpace(PID, SID));
    const data = doc.getMap<Y.Map<unknown>>(CANVAS_NODES_KEY).get('n1')?.get('data') as Y.Map<unknown>;
    const threads = data.get(MEDIA_ANNOTATION_THREADS_KEY) as Y.Map<unknown>;
    const store = new YjsThreadStore('u0', threads, new DefaultThreadStoreAuth('u0', 'editor'));
    const thread = await store.createThread({
      initialComment: { body: asCommentBody('warmer sky') },
      metadata: { mediaAnchor: { media: V1, time: null, frame: null, pin: { x: 0.3, y: 0.2 }, marks: [] } },
    });
    await store.addComment({ threadId: thread.id, comment: { body: asCommentBody('agreed, by a stop') } });

    const snapshot = snapshotOfPick({ nodes: readNodes(doc), edges: readEdges(doc) }, ['n1'], pickReaders(CATALOG, doc, cachedFirstVoiceOf(new QueryClient())));
    const entry = snapshot?.nodes[0];
    expect(entry?.data).toMatchObject({ annotations: [{ current: true, text: 'warmer sky' }] });
    expect(entry?.data).not.toHaveProperty(MEDIA_ANNOTATION_THREADS_KEY);

    const { slim, texts } = fitPartsOf(entry!, undefined);
    expect((slim.data as Record<string, unknown>).annotations).toMatchObject([{ current: true, text: 'warmer sky', pin: { x: 0.3, y: 0.2 } }]);
    expect(texts).toContainEqual({ path: ['data', 'annotations', 0, 'text'], text: 'warmer sky' });
    expect(texts).toContainEqual({ path: ['data', 'annotations', 0, 'replies', 0, 'text'], text: 'agreed, by a stop' });
  });
});
