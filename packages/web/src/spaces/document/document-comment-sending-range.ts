// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Where the new comments sent and not yet written stand in the body (inner#2291 design 7.1): the words keep the draft's
 * wash and their cards stand level with them, until collab has written the thread or the user discards it.
 *
 * Each comment's request says where it goes, as the relative positions collab marks, so a comment finds its words again
 * in an editor built after it was sent. From there they are carried like the draft's (`document-local-range.ts`), all
 * the comments' stretches in one list.
 */

import { createExtension } from '@blocknote/core';
import { Plugin, PluginKey, type EditorState } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';
import { fromBase64 } from 'lib0/buffer';
import { relativePositionToAbsolutePosition } from 'y-prosemirror';
import * as Y from 'yjs';

import { DRAFT_MARK_CLASS } from '@web/spaces/document/document-comment-draft-range';
import { syncBindingOf } from '@web/spaces/document/document-link-tracking';
import { changesText, letterBounds, localRangeTracker, localRangeView, type HeldLocalRange, type LocalRange } from '@web/spaces/document/document-local-range';
import { watchPluginState } from '@web/spaces/document/document-plugin-watch';
import type { QueuedAnnotation } from '@web/stores/annotation-send-queue';

/** One comment being sent: which of the stretches are its words, or the block it is on. */
interface SendingComment {
  readonly id: string;
  readonly from: number;
  readonly to: number;
  readonly mediaBlockId: string | null;
}

/** The comments being sent and their stretches. */
export interface SendingComments extends HeldLocalRange {
  readonly comments: readonly SendingComment[];
}

/** The plugin's key, which is also the meta the queue's new comments go under. */
export const DOCUMENT_COMMENT_SENDING = new PluginKey<SendingComments>('documentCommentSending');

const NONE: SendingComments = { comments: [], slots: [], entry: 0 };

/**
 * The comments being sent, as the plugin holds them.
 * @param state - The editor state.
 * @returns Them; the same object while nothing moved.
 */
export function sendingIn(state: EditorState): SendingComments {
  return DOCUMENT_COMMENT_SENDING.getState(state) ?? NONE;
}

/** Where one comment being sent stands: its stretches of words still in the body, or its block. */
export type SendingPlace =
  | { readonly kind: 'words'; readonly stretches: readonly LocalRange[] }
  | { readonly kind: 'media'; readonly blockId: string };

/**
 * Where one comment being sent stands.
 * @param held - The comments, as the plugin holds them.
 * @param held.comments - The comments.
 * @param held.slots - Their stretches.
 * @param id - Its id in the send queue.
 * @returns The place, or null when the editor has not heard of it.
 */
export function sendingPlace({ comments, slots }: SendingComments, id: string): SendingPlace | null {
  const comment = comments.find((item) => item.id === id);
  if (comment === undefined) return null;
  if (comment.mediaBlockId !== null) return { kind: 'media', blockId: comment.mediaBlockId };
  return { kind: 'words', stretches: slots.slice(comment.from, comment.to).filter((slot) => slot !== null) };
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
 * @returns Them.
 */
function placed(state: EditorState, queued: readonly QueuedAnnotation[]): SendingComments {
  const current = sendingIn(state);
  if (queued.length === 0 && current.comments.length === 0) return current;
  const comments: SendingComment[] = [];
  const slots: (LocalRange | null)[] = [];
  for (const { id, write } of queued) {
    if (write.type !== 'annotation:thread:create') continue;
    const known = current.comments.find((item) => item.id === id);
    const target = write.payload.target;
    const stretches = known !== undefined
      ? current.slots.slice(known.from, known.to)
      : stretchesOf(state, target.surface === 'document' ? target.segments ?? [] : []);
    const metadata = write.payload.threadMetadata;
    const mediaBlockId = metadata !== undefined && 'mediaBlockId' in metadata ? metadata.mediaBlockId ?? null : null;
    comments.push({ id, from: slots.length, to: slots.length + stretches.length, mediaBlockId });
    slots.push(...stretches);
  }
  return { comments, slots, entry: current.entry + 1 };
}

const watch = watchPluginState(sendingIn);

/** Hear about every change to where the comments being sent stand. */
export const onSendingChange: (listener: () => void) => () => void = watch.onChange;

/**
 * The extension that keeps the comments being sent on their words.
 * @returns The extension, for the assembly to register.
 */
export const documentCommentSending = createExtension(() => {
  const tracker = localRangeTracker(sendingIn);
  return {
    key: 'document-comment-sending',
    prosemirrorPlugins: [
      new Plugin<SendingComments>({
        key: DOCUMENT_COMMENT_SENDING,
        state: {
          /**
           * Starts with none.
           * @returns None.
           */
          init: (): SendingComments => NONE,

          /**
           * Takes the queue's comments, or carries the ones held across this change.
           * @param tr - The transaction being applied.
           * @param current - The comments before it.
           * @param before - The state the transaction applies to.
           * @returns The comments after it.
           */
          apply: (tr, current, before): SendingComments => {
            const queued = tr.getMeta(DOCUMENT_COMMENT_SENDING) as readonly QueuedAnnotation[] | undefined;
            if (queued !== undefined) return placed(before, queued);
            if (current.slots.length === 0 || !changesText(tr)) return current;
            const slots = tracker.carry(tr, current, before);
            return slots === current.slots ? current : { ...current, slots };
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
            sendingIn(state).slots.flatMap((slot) => (slot === null ? [] : [Decoration.inline(slot.from, slot.to, { class: DRAFT_MARK_CLASS })])),
          ),
        },

        /**
         * Broadcasts where they stand, and names their stretches in Yjs terms again after every change.
         * @param view - The editor view.
         * @returns The view's update and teardown.
         */
        view: (view) => localRangeView(view, watch, tracker),
      }),
    ],
  };
});
