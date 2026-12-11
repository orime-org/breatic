// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The thread store, wired to one document (#18, design §4.2 · §4.3).
 *
 * Threads live in the same Y.Doc as the body, under the key
 * `documentCommentThreads` owns, so one collab connection carries both and a
 * thread cannot arrive without the text it points at. Collab writes them on
 * the writer's behalf (`CollabThreadStore`, inner#2291), so a Commenter's
 * read-only connection still comments.
 *
 * The library's extension is what computes `threadPositions`, the table the
 * panel reads to leave out a thread whose words are gone (§9), so it has to be registered even though none of its
 * React components are used — those need a components context that only
 * `BlockNoteView` provides (§4.3).
 *
 * WHAT THE LIBRARY WILL NOT DO. `addThreadToDocument` is `undefined`: the
 * words a thread is about travel with the request that opens it
 * (`CollabThreadStore.createThreadOn`), and collab marks them, which is what
 * lets a block entry hand in a range the library's `setMark` fallback could
 * never reach (§6).
 */

import type { ExtensionFactoryInstance } from '@blocknote/core';
import { CommentsExtension, type CommentBody } from '@blocknote/core/comments';
import type * as Y from 'yjs';

import { documentCommentThreads } from '@breatic/shared';

import type { UserSummary } from '@web/data/api/users';
import { usersApi } from '@web/data/api/users';
import { AnnotationWriteRefused, type AnnotationWrite, type AnnotationWriteResult } from '@web/data/yjs/annotation-rpc-client';
import { docNameOf } from '@web/data/yjs/manager';
import { checkAdd, checkWrite, type SpaceWriteKind, type SpaceWriteResult } from '@web/data/yjs/space-write';
import { CollabThreadStore } from '@web/spaces/document/collab-thread-store';
import { annotationSendGroup, postAnnotation } from '@web/stores/annotation-send-queue';
import { asCommentBody } from '@web/spaces/document/document-comment-extension';
import { toast } from '@web/lib/toast';
import {
  documentCommentAuth,
  type DocumentCommentAuthInput,
} from '@web/spaces/document/document-comment-auth';

/** A comment author as the library holds one. */
interface CommentUser {
  /** The account id, which is what a comment stores. */
  readonly id: string;
  /** The display name; the library's own field name for it. */
  readonly username: string;
  /** Their avatar, absent for an account that has none. */
  readonly avatarUrl: string | undefined;
}

/**
 * A comment write the Space's size refused (inner#1790): full, over its
 * ceiling, or being rebuilt. Any toast has been shown; whoever awaited the
 * write keeps what the user wrote.
 */
export class SpaceFullError extends Error {
  /** Names the error. */
  constructor() {
    super('the Space is full');
    this.name = 'SpaceFullError';
  }
}

/**
 * The size class of what collab writes for each thread store call (inner#1790, design 5.2). `createThread` goes
 * through `createThreadOn`, which is checked once.
 */
const WRITE_KINDS: ReadonlyArray<readonly [keyof CollabThreadStore, SpaceWriteKind]> = [
  ['createThreadOn', 'add'],
  ['addComment', 'add'],
  // The body is new text the user wrote, of any length.
  ['updateComment', 'add'],
  ['addReaction', 'add'],
  ['resolveThread', 'edit'],
  ['unresolveThread', 'edit'],
  // Collab removes it even from a full Space.
  ['deleteComment', 'remove'],
  ['deleteThread', 'remove'],
  ['deleteReaction', 'remove'],
];

/** The document each size-gated store writes. */
const storeDocs = new WeakMap<object, Y.Doc>();

/**
 * Whether a size-gated store may add now, before a write that follows a
 * round trip.
 * @param store - The store.
 * @param notify - Show the refusal toast.
 * @returns Whether it may, or why not.
 */
export function checkCommentAdd(store: object, notify: boolean): SpaceWriteResult {
  const doc = storeDocs.get(store);
  const name = doc === undefined ? null : docNameOf(doc);
  return name === null ? { ok: true } : checkAdd(name, { notify });
}

/**
 * Puts every write of a thread store behind the Space's size, so a full Space
 * says so before anything is sent; a refused write rejects with
 * {@link SpaceFullError}. Collab checks the size again when it writes.
 * Document comments, media annotations and Motion annotations share it.
 * @param store - The store; its methods are replaced in place.
 * @param doc - The document the threads live in.
 * @returns The same store.
 */
export function sizeGated(store: CollabThreadStore, doc: Y.Doc): CollabThreadStore {
  storeDocs.set(store, doc);
  const methods = store as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>;
  for (const [method, kind] of WRITE_KINDS) {
    const write = methods[method]!;
    methods[method] = (...args: unknown[]): Promise<unknown> => {
      const name = docNameOf(doc);
      // Collab writes it; this only asks the Space's size before the request goes.
      if (name !== null && !checkWrite(name, { kind }).ok) return Promise.reject(new SpaceFullError());
      return write(...args);
    };
  }
  return store;
}

/**
 * The send-queue group of one target in a thread store's document.
 * @param store - The thread store.
 * @param target - The target: {@link NEW_THREADS}, {@link repliesTo} or {@link rewriteOf}.
 * @returns The group, or null for a store that does not write through collab or a document not open.
 */
export function threadSendGroup(store: object, target: string): string | null {
  if (!(store instanceof CollabThreadStore)) return null;
  const doc = storeDocs.get(store);
  const name = doc === undefined ? null : docNameOf(doc);
  return name === null ? null : annotationSendGroup(name, target);
}

/** The target new threads wait under. */
export const NEW_THREADS = 'new-threads';

/**
 * The target a thread's replies wait under.
 * @param threadId - The thread.
 * @returns The target.
 */
export function repliesTo(threadId: string): string {
  return `thread:${threadId}`;
}

/**
 * The target a comment's rewrite waits under.
 * @param commentId - The comment.
 * @returns The target.
 */
export function rewriteOf(commentId: string): string {
  return `rewrite:${commentId}`;
}

/** A write a box hands the send queue. */
export interface ThreadPost {
  target: string;
  /** The request it is; null while the document is not open. */
  request: (store: CollabThreadStore) => { docName: string; write: AnnotationWrite } | null;
  /** What the note says. */
  text: string;
  /** Where it points, for a list that shows it with its time. */
  label?: string;
  /** What an unanswered send says. */
  failedMessage: string;
  /** What follows its landing: its notices, its selection. */
  onLanded?: (result: AnnotationWriteResult) => void;
}

/**
 * Hand a write to the send queue (inner#2291 design 7.1), behind the Space's size, so its box can close or take the next one.
 * @param store - The thread store.
 * @param post - The write.
 * @returns Its id in the queue; null for blank words, a full Space (which said so) or a document not open.
 */
export function postThreadWrite(store: object, post: ThreadPost): string | null {
  if (post.text === '' || !(store instanceof CollabThreadStore)) return null;
  if (!checkCommentAdd(store, true).ok) return null;
  const request = post.request(store);
  const group = threadSendGroup(store, post.target);
  if (request === null || group === null) {
    toast.error(post.failedMessage);
    return null;
  }
  return postAnnotation({
    docName: request.docName,
    group,
    write: request.write,
    text: post.text,
    ...(post.label === undefined ? {} : { label: post.label }),
    failedMessage: post.failedMessage,
    ...(post.onLanded === undefined ? {} : { onLanded: post.onLanded }),
  });
}

/** A reply a card hands the send queue. */
export interface ThreadReply {
  threadId: string;
  body: string;
  /** What an unanswered send says. */
  failedMessage: string;
  /** What follows its landing: its notices. */
  onLanded?: () => void;
}

/**
 * Hand a reply to the send queue, as {@link postThreadWrite} does.
 * @param store - The thread store.
 * @param reply - The reply.
 * @returns Whether it was handed over; false for blank words, a full Space (which said so) or a document not open.
 */
export function postThreadReply(store: object, reply: ThreadReply): boolean {
  const text = reply.body.trim();
  return postThreadWrite(store, {
    target: repliesTo(reply.threadId),
    request: (at) => at.replyRequest(reply.threadId, asCommentBody(text) as CommentBody),
    text,
    failedMessage: reply.failedMessage,
    ...(reply.onLanded === undefined ? {} : { onLanded: reply.onLanded }),
  }) !== null;
}

/**
 * Whether a failed comment write has already told the user why: the Space's
 * size, or collab's refusal (inner#2291). Anything else is the caller's to announce.
 * @param err - What the write rejected with.
 * @returns True when a toast has said it.
 */
export function alreadyAnnounced(err: unknown): boolean {
  return err instanceof SpaceFullError || err instanceof AnnotationWriteRefused;
}

/** What a caller has to supply to wire comments to a document. */
export interface DocumentCommentsOptions {
  /** The document Space's Y.Doc, holding the body and the threads. */
  readonly doc: Y.Doc;
  /**
   * Who is reading, asked afresh for every auth answer.
   *
   * A reading rather than a value because the editor is built once per
   * document and outlives a Space-tab switch, while a role does not (A17).
   */
  readonly readWho: () => DocumentCommentAuthInput;
}

/**
 * Maps accounts onto the shape the library reads.
 *
 * Not an identity mapping: the library reads `username` and the account calls
 * the same thing `name` (`UserSummary`, which already falls back to the email
 * local part for somebody mid-onboarding).
 * @param accounts - The profiles the account endpoint answered with.
 * @returns The same people in the library's shape.
 */
export function toCommentUsers(
  accounts: readonly UserSummary[],
): readonly CommentUser[] {
  return accounts.map((account) => ({
    id: account.id,
    username: account.name,
    avatarUrl: account.avatarUrl,
  }));
}

/**
 * Resolves comment authors, straight from the account.
 *
 * The account endpoint rather than the project roster, for the reason
 * `useUserProfiles` gives: a comment keeps its author's name after they leave
 * the project, and the roster cannot say what it no longer holds. It omits
 * only soft-deleted accounts, and the library then has no entry for them —
 * which the panel renders as not knowing who.
 *
 * The library caches, de-duplicates and merges concurrent calls itself
 * (`createUserStore`), so this asks for exactly the ids it is handed.
 * @param userIds - The ids the library has no entry for yet.
 * @returns Those it could resolve.
 * @throws {ApiException} When the request fails.
 */
async function resolveCommentUsers(
  userIds: string[],
): Promise<readonly CommentUser[]> {
  return toCommentUsers(await usersApi.getByIds(userIds));
}

/**
 * Builds the comments extension for one document.
 *
 * `CommentsExtension` is called rather than wrapped: the factory stamps its
 * own identity onto the instance it builds, and `editor.getExtension` matches
 * on that stamp. Wrapping it in another `createExtension` registers the
 * extension but under the wrapper's identity, so `getExtension` answers
 * nothing and the position table becomes unreachable — measured.
 * @param options - The document, and who is reading it.
 * @returns The extension, for the assembly to register.
 */
export function documentCommentsExtension(
  options: DocumentCommentsOptions,
): ExtensionFactoryInstance {
  // The author id is the one place the library takes a value rather than
  // asking: it is stamped onto every comment this client writes, and the
  // store keeps the one it was built with. That is the right reading anyway —
  // who is at the keyboard does not change while a Space is open, whereas
  // what they are allowed to do does.
  const store = sizeGated(new CollabThreadStore(
    options.readWho().viewerId ?? '',
    options.doc,
    documentCommentThreads(options.doc),
    { surface: 'document' },
    documentCommentAuth(options.readWho),
  ), options.doc);

  return CommentsExtension({
    threadStore: store,
    resolveUsers: resolveCommentUsers,
  } as never) as unknown as ExtensionFactoryInstance;
}
