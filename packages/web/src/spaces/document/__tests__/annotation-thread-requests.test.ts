// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Thread annotations write through collab (inner#2291 design 4.2, 4.4 and 4.6).
 *
 * Document comments, canvas media annotations and Motion annotations each keep a BlockNote thread store; its seven
 * write methods (createThread, addComment, updateComment, deleteComment, resolveThread, unresolveThread,
 * deleteThread) each become one `annotation:thread:*` / `annotation:comment:*` request over the Space's own connection,
 * the way `RESTYjsThreadStore` turns each into a REST call, and the browser writes nothing into the Space document:
 * collab writes it, and the result reaches the browser through the document like any other change. A new document
 * comment names its words as Yjs relative positions (base64 of `Y.encodeRelativePosition`), a whole-media comment by
 * the block id instead; extra fields are only those design 4.2 lists. A refused or unanswered request rejects, so the
 * caller keeps what the user wrote.
 */

import { DefaultThreadStoreAuth } from '@blocknote/core/comments';
import { YjsThreadStore } from '@blocknote/core/yjs';
import { renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';

import {
  CANVAS_NODES_KEY,
  MEDIA_ANNOTATION_THREADS_KEY,
  documentBodyFragment,
  documentCommentThreads,
  encodeInitialSpaceContent,
  webAnimationAnnotationThreads,
} from '@breatic/shared';

const connection = vi.hoisted(() => ({ provider: null as unknown }));
// The registry every Space document's connection is kept in, answering each with the stand-in.
vi.mock('@web/data/yjs/collab-socket', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@web/data/yjs/collab-socket')>()),
  readDocProvider: () => connection.provider,
  useDocProvider: () => connection.provider,
}));
const toast = vi.hoisted(() => ({ warning: vi.fn(), error: vi.fn(), info: vi.fn(), success: vi.fn(), loading: vi.fn(), dismiss: vi.fn() }));
vi.mock('@web/lib/toast', () => ({ toast, muteToasts: vi.fn(), _unmuteToastsForTests: vi.fn() }));

import { FakeRpcProvider, type SentRequest } from '@web/data/yjs/__tests__/helpers/fake-rpc-provider';
import { _resetForTests, docName, getDoc } from '@web/data/yjs/manager';
import { useMediaAnnotationStore } from '@web/spaces/canvas/media-annotation/media-annotation-store';
import { buildDocumentEditor } from '@web/spaces/document/build-document-editor';
import { asCommentBody, commentsOn } from '@web/spaces/document/document-comment-extension';
import { commentOn } from '@web/spaces/document/document-comment-post';
import { webAnimationAnnotationStore } from '@web/spaces/web-animation/annotation-thread-store';

const PROJECT = '11111111-1111-4111-8111-111111111111';
const DOCUMENT_SPACE = '22222222-2222-4222-8222-222222222222';
const CANVAS_SPACE = '33333333-3333-4333-8333-333333333333';
const MOTION_SPACE = '44444444-4444-4444-8444-444444444444';
const NODE = '55555555-5555-4555-8555-555555555555';
const EXECUTION = '66666666-6666-4666-8666-666666666666';
const ME = 'u1';
const MOTION_ANCHOR = { executionId: EXECUTION, timeSeconds: 1.5, point: null };
const MEDIA_ANCHOR = { media: 'https://assets.example.test/a.png', time: null, frame: null, pin: { x: 0.5, y: 0.5 }, marks: [] };
const BODY = asCommentBody('looks good');
const READ_WHO = (): { role: 'commenter'; viewerId: string } => ({ role: 'commenter', viewerId: ME });

/** The thread store surface these cases drive. */
type Store = Pick<YjsThreadStore, 'createThread' | 'addComment' | 'updateComment' | 'deleteComment' | 'resolveThread' | 'unresolveThread' | 'deleteThread'>;

let provider: FakeRpcProvider;
const editors: Array<ReturnType<typeof buildDocumentEditor>> = [];

beforeEach(() => {
  provider = new FakeRpcProvider();
  connection.provider = provider;
});

afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
  editors.splice(0).forEach((editor) => editor.unmount());
  _resetForTests();
});

/**
 * Counts the updates a document takes from now on.
 * @param doc - The document.
 * @returns Reads the count.
 */
function countUpdates(doc: Y.Doc): () => number {
  let count = 0;
  doc.on('update', () => {
    count += 1;
  });
  return () => count;
}

/**
 * Seeds one thread with one comment of mine, the way the library writes it, so the methods that act on an existing
 * thread have one.
 * @param threads - The root map the threads live under.
 * @returns The thread's and its comment's ids.
 */
async function seedThread(threads: Y.Map<unknown>): Promise<{ threadId: string; commentId: string }> {
  const seed = new YjsThreadStore(ME, threads, new DefaultThreadStoreAuth(ME, 'editor'));
  const thread = await seed.createThread({ initialComment: { body: BODY as never } });
  return { threadId: thread.id, commentId: thread.comments[0]!.id };
}

/**
 * Runs one store write, answers it yes, and hands back the request it sent.
 * @param write - The write.
 * @returns The request.
 */
async function sentBy(write: () => Promise<unknown>): Promise<SentRequest> {
  expect(provider.annotationRequests()).toEqual([]);
  const done = write();
  const request = await provider.waitForOnlyRequest();
  provider.answer(request, { ok: true });
  await done;
  return request;
}

/**
 * Pins the six methods that act on an existing thread: one request each, the matching type and payload, and no
 * local write.
 * @param open - Opens the store and its document, seeded with one thread of mine.
 * @param spaceId - The Space the store belongs to.
 * @param target - The target every payload carries.
 */
function pinsTheSixThreadMethods(
  open: () => Promise<{ store: Store; doc: Y.Doc; threadId: string; commentId: string }>,
  spaceId: string,
  target: Record<string, unknown>,
): void {
  it.each([
    ['addComment', 'annotation:comment:add', (s: Store, t: string) => s.addComment({ threadId: t, comment: { body: BODY as never } }), (t: string) => ({ threadId: t, body: BODY })],
    ['updateComment', 'annotation:comment:update', (s: Store, t: string, c: string) => s.updateComment({ threadId: t, commentId: c, comment: { body: BODY as never } }), (t: string, c: string) => ({ threadId: t, commentId: c, body: BODY })],
    ['deleteComment', 'annotation:comment:delete', (s: Store, t: string, c: string) => s.deleteComment({ threadId: t, commentId: c }), (t: string, c: string) => ({ threadId: t, commentId: c })],
    ['resolveThread', 'annotation:thread:resolve', (s: Store, t: string) => s.resolveThread({ threadId: t }), (t: string) => ({ threadId: t })],
    ['unresolveThread', 'annotation:thread:unresolve', (s: Store, t: string) => s.unresolveThread({ threadId: t }), (t: string) => ({ threadId: t })],
    ['deleteThread', 'annotation:thread:delete', (s: Store, t: string) => s.deleteThread({ threadId: t }), (t: string) => ({ threadId: t })],
  ] as const)('%s sends %s and writes nothing locally', async (_method, type, call, payload) => {
    const { store, doc, threadId, commentId } = await open();
    const updates = countUpdates(doc);
    const request = await sentBy(() => (call as (s: Store, t: string, c: string) => Promise<unknown>)(store, threadId, commentId));
    expect(request.type).toBe(type);
    expect(request.payload).toEqual({ spaceId, target, ...(payload as (t: string, c: string) => Record<string, unknown>)(threadId, commentId) });
    expect(updates()).toBe(0);
  });
}

/**
 * The text a relative position points into, and the index it resolves to.
 * @param doc - The document.
 * @param encoded - Base64 of `Y.encodeRelativePosition`.
 * @returns The type and index.
 */
function resolve(doc: Y.Doc, encoded: string): { type: Y.AbstractType<unknown>; index: number } {
  const bytes = Uint8Array.from(atob(encoded), (char) => char.charCodeAt(0));
  const absolute = Y.createAbsolutePositionFromRelativePosition(Y.decodeRelativePosition(bytes), doc);
  if (absolute === null) throw new Error('the position does not resolve in this document');
  return { type: absolute.type as Y.AbstractType<unknown>, index: absolute.index };
}

/**
 * The plain text of a Yjs text.
 * @param text - The text.
 * @returns Its characters.
 */
function plain(text: Y.XmlText): string {
  return (text.toDelta() as Array<{ insert: unknown }>).map((op) => (typeof op.insert === 'string' ? op.insert : '')).join('');
}

describe('Motion annotations (target motion)', () => {
  /**
   * The Motion Space's document and store, seeded with one thread of mine.
   * @returns Them.
   */
  async function open(): Promise<{ store: Store; doc: Y.Doc; threadId: string; commentId: string }> {
    const doc = getDoc(docName.webAnimationSpace(PROJECT, MOTION_SPACE));
    const ids = await seedThread(webAnimationAnnotationThreads(doc));
    return { store: webAnimationAnnotationStore({ doc, readWho: READ_WHO }), doc, ...ids };
  }

  it('createThread sends annotation:thread:create with the anchor as thread metadata, and writes nothing locally', async () => {
    const { store, doc } = await open();
    const updates = countUpdates(doc);
    const created = store.createThread({ initialComment: { body: BODY as never }, metadata: { webAnimationAnchor: MOTION_ANCHOR } });
    const request = await provider.waitForOnlyRequest();
    expect(request.type).toBe('annotation:thread:create');
    expect(request.payload).toEqual({ spaceId: MOTION_SPACE, target: { surface: 'motion' }, body: BODY, threadMetadata: { webAnimationAnchor: MOTION_ANCHOR } });
    provider.answer(request, { ok: true, result: { threadId: 't-from-collab' } });
    await created;
    expect(updates()).toBe(0);
  });

  pinsTheSixThreadMethods(open, MOTION_SPACE, { surface: 'motion' });

  it('rejects a write collab refuses, so the caller keeps the words', async () => {
    const { store, threadId } = await open();
    const reply = store.addComment({ threadId, comment: { body: BODY as never } });
    provider.answer(await provider.waitForOnlyRequest(), { ok: false, error: { code: 'FORBIDDEN', message: 'no' } });
    await expect(reply).rejects.toBeInstanceOf(Error);
  });

  it('rejects a write that gets no answer', async () => {
    const { store, threadId } = await open();
    vi.useFakeTimers();
    const reply = store.addComment({ threadId, comment: { body: BODY as never } });
    const settled = expect(reply).rejects.toBeInstanceOf(Error);
    expect((await provider.waitForOnlyRequest()).type).toBe('annotation:comment:add');
    await vi.advanceTimersByTimeAsync(60_000);
    await settled;
  });
});

describe('canvas media annotations (target canvas-media)', () => {
  /**
   * The canvas Space's document with one picture node and its thread map, and the node's store, seeded.
   * @returns Them.
   */
  async function open(): Promise<{ store: Store; doc: Y.Doc; threadId: string; commentId: string }> {
    const doc = getDoc(docName.canvasSpace(PROJECT, CANVAS_SPACE));
    const node = new Y.Map<unknown>();
    const data = new Y.Map<unknown>();
    const threads = new Y.Map<unknown>();
    doc.transact(() => {
      doc.getMap(CANVAS_NODES_KEY).set(NODE, node);
      node.set('type', 'image');
      node.set('data', data);
      data.set(MEDIA_ANNOTATION_THREADS_KEY, threads);
    });
    const ids = await seedThread(threads);
    const { result } = renderHook(() => useMediaAnnotationStore(doc, NODE, READ_WHO));
    return { store: result.current!, doc, ...ids };
  }

  it('createThread sends annotation:thread:create naming the node, with the anchor as thread metadata', async () => {
    const { store, doc } = await open();
    const updates = countUpdates(doc);
    const created = store.createThread({ initialComment: { body: BODY as never }, metadata: { mediaAnchor: MEDIA_ANCHOR } });
    const request = await provider.waitForOnlyRequest();
    expect(request.type).toBe('annotation:thread:create');
    expect(request.payload).toEqual({
      spaceId: CANVAS_SPACE,
      target: { surface: 'canvas-media', nodeId: NODE },
      body: BODY,
      threadMetadata: { mediaAnchor: MEDIA_ANCHOR },
    });
    provider.answer(request, { ok: true, result: { threadId: 't-from-collab' } });
    await created;
    expect(updates()).toBe(0);
  });

  pinsTheSixThreadMethods(open, CANVAS_SPACE, { surface: 'canvas-media', nodeId: NODE });
});

describe('document comments (target document)', () => {
  /**
   * A document Space's editor, comments wired, holding one paragraph.
   * @param text - The paragraph.
   * @returns The editor and its document.
   */
  function openEditor(text: string): { editor: ReturnType<typeof buildDocumentEditor>; doc: Y.Doc } {
    const doc = getDoc(docName.documentSpace(PROJECT, DOCUMENT_SPACE));
    Y.applyUpdate(doc, encodeInitialSpaceContent('document'));
    const editor = buildDocumentEditor({ fragment: documentBodyFragment(doc), comments: { doc, readWho: READ_WHO } });
    const root = document.createElement('div');
    document.body.appendChild(root);
    editor.mount(root);
    editors.push(editor);
    editor.replaceBlocks(editor.document, [{ type: 'paragraph', content: text }] as never);
    return { editor, doc };
  }

  /**
   * Where a word sits in the editor's body, as a ProseMirror range.
   * @param editor - The editor.
   * @param word - The word.
   * @returns Its range.
   */
  function rangeOf(editor: ReturnType<typeof buildDocumentEditor>, word: string): { from: number; to: number } {
    let found: { from: number; to: number } | null = null;
    editor.prosemirrorView!.state.doc.descendants((node, pos) => {
      if (found !== null || !node.isText) return;
      const at = node.text!.indexOf(word);
      if (at >= 0) found = { from: pos + at, to: pos + at + word.length };
    });
    if (found === null) throw new Error(`no ${word} in the body`);
    return found;
  }

  it('a comment on words sends annotation:thread:create with the words as relative positions, and marks nothing locally', async () => {
    const { editor, doc } = openEditor('Hello world');
    const range = rangeOf(editor, 'world');
    const updates = countUpdates(doc);
    const posted = commentOn(editor, BODY, () => [range]);
    const request = await provider.waitForOnlyRequest();
    expect(request.type).toBe('annotation:thread:create');
    expect(Object.keys(request.payload).sort()).toEqual(['body', 'spaceId', 'target']);
    expect(request.payload.spaceId).toBe(DOCUMENT_SPACE);
    expect(request.payload.body).toEqual(BODY);
    const target = request.payload.target as { surface: string; segments: Array<{ start: string; end: string }> };
    expect(target.surface).toBe('document');
    expect(target.segments).toHaveLength(1);
    const start = resolve(doc, target.segments[0]!.start);
    const end = resolve(doc, target.segments[0]!.end);
    expect(start.type).toBeInstanceOf(Y.XmlText);
    expect(end.type).toBe(start.type);
    expect(plain(start.type as Y.XmlText).slice(start.index, end.index)).toBe('world');
    provider.answer(request, { ok: true, result: { threadId: 't-from-collab' } });
    await posted;
    // The thread and its mark are collab's to write (design 4.4); nothing reached this document from the browser.
    expect(updates()).toBe(0);
    expect(documentCommentThreads(doc).size).toBe(0);
  });

  it('a comment on a whole picture sends the block id as thread metadata and no segments', async () => {
    const { editor, doc } = openEditor('Hello world');
    editor.replaceBlocks(editor.document, [{ id: 'pic', type: 'image', props: { url: 'https://cdn.test/a.png', name: 'a.png' } }] as never);
    const updates = countUpdates(doc);
    const posted = commentOn(editor, BODY, { mediaBlockId: 'pic' });
    const request = await provider.waitForOnlyRequest();
    expect(request.type).toBe('annotation:thread:create');
    expect(request.payload).toEqual({ spaceId: DOCUMENT_SPACE, target: { surface: 'document' }, body: BODY, threadMetadata: { mediaBlockId: 'pic' } });
    provider.answer(request, { ok: true, result: { threadId: 't-from-collab' } });
    await posted;
    expect(updates()).toBe(0);
  });

  /**
   * The document Space's editor and its comment store, seeded with one thread of mine.
   * @returns Them.
   */
  async function open(): Promise<{ store: Store; doc: Y.Doc; threadId: string; commentId: string }> {
    const { editor, doc } = openEditor('Hello world');
    const ids = await seedThread(documentCommentThreads(doc));
    return { store: commentsOn(editor)!.threadStore as unknown as Store, doc, ...ids };
  }

  pinsTheSixThreadMethods(open, DOCUMENT_SPACE, { surface: 'document' });
});
