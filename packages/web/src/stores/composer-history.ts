// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Where each conversation's chat box stands among the messages sent before
 * (inner#1568), and what is out of the box meanwhile.
 *
 * The messages themselves are the conversation's. Held here are the draft the
 * user left, any message brought back and changed, and what this page just
 * sent until the conversation shows it. The draft's words are kept here and
 * its attachments beside the tray (`chatAttachments.exchange`), where an
 * upload still finds its item.
 */
import type { ChatAttachedChip } from '@breatic/shared';

import { chatAttachments, readyItem } from '@web/stores/chat-attachments';
import { keepAcrossUpdate } from '@web/stores/reload-for-update';

/** A message the user sent, as it went out. */
export interface SentMessage {
  id: string;
  words: string;
  chips: readonly ChatAttachedChip[];
}

/** Where the unsent draft is kept, beside the messages' own ids. */
const DRAFT = 'draft';

/** Where one box stands. */
interface Standing {
  /** What is in the box: a message's id, or {@link DRAFT}. */
  at: string;
  /** The words out of the box, by the same names. */
  kept: Record<string, string>;
}

/** Each conversation's, from what an update reload carried. */
const standings: Map<string, Standing> = new Map(
  Object.entries((keepAcrossUpdate('composerHistory', (): unknown => Object.fromEntries(standings)) ?? {}) as Record<string, Standing>),
);

/** What this page sent and the conversation has not been seen to hold, oldest first. */
const justSent = new Map<string, SentMessage[]>();

/**
 * Whether the box holds a message exactly as it was sent.
 * @param conversationId - The conversation.
 * @param words - What is in the box.
 * @param message - The message.
 * @returns True when nothing was changed.
 */
function unchanged(conversationId: string, words: string, message: SentMessage): boolean {
  const attached = chatAttachments.trayOf(conversationId).map((item) => item.chip);
  return words === message.words && JSON.stringify(attached) === JSON.stringify(message.chips);
}

export const composerHistory = {
  /**
   * The message in the box.
   * @param conversationId - The conversation.
   * @returns Its id, or null while the box holds the user's own draft.
   */
  placeOf(conversationId: string): string | null {
    const at = standings.get(conversationId)?.at ?? DRAFT;
    return at === DRAFT ? null : at;
  },
  /**
   * Put a message sent before, or the draft, in place of what is in the box.
   * What leaves the box is kept, unless it is a message as it was sent.
   * @param conversationId - The conversation.
   * @param words - What is in the box.
   * @param leaving - The message it was, when it is one.
   * @param message - What to show; null for the draft.
   * @returns The words to put in the box. The attachments are in place.
   */
  show(conversationId: string, words: string, leaving: SentMessage | undefined, message: SentMessage | null): string {
    const { at, kept } = standings.get(conversationId) ?? { at: DRAFT, kept: {} };
    const { [at]: _left, ...others } = kept;
    const asSent = leaving !== undefined && unchanged(conversationId, words, leaving);
    const next = message?.id ?? DRAFT;
    const { [next]: back, ...rest } = asSent ? others : { ...others, [at]: words };
    chatAttachments.exchange(conversationId, asSent ? null : at, next, (message?.chips ?? []).map(readyItem));
    standings.set(conversationId, { at: next, kept: rest });
    return back ?? message?.words ?? '';
  },
  /**
   * The box's message went out: every change kept is over, and a draft left
   * for a message brought back returns with its attachments.
   * @param conversationId - The conversation.
   * @param chips - What the message carried.
   * @returns The words to put in the box; empty when the draft itself went.
   */
  sent(conversationId: string, chips: readonly ChatAttachedChip[]): string {
    const draft = standings.get(conversationId)?.kept[DRAFT] ?? '';
    standings.delete(conversationId);
    chatAttachments.removeSent(conversationId, chips);
    chatAttachments.bringBack(conversationId, DRAFT);
    return draft;
  },
  /**
   * The server took a message in. Between a run taking it off the waiting
   * area and this page reading that run, the conversation shows it nowhere.
   * @param conversationId - The conversation.
   * @param message - The message.
   */
  went(conversationId: string, message: SentMessage): void {
    justSent.set(conversationId, [...(justSent.get(conversationId) ?? []), message]);
  },
  /**
   * A message was taken back before any run read it.
   * @param conversationId - The conversation.
   * @param id - The message.
   */
  tookBack(conversationId: string, id: string): void {
    justSent.set(conversationId, (justSent.get(conversationId) ?? []).filter((message) => message.id !== id));
  },
  /**
   * What this page sent after everything the conversation's messages show. One
   * they show, and any sent before that, is theirs to list from then on.
   * @param conversationId - The conversation.
   * @param ids - The messages shown, the waiting area's left out: they leave it again.
   * @returns The rest, newest first.
   */
  notIn(conversationId: string, ids: ReadonlySet<string>): SentMessage[] {
    const sent = justSent.get(conversationId) ?? [];
    const later = sent.slice(sent.findLastIndex((message) => ids.has(message.id)) + 1);
    justSent.set(conversationId, later);
    return [...later].reverse();
  },
  /**
   * Drop what is held for conversations deleted, or whose project was left.
   * @param conversationIds - The conversations.
   */
  forget(conversationIds: readonly string[]): void {
    for (const id of conversationIds) {
      standings.delete(id);
      justSent.delete(id);
    }
  },
};
