// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Posting a comment: `commentOn` for any caller that says where, and
 * `postDraft` for the user's own draft (#18, A1 · A2 · A21; inner#1509),
 * which goes to the send queue (inner#2291 design 7.1).
 *
 * Two steps in this order, because the thread's id is what the mark carries:
 * create the thread, then mark the words. The library does not offer the
 * second step — `YjsThreadStore.addThreadToDocument` is `undefined`, its own
 * comment saying the store does not support it — and the fallback it would
 * otherwise use is `setMark` on the current selection, which the block entry
 * has no way to hand a range to (design §6.1).
 *
 * Writing it here is what makes every entry one operation: the bubble bar
 * opens the draft on the user's selection and the block handle opens it on
 * `selectionOverBlockContent`, both posting through `postDraft`, and an
 * Agent proposal landing calls `commentOn` with the range it aims at. Both
 * ask `requestOf`, and from there on they are identical — which is what A2 asks for, a whole-block
 * comment reading the same as selecting that block's text by hand.
 *
 * WHERE `postDraft` TAKES THE RANGE FROM: the draft plugin, as it stands at
 * the moment of posting. The plugin is the one thing that has
 * carried that range across every edit since the draft opened, and reading it
 * here closes a gap a caller cannot — a peer's deletion can arrive between
 * React rendering the draft card and the user pressing post, and a range read
 * at render time would be stale by then. A gone range posts nothing and the
 * caller says why (A21).
 */

import { CommentsExtension, type CommentBody, type ThreadData } from '@blocknote/core/comments';
import type { EditorState } from '@tiptap/pm/state';
import { toBase64 } from 'lib0/buffer';
import { absolutePositionToRelativePosition as prosemirrorRelativePosition, ySyncPluginKey as prosemirrorSyncKey } from 'y-prosemirror';
import * as Y from 'yjs';

import type { SpaceRefusal } from '@web/data/yjs/space-write';
import { draftRangeIn, mediaDraftIn } from '@web/spaces/document/document-comment-draft-range';
import {
  asCommentBody,
  commentsOn,
} from '@web/spaces/document/document-comment-extension';
import { MEDIA_BLOCK_ID, canCommentOnMedia } from '@web/spaces/document/document-comment-media';
import { CollabThreadStore, type ThreadSegment } from '@web/spaces/document/collab-thread-store';
import { checkCommentAdd, NEW_THREADS, postThreadWrite } from '@web/spaces/document/document-comment-thread-store';

/** The editor surface this needs. */
interface CommentableEditor {
  /** The view, absent until the editor is mounted. */
  readonly prosemirrorView: {
    readonly state: EditorState;
    dispatch(tr: import('@tiptap/pm/state').Transaction): void;
  } | null;
  /**
   * The registered extension matching this factory.
   * @param extension - The factory to match on.
   */
  getExtension(extension: typeof CommentsExtension): unknown;
}

/** Where a comment goes, read off the body as it stands. */
export type CommentAim = (state: EditorState) => ReadonlyArray<{ from: number; to: number }> | null;

/** A comment on a whole picture, video or audio block, by its id (inner#1316 §5.2). */
export interface MediaAim {
  readonly mediaBlockId: string;
}

/** What a comment carries beside its words: on the thread, and on its first comment. */
export interface CommentMetadata {
  thread?: Record<string, unknown>;
  comment?: Record<string, unknown>;
}

/**
 * Whether an aim found words to mark: a block with no text gives no ranges.
 * @param ranges - What the aim read off the body.
 * @returns True when there is at least one range.
 */
function somewhere(ranges: ReturnType<CommentAim>): ranges is NonNullable<ReturnType<CommentAim>> {
  return ranges !== null && ranges.length > 0;
}

/** A thread ready to be opened: the store it goes to and what the store takes. */
interface ThreadRequest {
  store: CollabThreadStore;
  options: Parameters<CollabThreadStore['createThreadOn']>[0];
  segments: ThreadSegment[] | undefined;
}

/**
 * What opening a thread where an aim points takes, read off the body as it stands.
 * @param editor - The document editor, with the comments extension registered.
 * @param body - The first comment, as a comment body.
 * @param aim - Where the comment goes.
 * @param metadata - What the thread and its first comment carry.
 * @returns It, or null when there is nowhere to comment.
 */
function requestOf(editor: CommentableEditor, body: unknown, aim: CommentAim | MediaAim, metadata: CommentMetadata): ThreadRequest | null {
  const view = editor.prosemirrorView;
  if (view === null) return null;
  if (typeof aim === 'function' ? !somewhere(aim(view.state)) : !canCommentOnMedia(view.state.doc, aim.mediaBlockId)) {
    return null;
  }

  const comments = commentsOn(editor);
  if (comments === undefined) return null;
  const store = comments.threadStore;
  if (!(store instanceof CollabThreadStore)) return null;

  // The words go with the request that opens the thread, as relative
  // positions; collab marks them (inner#2291).
  const segments = typeof aim === 'function' ? segmentsOf(view.state, aim(view.state) ?? []) : undefined;
  if (segments !== undefined && segments.length === 0) return null;

  const threadMetadata = typeof aim === 'function' ? metadata.thread : { ...metadata.thread, [MEDIA_BLOCK_ID]: aim.mediaBlockId };
  const options = {
    initialComment: { body: body as CommentBody, ...(metadata.comment === undefined ? {} : { metadata: metadata.comment }) },
    ...(threadMetadata === undefined ? {} : { metadata: threadMetadata }),
  };
  return { store, options, segments };
}

/**
 * Creates a thread and marks the words it is about.
 *
 * The aim is read twice: once to see there is somewhere to comment before
 * anything is created, and again after the thread exists, because creating it
 * was a round trip and the words may have moved or gone meanwhile. Gone, the
 * thread stays in the map with no mark, so the panel leaves it out like any
 * thread whose words are gone -- §9.2's S3.
 *
 * A full Space creates nothing (inner#1790): the thread is an `add`, asked
 * for before anything is written.
 *
 * A media aim writes the block id on the thread and nothing on the body
 * (`document-comment-media.ts`); it needs an uploaded media block with that id.
 * @param editor - The document editor, with the comments extension registered.
 * @param body - The first comment, as a comment body.
 * @param aim - Where the comment goes: words read off the body as it stands,
 *   or a media block by id.
 * @param metadata - What the thread and its first comment carry, if anything.
 * @param options - Options.
 * @param options.notify - Show the size refusal toast (default true).
 * @returns The thread created; null when there was nowhere to comment, or
 *   why the Space's size refused it -- in both cases nothing was created.
 * @throws {Error} Whatever the thread store throws while creating the thread.
 */
export async function commentOn(
  editor: CommentableEditor,
  body: unknown,
  aim: CommentAim | MediaAim,
  metadata: CommentMetadata = {},
  { notify = true }: { notify?: boolean } = {},
): Promise<ThreadData | SpaceRefusal | null> {
  const request = requestOf(editor, body, aim, metadata);
  if (request === null) return null;
  const room = checkCommentAdd(request.store, notify);
  if (!room.ok) return room;
  return request.store.createThreadOn(request.options, request.segments);
}

/**
 * The runs of words a set of ranges covers, as the relative positions collab
 * marks: one run per stretch of consecutive text, since a mention or any other
 * inline node splits a paragraph's text in the shared document.
 * @param state - The editor state.
 * @param ranges - The ranges, in document positions.
 * @returns The runs; empty when the body is not bound to its shared document.
 */
function segmentsOf(state: EditorState, ranges: ReadonlyArray<{ from: number; to: number }>): ThreadSegment[] {
  const binding = (prosemirrorSyncKey.getState(state) as { binding?: { type: Y.XmlFragment; mapping: unknown } } | undefined)?.binding;
  if (binding === undefined) return [];
  /**
   * One position, encoded.
   * @param pos - A document position.
   * @returns Base64 of its relative position.
   */
  const encode = (pos: number): string =>
    toBase64(Y.encodeRelativePosition(prosemirrorRelativePosition(pos, binding.type, binding.mapping as never)));
  const segments: ThreadSegment[] = [];
  for (const { from, to } of ranges) {
    state.doc.nodesBetween(from, to, (node, pos) => {
      if (!node.isTextblock) return true;
      let runStart: number | null = null;
      let offset = pos + 1;
      /**
       * Close the run that ends at `end`, keeping the part inside the range.
       * @param end - Where the run ends.
       */
      const close = (end: number): void => {
        if (runStart === null) return;
        const start = Math.max(runStart, from);
        const stop = Math.min(end, to);
        if (start < stop) segments.push({ start: encode(start), end: encode(stop) });
        runStart = null;
      };
      node.forEach((child) => {
        if (child.isText) runStart ??= offset;
        else close(offset);
        offset += child.nodeSize;
      });
      close(offset);
      return false;
    });
  }
  return segments;
}

/**
 * Where the open draft is aimed.
 * @param state - The editor state.
 * @returns The words or the media block it stands on.
 */
export function draftAim(state: EditorState): CommentAim | MediaAim {
  const mediaBlockId = mediaDraftIn(state);
  return mediaBlockId === null ? (now) => draftRangeIn(now)?.segments ?? null : { mediaBlockId };
}

/**
 * Hands the comment the user wrote in the open draft to the send queue, which opens its thread on what it is about.
 * @param editor - The document editor, with the draft and comments
 *   extensions registered.
 * @param words - What the user wrote.
 * @param after - What an unanswered send says, and what follows the landing.
 * @param after.failedMessage - What an unanswered send says.
 * @param after.onLanded - Called with the thread's id once collab has written it.
 * @returns Whether it was handed over; false when there is no open draft, what it was aimed at is gone, or the Space is
 *   full, which said so.
 */
export function postDraft(editor: CommentableEditor, words: string, after: { failedMessage: string; onLanded: (threadId: string) => void }): boolean {
  const state = editor.prosemirrorView?.state;
  if (state === undefined) return false;
  const thread = requestOf(editor, asCommentBody(words), draftAim(state), {});
  if (thread === null) return false;
  return postThreadWrite(thread.store, {
    target: NEW_THREADS,
    request: (store) => store.threadRequest(thread.options, thread.segments),
    text: words,
    failedMessage: after.failedMessage,
    onLanded: (result) => after.onLanded((result as { threadId: string }).threadId),
  }) !== null;
}
