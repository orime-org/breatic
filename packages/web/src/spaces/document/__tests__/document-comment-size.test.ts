// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Space document size cap, second design (inner#1790), web test spec section
 * 6: BlockNote comment writes. The thread store the comments extension holds
 * is `CollabThreadStore` behind the wrapper in
 * `document-comment-thread-store.ts`, which sends each write to collab
 * (inner#2291). New threads, comments and comment edits are `add`; resolving
 * is `edit`; deleting a comment or a thread is `remove`. An allowed write
 * sends its request; a refused one rejects with `SpaceFullError` in every
 * refusing state (spec answer Q2) and sends nothing. Reactions are off in
 * this product, so they have no rows.
 *
 * The highlight cases (CM-08, CM-09) read the local decoration that paints a
 * thread's words only while the thread exists (design 5.2, answer Q3): an
 * inline decoration with the class `doc-comment-mark-live` and the thread id
 * in `data-thread-id`.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup } from '@testing-library/react';
import * as Y from 'yjs';
import type { EditorView } from '@tiptap/pm/view';
import { Awareness } from 'y-protocols/awareness';
import type { YjsThreadStore } from '@blocknote/core/yjs';
import { documentCommentThreads } from '@breatic/shared';

const { toast } = vi.hoisted(() => ({
  toast: { warning: vi.fn(), error: vi.fn(), info: vi.fn(), success: vi.fn(), loading: vi.fn(), dismiss: vi.fn() },
}));
vi.mock('@web/lib/toast', () => ({ toast, muteToasts: vi.fn(), _unmuteToastsForTests: vi.fn() }));
// Collab writes every comment (inner#2291); this stands in for it.
vi.mock('@web/data/yjs/collab-socket', async (importOriginal) =>
  (await import('@web/data/yjs/__tests__/helpers/fake-collab')).withFakeCollab(await importOriginal()));

import { DefaultThreadStoreAuth } from '@blocknote/core/comments';
import { YjsThreadStore as SeedStore } from '@blocknote/core/yjs';
import { fakeCollab } from '@web/data/yjs/__tests__/helpers/fake-collab';
import { clearAllDocSizes } from '@web/data/yjs/doc-size';
import { _resetForTests, docName, getDoc } from '@web/data/yjs/manager';
import type { SpaceWriteKind } from '@web/data/yjs/space-write';
import { COMMENT_MARK, asCommentBody, commentsOn } from '@web/spaces/document/document-comment-extension';
import { SpaceFullError } from '@web/spaces/document/document-comment-thread-store';
import {
  _resetDocumentEditorCacheForTests, adoptDocumentEditor, getDocumentEditor,
} from '@web/spaces/document/document-editor-cache';
import {
  captureWriteAsync, enterSize, expectSizeToast, outcomeOf, type SizeCode,
} from '@web/data/yjs/__tests__/helpers/size-v2-harness';

const NAME = docName.documentSpace('p1', 'd1');
const SOURCE_NAME = docName.documentSpace('p1', 'src');

/** The board every store case starts from. */
interface Board {
  doc: Y.Doc;
  store: YjsThreadStore;
  view: EditorView;
  root: HTMLElement;
  t1: string;
  c1: string;
  c2: string;
  t2: string;
  c3: string;
}

/**
 * Mounts the document editor of one registered document Space.
 * @param name - Its name.
 * @returns The document, store, view, the element the editor lives in and the editor handle.
 */
function mount(name: string): Pick<Board, 'doc' | 'store' | 'view' | 'root'> & { handle: ReturnType<typeof getDocumentEditor> } {
  const doc = getDoc(name);
  const handle = getDocumentEditor(doc, name, {
    caretProvider: { awareness: new Awareness(doc) },
    readWho: () => ({ role: 'editor', viewerId: 'u1' }),
    editable: true,
  });
  const root = document.createElement('div');
  document.body.appendChild(root);
  adoptDocumentEditor(handle, root);
  const store = commentsOn(handle.editor)!.threadStore as unknown as YjsThreadStore;
  const view = (handle.editor as unknown as { prosemirrorView: EditorView }).prosemirrorView;
  return { doc, store, view, root, handle };
}

/**
 * Thread t1 with comments c1 and c2, and the resolved thread t2 with its one
 * comment c3, seeded straight into the document with the library's own store
 * while the size is unknown.
 * @returns The board.
 */
async function open(): Promise<Board> {
  const mounted = mount(NAME);
  const { doc } = mounted;
  const seed = new SeedStore('u1', documentCommentThreads(doc) as never, new DefaultThreadStoreAuth('u1', 'editor'));
  const first = await seed.createThread({ initialComment: { body: asCommentBody('first') as never } });
  const second = await seed.addComment({ threadId: first.id, comment: { body: asCommentBody('second') as never } });
  const other = await seed.createThread({ initialComment: { body: asCommentBody('third') as never } });
  await seed.resolveThread({ threadId: other.id });
  return { ...mounted, t1: first.id, c1: first.comments[0].id, c2: second.id, t2: other.id, c3: other.comments[0].id };
}

/** How a store call settled. */
type Settled = { value: unknown } | { error: unknown };

/**
 * Runs a store call and records how it settled.
 * @param call - The call.
 * @returns A runner for `captureWriteAsync`.
 */
function settle(call: () => Promise<unknown>): () => Promise<Settled> {
  return () => call().then((value) => ({ value }), (error: unknown) => ({ error }));
}

/** One store write, its declared kind and the request it sends. */
interface StoreRow {
  id: string;
  title: string;
  kind: SpaceWriteKind;
  request: string;
  call: (board: Board) => Promise<unknown>;
}

const ROWS: readonly StoreRow[] = [
  { id: 'CM-01', title: 'createThread', kind: 'add', request: 'annotation:thread:create', call: (b) => b.store.createThread({ initialComment: { body: asCommentBody('new') as never } }) },
  { id: 'CM-01', title: 'addComment to t1', kind: 'add', request: 'annotation:comment:add', call: (b) => b.store.addComment({ threadId: b.t1, comment: { body: asCommentBody('reply') as never } }) },
  { id: 'CM-01', title: 'updateComment c1', kind: 'add', request: 'annotation:comment:update', call: (b) => b.store.updateComment({ threadId: b.t1, commentId: b.c1, comment: { body: asCommentBody('edited') as never } }) },
  { id: 'CM-02', title: 'resolveThread t1', kind: 'edit', request: 'annotation:thread:resolve', call: (b) => b.store.resolveThread({ threadId: b.t1 }) },
  { id: 'CM-02', title: 'unresolveThread t2', kind: 'edit', request: 'annotation:thread:unresolve', call: (b) => b.store.unresolveThread({ threadId: b.t2 }) },
  { id: 'CM-03', title: 'deleteComment c2', kind: 'remove', request: 'annotation:comment:delete', call: (b) => b.store.deleteComment({ threadId: b.t1, commentId: b.c2 }) },
  { id: 'CM-03', title: 'deleteThread t1', kind: 'remove', request: 'annotation:thread:delete', call: (b) => b.store.deleteThread({ threadId: b.t1 }) },
];

const CODES: readonly SizeCode[] = ['U', 'F', 'O', 'Z'];

afterEach(() => {
  cleanup();
  _resetDocumentEditorCacheForTests();
  clearAllDocSizes();
  _resetForTests();
  document.body.innerHTML = '';
  vi.clearAllMocks();
  fakeCollab.reset();
});

describe('CM-01 to CM-03 thread store writes by kind', () => {
  for (const row of ROWS) for (const code of CODES) it(`${row.id} ${row.title} is ${row.kind} at ${code}`, async () => {
    const board = await open();
    enterSize(NAME, code);
    toast.warning.mockClear();
    toast.error.mockClear();
    const before = Y.encodeStateAsUpdate(board.doc);
    const captured = await captureWriteAsync(board.doc, settle(() => row.call(board)));
    const outcome = outcomeOf(row.kind, code);
    if (outcome.written) {
      expect(captured.result).not.toHaveProperty('error');
      expect(fakeCollab.types()).toEqual([row.request]);
      expectSizeToast(null);
      return;
    }
    expect(captured.result).toEqual({ error: expect.any(SpaceFullError) });
    expect(fakeCollab.types()).toEqual([]);
    expect(captured.shape).toBe('∅');
    expect(Y.encodeStateAsUpdate(board.doc)).toEqual(before);
    expectSizeToast(outcome.toast);
  });
});

describe('CM-07 deleting a comment while resyncing is refused', () => {
  it('CM-07 at Z deleteComment c2 rejects with SpaceFullError, writes nothing and shows no toast', async () => {
    const board = await open();
    enterSize(NAME, 'Z');
    toast.warning.mockClear();
    const before = Y.encodeStateAsUpdate(board.doc);
    const captured = await captureWriteAsync(board.doc, settle(() => board.store.deleteComment({ threadId: board.t1, commentId: board.c2 })));
    expect(captured.result).toEqual({ error: expect.any(SpaceFullError) });
    expect(captured.shape).toBe('∅');
    expect(fakeCollab.types()).toEqual([]);
    expect(Y.encodeStateAsUpdate(board.doc)).toEqual(before);
    expectSizeToast(null);
  });
});

/** The editor board of the highlight cases. */
interface MarkedBoard {
  doc: Y.Doc;
  store: YjsThreadStore;
  view: EditorView;
  root: HTMLElement;
  t1: string;
  t2: string;
}

/**
 * Builds `hello world` with t1 marking `hello` and t2 marking `world` in a
 * peer's document, then delivers it to the mounted editor of the Space under
 * test as a remote update (spec 0.1).
 * @returns The board.
 */
async function openMarked(): Promise<MarkedBoard> {
  const target = mount(NAME);
  const source = mount(SOURCE_NAME);
  source.handle.editor.replaceBlocks(source.handle.editor.document, [{ type: 'paragraph', content: 'hello world' }] as never);
  const t1 = await source.store.createThread({ initialComment: { body: asCommentBody('on hello') as never } });
  const t2 = await source.store.createThread({ initialComment: { body: asCommentBody('on world') as never } });
  let at = -1;
  source.view.state.doc.descendants((node, pos) => {
    if (at < 0 && node.isText) at = pos;
    return at < 0;
  });
  const marks = source.view.state.schema.marks[COMMENT_MARK];
  source.view.dispatch(source.view.state.tr
    .addMark(at, at + 5, marks.create({ threadId: t1.id, orphan: false }))
    .addMark(at + 6, at + 11, marks.create({ threadId: t2.id, orphan: false })));
  Y.applyUpdate(target.doc, Y.encodeStateAsUpdate(source.doc), 'remote');
  await settleEditor();
  return { ...target, t1: t1.id, t2: t2.id };
}

/**
 * Lets the editor's deferred work (thread store subscriptions, mark sync) run.
 * @returns When it has run.
 */
async function settleEditor(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 20));
}

/**
 * The `orphan` flags of the marks naming a thread.
 * @param view - The editor view.
 * @param threadId - The thread.
 * @returns One flag per marked text node.
 */
function orphanFlags(view: EditorView, threadId: string): boolean[] {
  const flags: boolean[] = [];
  view.state.doc.descendants((node) => {
    for (const mark of node.marks) if (mark.type.name === COMMENT_MARK && mark.attrs['threadId'] === threadId) flags.push(mark.attrs['orphan'] === true);
    return true;
  });
  return flags;
}

/**
 * The painted highlight elements of one thread.
 * @param root - The editor's element.
 * @param threadId - The thread.
 * @returns The elements.
 */
function painted(root: HTMLElement, threadId: string): Element[] {
  return [...root.querySelectorAll(`.doc-comment-mark-live[data-thread-id="${threadId}"]`)];
}

describe('CM-08 and CM-09 a deleted thread loses its highlight in every state', () => {
  it('CM-08 at F deleting t1 removes the thread, collab settles its mark and t1 is no longer painted', async () => {
    const board = await openMarked();
    expect(painted(board.root, board.t1).length).toBeGreaterThan(0);
    enterSize(NAME, 'F');
    toast.warning.mockClear();
    await board.store.deleteThread({ threadId: board.t1 });
    await settleEditor();
    expect(documentCommentThreads(board.doc).has(board.t1)).toBe(false);
    // Collab settles the deleted thread's marks with the deletion (inner#2291), a remote write the full Space does not hold back.
    expect(orphanFlags(board.view, board.t1)).toEqual([true]);
    expect(painted(board.root, board.t1)).toEqual([]);
    expect(painted(board.root, board.t2).length).toBeGreaterThan(0);
    expectSizeToast(null);
  });

  it('CM-09 at N deleting t1 leaves the same picture', async () => {
    const board = await openMarked();
    enterSize(NAME, 'N');
    await board.store.deleteThread({ threadId: board.t1 });
    await settleEditor();
    expect(documentCommentThreads(board.doc).has(board.t1)).toBe(false);
    expect(painted(board.root, board.t1)).toEqual([]);
    expect(painted(board.root, board.t2).length).toBeGreaterThan(0);
    expectSizeToast(null);
  });
});

describe('CM-10 a peer resolving a thread on a full Space', () => {
  it('CM-10 at F the local mark sync is held back without a toast and the body is unchanged', async () => {
    const board = await openMarked();
    enterSize(NAME, 'F');
    toast.warning.mockClear();
    const body = board.view.state.doc.toJSON();
    const peer = new Y.Doc();
    Y.applyUpdate(peer, Y.encodeStateAsUpdate(board.doc));
    const vector = Y.encodeStateVector(board.doc);
    const entry = documentCommentThreads(peer).get(board.t1) as Y.Map<unknown>;
    peer.transact(() => {
      entry.set('resolved', true);
      entry.set('resolvedUpdatedAt', Date.now());
    });
    Y.applyUpdate(board.doc, Y.encodeStateAsUpdate(peer, vector), 'remote');
    peer.destroy();
    await settleEditor();
    expect(board.view.state.doc.toJSON()).toEqual(body);
    expect(orphanFlags(board.view, board.t1)).toEqual([false]);
    expectSizeToast(null);
  });
});
