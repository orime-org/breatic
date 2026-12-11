// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Collab standing in for itself on annotation writes (inner#2291 design 4).
 *
 * Every annotation and comment write is a stateless `annotation:*` request on the Space document's own connection,
 * and collab writes the document (`packages/collab/src/services/annotation-rpc.ts`). A test that needs those writes to
 * land, rather than to pin the request itself (`fake-rpc-provider.ts` does that), installs this: the connection it
 * hands out applies each request to the cached document of the same name the way collab does, under an origin no
 * page's undo tracks, and answers it on the `stateless` event. Who writes is {@link FakeCollab.caller}.
 *
 * Install it in the test file, before anything imports the connection registry:
 *
 * ```ts
 * vi.mock('@web/data/yjs/collab-socket', async (importOriginal) =>
 *   (await import('@web/data/yjs/__tests__/helpers/fake-collab')).withFakeCollab(await importOriginal()));
 * ```
 *
 * and open the document through `getDoc(name)`, so the store can name it.
 */

import { ThreadStoreAuth, type CommentData, type ThreadData } from '@blocknote/core/comments';
import { YjsThreadStore } from '@blocknote/core/yjs';
import * as buf from 'lib0/buffer';
import * as sha256 from 'lib0/hash/sha256';
import * as Y from 'yjs';

import {
  ANNOTATION_DEFAULT_NAME,
  CANVAS_NODES_KEY,
  MEDIA_ANNOTATION_THREADS_KEY,
  annotationRights,
  canComment,
  documentBodyFragment,
  documentCommentThreads,
  webAnimationAnnotationThreads,
  type ProjectRole,
} from '@breatic/shared';
import { docName, getDoc } from '@web/data/yjs/manager';

/** The origin collab's writes arrive under: a remote one, which no page's undo records. */
export const FAKE_COLLAB_ORIGIN = { fakeCollab: true };

/** The origin of a page's changes in a copy of collab's own ({@link FakeCollab.keepCopy}). */
const FROM_PAGE = { fromPage: true };

/** Who collab writes as. */
export interface FakeCollabCaller {
  userId: string;
  role: ProjectRole;
}

/** One request as the page sent it. */
export interface FakeCollabRequest {
  readonly docName: string;
  readonly id: string;
  readonly type: string;
  readonly payload: Record<string, unknown>;
}

/** What a stateless listener receives. */
type StatelessListener = (data: { payload: string }) => void;

/** A thread target as requests carry it. */
type Target = { surface: 'document' | 'motion' | 'canvas-media'; nodeId?: string; segments?: Array<{ start: string; end: string }> };

/** A refusal, answered as collab answers one. */
class Refusal extends Error {
  /**
   * Make one.
   * @param code - The answer's code.
   * @param message - Why.
   */
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

/** Collab's thread rule, as `CallerAuth` in collab asks it. */
class CallerAuth extends ThreadStoreAuth {
  /**
   * Answer for one caller.
   * @param caller - Who writes.
   */
  constructor(private readonly caller: FakeCollabCaller) {
    super();
  }

  /**
   * The caller's rights over something written by someone.
   * @param authorId - Its author.
   * @returns The rights.
   */
  private over(authorId: unknown): { canEdit: boolean; canDelete: boolean } {
    return annotationRights({ role: this.caller.role, viewerId: this.caller.userId, authorId: typeof authorId === 'string' ? authorId : '' });
  }

  /** @returns Whether the caller may comment. */
  canCreateThread(): boolean {
    return canComment(this.caller.role);
  }

  /** @returns Whether the caller may comment. */
  canAddComment(): boolean {
    return canComment(this.caller.role);
  }

  /**
   * @param comment - The comment.
   * @returns Whether the caller wrote it.
   */
  canUpdateComment(comment: CommentData): boolean {
    return this.over(comment.userId).canEdit;
  }

  /**
   * @param comment - The comment.
   * @returns Whether the caller wrote it or owns the project.
   */
  canDeleteComment(comment: CommentData): boolean {
    return this.over(comment.userId).canDelete;
  }

  /**
   * @param thread - The thread.
   * @returns Whether the caller opened it or owns the project.
   */
  canDeleteThread(thread: ThreadData): boolean {
    return this.over(thread.comments[0]?.userId).canDelete;
  }

  /** @returns Whether the caller may comment. */
  canResolveThread(): boolean {
    return canComment(this.caller.role);
  }

  /** @returns Whether the caller may comment. */
  canUnresolveThread(): boolean {
    return canComment(this.caller.role);
  }

  /** @returns False: reactions are off. */
  canAddReaction(): boolean {
    return false;
  }

  /** @returns False: reactions are off. */
  canDeleteReaction(): boolean {
    return false;
  }
}

/**
 * The attribute key and value y-prosemirror writes a comment mark under, as collab computes it.
 * @param threadId - The thread.
 * @param orphan - Whether the thread is settled.
 * @returns The key and value.
 */
export function commentMarkAttribute(threadId: string, orphan: boolean): { key: string; value: { orphan: boolean; threadId: string } } {
  const value = { orphan, threadId };
  const digest = sha256.digest(buf.encodeAny({ type: 'comment', attrs: value }));
  const N = 6;
  for (let i = N; i < digest.length; i++) digest[i % N] = digest[i % N]! ^ digest[i]!;
  return { key: `comment--${buf.toBase64(digest.slice(0, N))}`, value };
}

/**
 * A text's index for an encoded relative position, or null.
 * @param doc - The document.
 * @param encoded - Base64 of `Y.encodeRelativePosition`.
 * @returns The text and index.
 */
function resolve(doc: Y.Doc, encoded: string): { type: Y.XmlText; index: number } | null {
  const absolute = Y.createAbsolutePositionFromRelativePosition(Y.decodeRelativePosition(buf.fromBase64(encoded)), doc);
  return absolute !== null && absolute.type instanceof Y.XmlText ? { type: absolute.type, index: absolute.index } : null;
}

/**
 * Rewrite one thread's marks with its settled state, as collab does.
 * @param doc - The document Space's document.
 * @param threadId - The thread.
 * @param orphan - Whether it is settled now.
 */
function rekeyMarks(doc: Y.Doc, threadId: string, orphan: boolean): void {
  const next = commentMarkAttribute(threadId, orphan);
  for (const node of documentBodyFragment(doc).createTreeWalker((n) => n instanceof Y.XmlText)) {
    const text = node as unknown as Y.XmlText;
    let index = 0;
    const edits: Array<{ index: number; length: number; key: string }> = [];
    for (const op of text.toDelta() as Array<{ insert: unknown; attributes?: Record<string, unknown> }>) {
      const length = typeof op.insert === 'string' ? op.insert.length : 1;
      for (const [key, value] of Object.entries(op.attributes ?? {})) {
        if (key.startsWith('comment--') && (value as { threadId?: unknown } | null)?.threadId === threadId && key !== next.key) {
          edits.push({ index, length, key });
        }
      }
      index += length;
    }
    for (const edit of edits) text.format(edit.index, edit.length, { [edit.key]: null, [next.key]: next.value });
  }
}

/** Collab, for one test file. */
export class FakeCollab {
  /** Who the writes are made as. */
  caller: FakeCollabCaller = { userId: 'u1', role: 'editor' };
  /** Every request received, in order. */
  readonly requests: FakeCollabRequest[] = [];
  /** When set, every request is refused with it instead of written. */
  refusal: { code: string; message: string } | null = null;
  /** When set, requests are recorded but neither written nor answered until {@link release}, as a slow collab. */
  holding = false;
  private readonly providers = new Map<string, object>();
  private readonly copies = new Map<string, Y.Doc>();
  private heldBack: Array<() => void> = [];
  private inFlight: Array<Promise<void>> = [];

  /**
   * The connection for one document: records, writes and answers each annotation request.
   * @param name - The document's name.
   * @returns The connection.
   */
  providerFor(name: string): object {
    let provider = this.providers.get(name);
    if (provider !== undefined) return provider;
    const listeners = new Set<StatelessListener>();
    provider = {
      awareness: null,
      sendStateless: (raw: string): void => {
        const message = JSON.parse(raw) as { id: string; type: string; payload: Record<string, unknown> };
        if (!message.type.startsWith('annotation:')) return;
        this.requests.push({ docName: name, ...message });
        /** Collab answers later, its write arriving as a remote update first. */
        const handle = (): void => {
          this.inFlight.push(
            Promise.resolve().then(async () => {
              const answer = await this.answer(name, message);
              const payload = JSON.stringify({ id: message.id, ...answer });
              for (const listener of [...listeners]) listener({ payload });
            }),
          );
        };
        if (this.holding) this.heldBack.push(handle);
        else handle();
      },
      on: (event: string, listener: StatelessListener): void => {
        if (event === 'stateless') listeners.add(listener);
      },
      off: (event: string, listener: StatelessListener): void => {
        if (event === 'stateless') listeners.delete(listener);
      },
    };
    this.providers.set(name, provider);
    return provider;
  }

  /**
   * Waits until every request so far is written and answered.
   * @returns When they are.
   */
  async settled(): Promise<void> {
    while (this.inFlight.length > 0) {
      const batch = this.inFlight;
      this.inFlight = [];
      await Promise.all(batch);
    }
    await Promise.resolve();
  }

  /** Stops holding and handles every request held back, in the order they arrived. */
  release(): void {
    this.holding = false;
    const held = this.heldBack;
    this.heldBack = [];
    for (const handle of held) handle();
  }

  /** Loses every request held back: they are never written, and the page hears nothing of them. */
  lose(): void {
    this.heldBack = [];
  }

  /**
   * Writes one document in a copy of collab's own, joined to the page's by updates both ways, as real collab does.
   * Without it requests are written straight into the page's document, where a position whose letters an undo wrote
   * back still resolves, though in collab's copy, which knows nothing of the page's undo, it does not. Called again
   * for a document opened anew, it loads the copy into it.
   * @param name - The document's name.
   */
  keepCopy(name: string): void {
    const copy = this.copies.get(name) ?? new Y.Doc();
    this.copies.set(name, copy);
    const page = getDoc(name);
    Y.applyUpdate(page, Y.encodeStateAsUpdate(copy), FAKE_COLLAB_ORIGIN);
    Y.applyUpdate(copy, Y.encodeStateAsUpdate(page), FROM_PAGE);
    /**
     * The page's change reaches collab.
     * @param update - The change.
     * @param origin - Who made it.
     */
    const up = (update: Uint8Array, origin: unknown): void => {
      if (origin !== FAKE_COLLAB_ORIGIN) Y.applyUpdate(copy, update, FROM_PAGE);
    };
    /**
     * Collab's change reaches the page.
     * @param update - The change.
     * @param origin - Who made it.
     */
    const down = (update: Uint8Array, origin: unknown): void => {
      if (origin !== FROM_PAGE) Y.applyUpdate(page, update, FAKE_COLLAB_ORIGIN);
    };
    page.on('update', up);
    copy.on('update', down);
    page.on('destroy', () => copy.off('update', down));
  }

  /** Back to a fresh collab: default caller, no requests, no refusal, no holding, no connections, no copies. */
  reset(): void {
    this.caller = { userId: 'u1', role: 'editor' };
    this.requests.length = 0;
    this.refusal = null;
    this.holding = false;
    this.heldBack = [];
    this.providers.clear();
    this.copies.clear();
    this.inFlight = [];
  }

  /**
   * The request types received so far.
   * @returns Them, in order.
   */
  types(): string[] {
    return this.requests.map((request) => request.type);
  }

  /**
   * Write one request and say how it went.
   * @param name - The document's name.
   * @param message - The request.
   * @param message.type - Its type.
   * @param message.payload - Its payload.
   * @returns The answer, without its id.
   */
  private async answer(
    name: string,
    message: { type: string; payload: Record<string, unknown> },
  ): Promise<{ ok: true; result?: Record<string, unknown> } | { ok: false; error: { code: string; message: string } }> {
    try {
      if (this.refusal !== null) throw new Refusal(this.refusal.code, this.refusal.message);
      if (!canComment(this.caller.role)) throw new Refusal('FORBIDDEN', 'This role cannot write annotations');
      const doc = this.copies.get(name) ?? getDoc(name);
      let result: Record<string, unknown> | undefined;
      let pending: Promise<unknown> = Promise.resolve();
      doc.transact(() => {
        const outcome = this.write(doc, message.type, message.payload);
        result = outcome.result;
        pending = outcome.pending;
      }, FAKE_COLLAB_ORIGIN);
      await pending;
      return result === undefined ? { ok: true } : { ok: true, result };
    } catch (err) {
      if (err instanceof Refusal) return { ok: false, error: { code: err.code, message: err.message } };
      if (err instanceof Error && err.message === 'Not authorized') return { ok: false, error: { code: 'FORBIDDEN', message: err.message } };
      return { ok: false, error: { code: 'INTERNAL', message: err instanceof Error ? err.message : String(err) } };
    }
  }

  /**
   * Write one request into its document, as collab's `write` does.
   * @param doc - The document.
   * @param type - The request type.
   * @param payload - Its payload.
   * @returns What it produced.
   * @throws {Refusal} When the target refuses it.
   */
  private write(doc: Y.Doc, type: string, payload: Record<string, unknown>): { result?: Record<string, unknown>; pending: Promise<unknown> } {
    const done = { pending: Promise.resolve() as Promise<unknown> };
    const p = payload as Record<string, never>;
    switch (type) {
      case 'annotation:sticky:create': {
        const id = crypto.randomUUID();
        const entry = new Y.Map<unknown>();
        doc.getMap(CANVAS_NODES_KEY).set(id, entry);
        entry.set('id', id);
        entry.set('type', 'annotation');
        entry.set('position', { ...(payload.position as { x: number; y: number }) });
        const data = new Y.Map<unknown>();
        entry.set('data', data);
        data.set('name', ANNOTATION_DEFAULT_NAME);
        data.set('createdAt', Date.now());
        data.set('createdBy', this.caller.userId);
        data.set('locked', false);
        data.set('attachments', []);
        data.set('content', payload.body);
        data.set('replies', new Y.Array<Y.Map<unknown>>());
        return { ...done, result: { nodeId: id } };
      }
      case 'annotation:sticky:reply': {
        const reply = new Y.Map<unknown>();
        (this.sticky(doc, p.nodeId).get('replies') as Y.Array<Y.Map<unknown>>).push([reply]);
        reply.set('id', crypto.randomUUID());
        reply.set('content', payload.body);
        reply.set('createdBy', this.caller.userId);
        reply.set('createdAt', Date.now());
        return done;
      }
      case 'annotation:sticky:edit': {
        const data = this.sticky(doc, p.nodeId);
        const target = payload.replyId === undefined ? data : this.reply(data, p.replyId).reply;
        if (!this.over(target.get('createdBy')).canEdit) throw new Refusal('FORBIDDEN', 'Only the author rewrites it');
        target.set('content', payload.body);
        target.set('editedAt', Date.now());
        return done;
      }
      case 'annotation:sticky:delete': {
        const data = this.sticky(doc, p.nodeId);
        if (payload.replyId === undefined) {
          if (!this.over(data.get('createdBy')).canDelete) throw new Refusal('FORBIDDEN', 'Only the author or the owner removes it');
          doc.getMap(CANVAS_NODES_KEY).delete(p.nodeId);
          return done;
        }
        const { replies, index, reply } = this.reply(data, p.replyId);
        if (!this.over(reply.get('createdBy')).canDelete) throw new Refusal('FORBIDDEN', 'Only the author or the owner removes it');
        replies.delete(index, 1);
        return done;
      }
      case 'annotation:thread:create':
        return this.createThread(doc, payload);
      case 'annotation:comment:add':
        return { pending: this.store(doc, p.target).addComment({ threadId: p.threadId, comment: { body: p.body } }) };
      case 'annotation:comment:update':
        return { pending: this.store(doc, p.target).updateComment({ threadId: p.threadId, commentId: p.commentId, comment: { body: p.body } }) };
      case 'annotation:comment:delete':
        return { pending: this.store(doc, p.target).deleteComment({ threadId: p.threadId, commentId: p.commentId }) };
      case 'annotation:thread:resolve':
      case 'annotation:thread:unresolve':
      case 'annotation:thread:delete': {
        const target = payload.target as Target;
        const store = this.store(doc, target);
        const threadId = p.threadId as string;
        const pending =
          type === 'annotation:thread:resolve'
            ? store.resolveThread({ threadId })
            : type === 'annotation:thread:unresolve'
              ? store.unresolveThread({ threadId })
              : store.deleteThread({ threadId });
        if (target.surface === 'document') rekeyMarks(doc, threadId, type !== 'annotation:thread:unresolve');
        return { pending };
      }
      default:
        throw new Refusal('INVALID_INPUT', `Unknown request ${type}`);
    }
  }

  /**
   * The caller's rights over something someone wrote.
   * @param authorId - Its author.
   * @returns The rights.
   */
  private over(authorId: unknown): { canEdit: boolean; canDelete: boolean } {
    return annotationRights({ role: this.caller.role, viewerId: this.caller.userId, authorId: typeof authorId === 'string' ? authorId : '' });
  }

  /**
   * A live, unlocked sticky's data map.
   * @param doc - The canvas document.
   * @param nodeId - The node.
   * @returns Its data map.
   * @throws {Refusal} When it is missing, not a sticky, or locked.
   */
  private sticky(doc: Y.Doc, nodeId: string): Y.Map<unknown> {
    const entry = doc.getMap<Y.Map<unknown>>(CANVAS_NODES_KEY).get(nodeId);
    const data = entry instanceof Y.Map && entry.get('type') === 'annotation' ? entry.get('data') : undefined;
    if (!(data instanceof Y.Map)) throw new Refusal('NOT_FOUND', 'No such sticky');
    if (data.get('locked') === true) throw new Refusal('CONFLICT', 'The sticky is locked');
    return data as Y.Map<unknown>;
  }

  /**
   * One reply on a sticky.
   * @param data - The sticky's data map.
   * @param replyId - The reply.
   * @returns The replies, its index and it.
   * @throws {Refusal} When there is no such reply.
   */
  private reply(data: Y.Map<unknown>, replyId: string): { replies: Y.Array<Y.Map<unknown>>; index: number; reply: Y.Map<unknown> } {
    const replies = data.get('replies') as Y.Array<Y.Map<unknown>>;
    const index = replies.toArray().findIndex((r) => r.get('id') === replyId);
    if (index === -1) throw new Refusal('NOT_FOUND', 'No such reply');
    return { replies, index, reply: replies.get(index) };
  }

  /**
   * The thread store over a target's map, writing as the caller.
   * @param doc - The document.
   * @param target - Where the threads live.
   * @returns The store.
   * @throws {Refusal} When a media node takes no threads or is locked.
   */
  private store(doc: Y.Doc, target: Target): YjsThreadStore {
    let threads: Y.Map<unknown>;
    if (target.surface === 'document') threads = documentCommentThreads(doc);
    else if (target.surface === 'motion') threads = webAnimationAnnotationThreads(doc);
    else {
      const entry = doc.getMap<Y.Map<unknown>>(CANVAS_NODES_KEY).get(target.nodeId ?? '');
      const data = entry instanceof Y.Map ? entry.get('data') : undefined;
      const map = data instanceof Y.Map ? data.get(MEDIA_ANNOTATION_THREADS_KEY) : undefined;
      if (!(data instanceof Y.Map) || !(map instanceof Y.Map)) throw new Refusal('NOT_FOUND', 'This node takes no annotations');
      if (data.get('locked') === true) throw new Refusal('CONFLICT', 'The node is locked');
      threads = map as Y.Map<unknown>;
    }
    return new YjsThreadStore(this.caller.userId, threads as never, new CallerAuth(this.caller));
  }

  /**
   * Open a thread and, on a document, mark its words.
   * @param doc - The document.
   * @param payload - The request's payload.
   * @returns The new thread's id.
   * @throws {Refusal} When the store wrote nothing.
   */
  private createThread(doc: Y.Doc, payload: Record<string, unknown>): { result: Record<string, unknown>; pending: Promise<unknown> } {
    const target = payload.target as Target;
    const store = this.store(doc, target);
    const threads = (store as unknown as { threadsYMap: Y.Map<unknown> }).threadsYMap;
    const before = new Set(threads.keys());
    const pending = store.createThread({
      initialComment: { body: payload.body as never, ...(payload.commentMetadata === undefined ? {} : { metadata: payload.commentMetadata }) },
      ...(payload.threadMetadata === undefined ? {} : { metadata: payload.threadMetadata }),
    });
    const threadId = [...threads.keys()].find((key) => !before.has(key));
    if (threadId === undefined) {
      pending.catch(() => undefined);
      throw new Refusal('FORBIDDEN', 'The thread was not written');
    }
    if (target.surface === 'document') {
      for (const segment of target.segments ?? []) {
        const start = resolve(doc, segment.start);
        const end = resolve(doc, segment.end);
        if (start === null || end === null || start.type !== end.type || start.index >= end.index) continue;
        const { key, value } = commentMarkAttribute(threadId, false);
        start.type.format(start.index, end.index - start.index, { [key]: value });
      }
    }
    return { result: { threadId }, pending };
  }
}

/** The one collab every test file shares; reset it between cases that care. */
export const fakeCollab = new FakeCollab();

/**
 * The connection registry with every Space document's connection answered by {@link fakeCollab}.
 * @param actual - The real module.
 * @returns The module, `readDocProvider` replaced.
 */
export function withFakeCollab<T extends object>(actual: T): T {
  return { ...actual, readDocProvider: (name: string) => fakeCollab.providerFor(name) };
}

let opened = 0;

/**
 * A fresh document Space's document, opened under a name of its own so its comment store can send.
 * @returns The document.
 */
export function newSpaceDoc(): Y.Doc {
  opened += 1;
  return getDoc(docName.documentSpace('p', `fake-collab-${String(opened)}`));
}
