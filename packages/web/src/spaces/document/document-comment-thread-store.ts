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
import { AnnotationWriteRefused } from '@web/data/yjs/annotation-rpc-client';
import { docNameOf } from '@web/data/yjs/manager';
import { checkAdd, writeSpaceDoc, type SpaceWriteKind, type SpaceWriteResult } from '@web/data/yjs/space-write';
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

/** What each thread store write produces in Yjs (inner#1790, design 5.2). */
const WRITE_KINDS: ReadonlyArray<readonly [keyof CollabThreadStore, SpaceWriteKind]> = [
  ['createThread', 'add'],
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
  for (const [method, kind] of [...WRITE_KINDS, ['createThreadOn', 'add'] as const]) {
    const write = methods[method]!;
    methods[method] = (...args: unknown[]): Promise<unknown> => {
      const name = docNameOf(doc);
      if (name === null) return write(...args);
      let written: Promise<unknown> = Promise.resolve(undefined);
      const result = writeSpaceDoc(name, { kind }, () => {
        written = write(...args);
      });
      return result.ok ? written : Promise.reject(new SpaceFullError());
    };
  }
  return store;
}

/**
 * The send-queue group a thread's replies wait in.
 * @param store - The thread store.
 * @param threadId - The thread.
 * @returns The group, or null for a store that does not write through collab or a document not open.
 */
export function threadReplyGroup(store: object, threadId: string): string | null {
  if (!(store instanceof CollabThreadStore)) return null;
  const doc = storeDocs.get(store);
  const name = doc === undefined ? null : docNameOf(doc);
  return name === null ? null : annotationSendGroup(name, `thread:${threadId}`);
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
 * Hand a reply to the send queue (inner#2291 design 7.1), behind the Space's size, so the box can take the next one.
 * @param store - The thread store.
 * @param reply - The reply.
 * @returns Whether it was handed over; false for blank words, a full Space (which said so) or a document not open.
 */
export function postThreadReply(store: object, reply: ThreadReply): boolean {
  const body = reply.body.trim();
  if (body === '' || !(store instanceof CollabThreadStore)) return false;
  if (!checkCommentAdd(store, true).ok) return false;
  const request = store.replyRequest(reply.threadId, asCommentBody(body) as CommentBody);
  if (request === null) {
    toast.error(reply.failedMessage);
    return false;
  }
  postAnnotation({
    docName: request.docName,
    group: annotationSendGroup(request.docName, `thread:${reply.threadId}`),
    write: request.write,
    text: body,
    failedMessage: reply.failedMessage,
    ...(reply.onLanded === undefined ? {} : { onLanded: reply.onLanded }),
  });
  return true;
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
