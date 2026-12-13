// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * A thread store that reads threads from the Space document and has collab
 * write them (inner#2291).
 *
 * The shape is BlockNote's own `RESTYjsThreadStore`: reads come from the Yjs
 * map through `YjsThreadStoreBase`, and every write goes to the server, which
 * checks the writer and writes the map. Here the server is collab, reached
 * with an annotation request on the Space document's own connection, so a
 * Commenter, whose connection is read-only, can comment. The written thread
 * reaches the page as an ordinary document update.
 */

import type { CommentBody, CommentData, ThreadData, ThreadStoreAuth } from '@blocknote/core/comments';
import { YjsThreadStoreBase } from '@blocknote/core/yjs';
import type * as Y from 'yjs';
import type { AnnotationThreadTarget } from '@breatic/shared';
import { AnnotationRpcUnanswered, sendAnnotationWrite, type AnnotationWrite } from '@web/data/yjs/annotation-rpc-client';
import { docNameOf } from '@web/data/yjs/manager';

/** One run of words a new document thread marks: its two ends, as `Y.encodeRelativePosition` in base64. */
export interface ThreadSegment {
  readonly start: string;
  readonly end: string;
}

/** A comment body as the request carries it: BlockNote's body, in the shape the write box makes (`asCommentBody`). */
type WireBody = Extract<AnnotationWrite, { type: 'annotation:comment:add' }>['payload']['body'];

/** A comment that is not deleted, as BlockNote's stores answer a new one. */
type LiveComment = Extract<CommentData, { deletedAt?: undefined }>;

/** What opening a thread takes, as BlockNote's stores take it. */
interface CreateThreadOptions {
  initialComment: { body: CommentBody; metadata?: unknown };
  metadata?: unknown;
}

/** The thread store every annotation surface writes through. */
export class CollabThreadStore extends YjsThreadStoreBase {
  /**
   * Build a store over one thread map.
   * @param userId - Who is writing; only labels what this page shows before collab's write arrives.
   * @param doc - The Space document holding the map; its name says which Space and connection.
   * @param threads - The thread map.
   * @param target - Where the threads live, sent with every write.
   * @param auth - Who may do what, asked by the comment UI.
   */
  constructor(
    private readonly userId: string,
    private readonly doc: Y.Doc,
    threads: Y.Map<unknown>,
    private readonly target: AnnotationThreadTarget,
    auth: ThreadStoreAuth,
  ) {
    // BlockNote types its map with its own copy of Yjs's declarations.
    super(threads as never, auth);
  }

  /**
   * Send one write about this store's threads.
   * @param write - The request.
   * @returns What collab answered with.
   * @throws {AnnotationRpcUnanswered} When the document is not open or nothing answered.
   * @throws {Error} When collab refused it, as `AnnotationWriteRefused`.
   */
  private async send(write: AnnotationWrite): Promise<unknown> {
    const name = docNameOf(this.doc);
    if (name === null) throw new AnnotationRpcUnanswered('The Space document is not open');
    return sendAnnotationWrite(name, write);
  }

  /**
   * The request opening a thread.
   * @param options - The first comment and the thread's metadata.
   * @param segments - The runs to mark, on a document.
   * @returns The write.
   */
  private createWrite(options: CreateThreadOptions, segments?: ReadonlyArray<ThreadSegment>): AnnotationWrite {
    const target = segments === undefined ? this.target : { ...this.target, segments: [...segments] };
    return {
      type: 'annotation:thread:create',
      payload: {
        target,
        body: options.initialComment.body,
        ...(options.metadata === undefined ? {} : { threadMetadata: options.metadata }),
        ...(options.initialComment.metadata === undefined ? {} : { commentMetadata: options.initialComment.metadata }),
      },
    } as AnnotationWrite;
  }

  /**
   * The request replying in a thread.
   * @param threadId - The thread.
   * @param body - What the reply says.
   * @returns The write.
   */
  private replyWrite(threadId: string, body: CommentBody): AnnotationWrite {
    return { type: 'annotation:comment:add', payload: { target: this.target, threadId, body: body as WireBody } };
  }

  /**
   * The request rewriting a comment.
   * @param threadId - The thread.
   * @param commentId - The comment.
   * @param body - What it says now.
   * @returns The write.
   */
  private rewriteWrite(threadId: string, commentId: string, body: CommentBody): AnnotationWrite {
    return { type: 'annotation:comment:update', payload: { target: this.target, threadId, commentId, body: body as WireBody } };
  }

  /** Marking words is part of opening a document thread here (`createThreadOn`). */
  public addThreadToDocument = undefined;

  /**
   * Open a thread.
   * @param options - The first comment and the thread's metadata.
   * @returns The thread.
   * @throws {Error} When collab refused it or did not answer.
   */
  public createThread = (options: CreateThreadOptions): Promise<ThreadData> => this.createThreadOn(options);

  /**
   * Open a thread, on a document marking the given runs of words.
   * @param options - The first comment and the thread's metadata.
   * @param segments - The runs to mark, on a document.
   * @returns The thread: as the document holds it once collab's write has arrived, else as sent.
   * @throws {Error} When collab refused it or did not answer.
   */
  public createThreadOn = async (options: CreateThreadOptions, segments?: ReadonlyArray<ThreadSegment>): Promise<ThreadData> => {
    const result = (await this.send(this.createWrite(options, segments))) as { threadId: string };
    if (this.threadsYMap.has(result.threadId)) return this.getThread(result.threadId);
    const now = new Date();
    const comment = this.sentComment(options.initialComment.body, options.initialComment.metadata);
    return { type: 'thread', id: result.threadId, createdAt: now, updatedAt: now, comments: [comment], resolved: false, metadata: options.metadata };
  };

  /**
   * Reply in a thread.
   * @param options - The thread and the reply.
   * @param options.comment - The reply.
   * @param options.comment.body - What it says.
   * @param options.threadId - The thread.
   * @returns The reply as sent.
   * @throws {Error} When collab refused it or did not answer.
   */
  public addComment = async (options: { comment: { body: CommentBody }; threadId: string }): Promise<LiveComment> => {
    await this.send(this.replyWrite(options.threadId, options.comment.body));
    return this.sentComment(options.comment.body, undefined);
  };

  /**
   * The request opening a thread is, for a box that hands its new notes to the send queue (inner#2291 design 7.1).
   * @param options - The first comment and the thread's metadata.
   * @param segments - The runs to mark, on a document.
   * @returns The Space document and the write, or null while the document is not open.
   */
  public threadRequest(options: CreateThreadOptions, segments?: ReadonlyArray<ThreadSegment>): { docName: string; write: AnnotationWrite } | null {
    const name = docNameOf(this.doc);
    return name === null ? null : { docName: name, write: this.createWrite(options, segments) };
  }

  /**
   * The request a reply in a thread is, for a box that hands its replies to the send queue (inner#2291 design 7.1).
   * @param threadId - The thread.
   * @param body - What the reply says.
   * @returns The Space document and the write, or null while the document is not open.
   */
  public replyRequest(threadId: string, body: CommentBody): { docName: string; write: AnnotationWrite } | null {
    const name = docNameOf(this.doc);
    return name === null ? null : { docName: name, write: this.replyWrite(threadId, body) };
  }

  /**
   * The request rewriting a comment is, for a box that hands it to the send queue (inner#2291 design 7.1).
   * @param threadId - The thread.
   * @param commentId - The comment.
   * @param body - What it says now.
   * @returns The Space document and the write, or null while the document is not open.
   */
  public rewriteRequest(threadId: string, commentId: string, body: CommentBody): { docName: string; write: AnnotationWrite } | null {
    const name = docNameOf(this.doc);
    return name === null ? null : { docName: name, write: this.rewriteWrite(threadId, commentId, body) };
  }

  /**
   * Rewrite a comment.
   * @param options - The thread, the comment and its new body.
   * @param options.comment - The new comment.
   * @param options.comment.body - What it says now.
   * @param options.threadId - The thread.
   * @param options.commentId - The comment.
   * @throws {Error} When collab refused it or did not answer.
   */
  public updateComment = async (options: { comment: { body: CommentBody }; threadId: string; commentId: string }): Promise<void> => {
    await this.send(this.rewriteWrite(options.threadId, options.commentId, options.comment.body));
  };

  /**
   * Remove a comment.
   * @param options - The thread and the comment.
   * @param options.threadId - The thread.
   * @param options.commentId - The comment.
   * @throws {Error} When collab refused it or did not answer.
   */
  public deleteComment = async (options: { threadId: string; commentId: string }): Promise<void> => {
    await this.send({ type: 'annotation:comment:delete', payload: { target: this.target, threadId: options.threadId, commentId: options.commentId } });
  };

  /**
   * Remove a thread.
   * @param options - The thread.
   * @param options.threadId - The thread.
   * @throws {Error} When collab refused it or did not answer.
   */
  public deleteThread = async (options: { threadId: string }): Promise<void> => {
    await this.send({ type: 'annotation:thread:delete', payload: { target: this.target, threadId: options.threadId } });
  };

  /**
   * Settle a thread.
   * @param options - The thread.
   * @param options.threadId - The thread.
   * @throws {Error} When collab refused it or did not answer.
   */
  public resolveThread = async (options: { threadId: string }): Promise<void> => {
    await this.send({ type: 'annotation:thread:resolve', payload: { target: this.target, threadId: options.threadId } });
  };

  /**
   * Reopen a thread.
   * @param options - The thread.
   * @param options.threadId - The thread.
   * @throws {Error} When collab refused it or did not answer.
   */
  public unresolveThread = async (options: { threadId: string }): Promise<void> => {
    await this.send({ type: 'annotation:thread:unresolve', payload: { target: this.target, threadId: options.threadId } });
  };

  /**
   * Reactions are off in this product.
   * @returns A rejection.
   */
  public addReaction = (): Promise<void> => Promise.reject(new Error('Reactions are not supported'));

  /**
   * Reactions are off in this product.
   * @returns A rejection.
   */
  public deleteReaction = (): Promise<void> => Promise.reject(new Error('Reactions are not supported'));

  /**
   * A comment as this page sent it, before collab's write arrives.
   * @param body - What it says.
   * @param metadata - Its metadata.
   * @returns The comment.
   */
  private sentComment(body: CommentBody, metadata: unknown): LiveComment {
    const now = new Date();
    return { type: 'comment', id: '', userId: this.userId, createdAt: now, updatedAt: now, reactions: [], metadata, body };
  }
}
