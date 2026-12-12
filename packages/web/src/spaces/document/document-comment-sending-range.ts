// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Where the new comments sent and not yet written stand in the body (inner#2291 design 7.1): the words keep the draft's
 * wash and their cards stand level with them, until collab has written the thread or the user discards it.
 *
 * Each comment's request says where it goes, as the relative positions collab marks, so a comment finds its words again
 * in an editor built after it was sent. From there they are carried like the draft's (`document-local-range.ts`), each
 * comment's on its own, and the request is pointed at where they stand before it is sent again or the editor goes.
 */

import { createExtension } from '@blocknote/core';
import { Plugin, PluginKey, type EditorState, type Transaction } from '@tiptap/pm/state';
import { Decoration, DecorationSet, type EditorView } from '@tiptap/pm/view';
import { fromBase64 } from 'lib0/buffer';
import { relativePositionToAbsolutePosition } from 'y-prosemirror';
import * as Y from 'yjs';

import { DRAFT_MARK_CLASS } from '@web/spaces/document/document-comment-draft-range';
import { COMMENT_MARK } from '@web/spaces/document/document-comment-extension';
import { mediaBlockIdOf } from '@web/spaces/document/document-comment-media';
import { segmentsOf } from '@web/spaces/document/document-comment-post';
import { syncBindingOf } from '@web/spaces/document/document-link-tracking';
import { changesText, letterBounds, localRangeTracker, type HeldLocalRange, type LocalRange, type LocalRangeTracker } from '@web/spaces/document/document-local-range';
import { watchPluginState } from '@web/spaces/document/document-plugin-watch';
import { onAnnotationLanded, reviseAnnotation, type QueuedAnnotation } from '@web/stores/annotation-send-queue';
import type { AnnotationWriteResult } from '@web/data/yjs/annotation-rpc-client';

/** One comment being sent: its stretches of words, or the block it is on. */
interface SendingComment extends HeldLocalRange {
  readonly id: string;
  readonly mediaBlockId: string | null;
}

/** The plugin's key, which is also the meta the queue's new comments go under. */
export const DOCUMENT_COMMENT_SENDING = new PluginKey<readonly SendingComment[]>('documentCommentSending');

const NONE: readonly SendingComment[] = [];

/**
 * The comments being sent, as the plugin holds them.
 * @param state - The editor state.
 * @returns Them; the same array while nothing moved.
 */
export function sendingIn(state: EditorState): readonly SendingComment[] {
  return DOCUMENT_COMMENT_SENDING.getState(state) ?? NONE;
}

/** Where one comment being sent stands: its stretches of words still in the body, or its block. */
export type SendingPlace =
  | { readonly kind: 'words'; readonly stretches: readonly LocalRange[] }
  | { readonly kind: 'media'; readonly blockId: string };

/**
 * The stretches of a comment still in the body.
 * @param comment - The comment.
 * @returns Them.
 */
function stretchesLeft(comment: SendingComment): LocalRange[] {
  return comment.slots.filter((slot) => slot !== null);
}

/**
 * Where one comment being sent stands.
 * @param held - The comments, as the plugin holds them.
 * @param id - Its id in the send queue.
 * @returns The place, or null when the editor has not heard of it.
 */
export function sendingPlace(held: readonly SendingComment[], id: string): SendingPlace | null {
  const comment = held.find((item) => item.id === id);
  if (comment === undefined) return null;
  if (comment.mediaBlockId !== null) return { kind: 'media', blockId: comment.mediaBlockId };
  return { kind: 'words', stretches: stretchesLeft(comment) };
}

/**
 * Point the comments' requests at where their words stand now, for the next time they are sent or placed.
 * @param state - The editor state.
 */
export function aimSendingComments(state: EditorState): void {
  for (const comment of sendingIn(state)) {
    const segments = segmentsOf(state, stretchesLeft(comment));
    if (segments.length === 0) continue;
    reviseAnnotation(comment.id, (write) => {
      if (write.type !== 'annotation:thread:create' || write.payload.target.surface !== 'document') return write;
      return { ...write, payload: { ...write.payload, target: { ...write.payload.target, segments } } };
    });
  }
}

/**
 * The stretches a request names, in the body as it stands.
 * @param state - The editor state.
 * @param segments - The request's relative positions.
 * @returns One per segment, null for one whose words are gone.
 */
function stretchesOf(state: EditorState, segments: ReadonlyArray<{ start: string; end: string }>): (LocalRange | null)[] {
  const bound = syncBindingOf(state);
  if (bound === null) return segments.map(() => null);
  /**
   * One position, resolved.
   * @param encoded - Base64 of its relative position.
   * @returns The position, or null.
   */
  const at = (encoded: string): number | null =>
    relativePositionToAbsolutePosition(bound.doc, bound.type, Y.decodeRelativePosition(fromBase64(encoded)), bound.mapping);
  return segments.map(({ start, end }) => {
    const from = at(start);
    const to = at(end);
    return from === null || to === null || to <= from ? null : letterBounds(state.doc, { from, to });
  });
}

/**
 * The comments being sent, once the queue changed: those known stay where they were carried to, a new one is placed by
 * its request.
 * @param state - The editor state.
 * @param queued - The document's new comments in the send queue.
 * @returns Them; the same array when they are the same comments.
 */
function placed(state: EditorState, queued: readonly QueuedAnnotation[]): readonly SendingComment[] {
  const current = sendingIn(state);
  const comments = queued.flatMap(({ id, write }): SendingComment[] => {
    if (write.type !== 'annotation:thread:create') return [];
    const known = current.find((item) => item.id === id);
    if (known !== undefined) return [known];
    const { target, threadMetadata } = write.payload;
    const mediaBlockId = mediaBlockIdOf(threadMetadata);
    return [{ id, mediaBlockId, slots: stretchesOf(state, target.surface === 'document' ? target.segments ?? [] : []), entry: 0 }];
  });
  return comments.length === current.length && comments.every((comment, index) => comment === current[index]) ? current : comments;
}

/**
 * Mark the words a comment was following once collab has written its thread, for a user who may change the body
 * (inner#2291 design 4.4). Collab marked them by the request's positions, which the body may have outrun; marks already
 * there are left as they are.
 * @param editor - Whether the user may change the body now.
 * @param editor.isEditable - The editor's own answer.
 * @param view - The editor view.
 * @param id - The comment's id in the send queue.
 * @param result - Collab's answer, with the thread's id.
 */
function markWritten(editor: { readonly isEditable: boolean }, view: EditorView, id: string, result: AnnotationWriteResult): void {
  if (!editor.isEditable) return;
  const comment = sendingIn(view.state).find((item) => item.id === id);
  const markType = view.state.schema.marks[COMMENT_MARK];
  if (comment === undefined || comment.mediaBlockId !== null || markType === undefined) return;
  const mark = markType.create({ threadId: (result as { threadId: string }).threadId, orphan: false });
  const tr = view.state.tr;
  for (const { from, to } of stretchesLeft(comment)) tr.addMark(from, to, mark);
  if (tr.docChanged) view.dispatch(tr);
}

const watch = watchPluginState(sendingIn);

/** Hear about every change to where the comments being sent stand. */
export const onSendingChange: (listener: () => void) => () => void = watch.onChange;

/** One comment's carrying, and the view that names its stretches once there is one. */
interface Carrying {
  readonly tracker: LocalRangeTracker;
  naming: ReturnType<LocalRangeTracker['view']> | null;
}

/**
 * The extension that keeps the comments being sent on their words.
 * @returns The extension, for the assembly to register.
 */
export const documentCommentSending = createExtension(({ editor }: { editor: { readonly isEditable: boolean } }) => {
  const carryings = new Map<string, Carrying>();
  /**
   * One comment's carrying, made when first asked for.
   * @param id - The comment.
   * @returns Its carrying.
   */
  const carryingOf = (id: string): Carrying => {
    let carrying = carryings.get(id);
    if (carrying === undefined) {
      carrying = { tracker: localRangeTracker((state) => sendingIn(state).find((item) => item.id === id) ?? null), naming: null };
      carryings.set(id, carrying);
    }
    return carrying;
  };
  /**
   * A comment after a change to the body.
   * @param comment - The comment before it.
   * @param tr - The change.
   * @param before - The state it applies to.
   * @returns The comment; the same one when its stretches did not move.
   */
  const carried = (comment: SendingComment, tr: Transaction, before: EditorState): SendingComment => {
    const slots = carryingOf(comment.id).tracker.carry(tr, comment, before);
    return slots === comment.slots ? comment : { ...comment, slots };
  };
  return {
    key: 'document-comment-sending',
    prosemirrorPlugins: [
      new Plugin<readonly SendingComment[]>({
        key: DOCUMENT_COMMENT_SENDING,
        state: {
          /**
           * Starts with none.
           * @returns None.
           */
          init: (): readonly SendingComment[] => NONE,

          /**
           * Takes the queue's comments, or carries the ones held across this change.
           * @param tr - The transaction being applied.
           * @param current - The comments before it.
           * @param before - The state the transaction applies to.
           * @returns The comments after it.
           */
          apply: (tr, current, before): readonly SendingComment[] => {
            const queued = tr.getMeta(DOCUMENT_COMMENT_SENDING) as readonly QueuedAnnotation[] | undefined;
            if (queued !== undefined) return placed(before, queued);
            if (current.length === 0 || !changesText(tr)) return current;
            const comments = current.map((comment) => carried(comment, tr, before));
            return comments.every((comment, index) => comment === current[index]) ? current : comments;
          },
        },

        props: {
          /**
           * Paints their words.
           * @param state - The editor state.
           * @returns One wash over each stretch.
           */
          decorations: (state): DecorationSet => DecorationSet.create(
            state.doc,
            sendingIn(state).flatMap(stretchesLeft).map(({ from, to }) => Decoration.inline(from, to, { class: DRAFT_MARK_CLASS })),
          ),
        },

        /**
         * Broadcasts where they stand, and names each one's stretches in Yjs terms again after every change.
         * @param view - The editor view.
         * @returns The view's update and teardown.
         */
        view: (view) => {
          const watching = watch.view(view);
          // Heard before the comment leaves the queue, so its words are marked in the frame its card goes.
          const stopLanded = onAnnotationLanded((note, result) => markWritten(editor, view, note.id, result));
          return {
            update: (next: EditorView, prev: EditorState): void => {
              const held = sendingIn(next.state);
              for (const { id } of held) {
                const carrying = carryingOf(id);
                carrying.naming ??= carrying.tracker.view(next);
                carrying.naming.update(next, prev);
              }
              for (const [id, { naming }] of carryings) {
                if (held.some((comment) => comment.id === id)) continue;
                naming?.destroy();
                carryings.delete(id);
              }
              watching.update?.(next, prev);
            },
            destroy: (): void => {
              for (const { naming } of carryings.values()) naming?.destroy();
              carryings.clear();
              stopLanded();
              watching.destroy?.();
            },
          };
        },
      }),
    ],
  };
});
