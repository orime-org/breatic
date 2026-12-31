// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The waiting area of each conversation (inner#1717).
 *
 * What it shows is the server's queue: the messages sent that no run has read
 * yet, as the last answer that carried them said (a send, a sync, taking one
 * back). Every page looking at the conversation shows the same list, because
 * every page reads it from the same place. A message leaves it when a run
 * takes it in (`data-user-message` on the stream) or when it is taken back.
 */
import { create } from 'zustand';
import type { ChatPendingItem, LocalComputer } from '@breatic/shared';

/** What one conversation's waiting area holds. */
export interface WaitingArea {
  pending: ChatPendingItem[];
  /** A card waits for the user's answer, and what waits goes after it. */
  awaiting: boolean;
  /** What waits could not open a run, because the balance cannot pay. */
  blocked: boolean;
  /**
   * Beside `blocked`: the payer's own key runs the model, and the balance pays for the Agent's paid tools; whose key it
   * is, the viewer's own or the Studio Admin's. Null on our keys.
   */
  ownKey: 'self' | 'admin' | null;
  /** What waits could not open a run past a spend limit: the sentence that says so (inner#1968). */
  capNote: string | null;
  /** Where a local Agent runs and whether its client is connected; undefined for an online one. */
  computer?: LocalComputer & { online: boolean };
  /** Which messages are being taken back, and whether into the box or away. */
  busy: Record<string, 'retract' | 'delete'>;
}

interface ChatWaitingState {
  byConversation: Record<string, WaitingArea>;
}

/** Nothing waiting, and no reason given. */
export const NOTHING_WAITING: Readonly<WaitingArea> = Object.freeze({ pending: [], awaiting: false, blocked: false, ownKey: null, capNote: null, busy: {} });

export const useChatWaiting = create<ChatWaitingState>(() => ({ byConversation: {} }));

/**
 * Change one conversation's waiting area.
 * @param conversationId - The conversation.
 * @param change - What changes, given the area as it stands.
 */
function update(conversationId: string, change: (area: WaitingArea) => Partial<WaitingArea>): void {
  useChatWaiting.setState((s) => {
    const area = s.byConversation[conversationId] ?? NOTHING_WAITING;
    return { byConversation: { ...s.byConversation, [conversationId]: { ...area, ...change(area) } } };
  });
}

export const chatWaiting = {
  /**
   * What a send answered: the queue as it now stands. A send is the server
   * taking the message in, so neither reason to wait holds any longer.
   * @param conversationId - The conversation.
   * @param pending - The queue.
   */
  fromSend(conversationId: string, pending: ChatPendingItem[]): void {
    update(conversationId, () => ({ pending, awaiting: false, blocked: false, ownKey: null, capNote: null }));
  },
  /**
   * What a sync answered.
   * @param conversationId - The conversation.
   * @param seen - The queue, and why it waits.
   * @param seen.pending - The queue.
   * @param seen.awaiting - A card waits.
   * @param seen.blocked - The balance cannot pay for a run.
   * @param seen.ownKey - Whose own key runs the model, so the balance pays for the paid tools; null on our keys.
   * @param seen.capNote - A spend limit stopped the run: what says so.
   * @param seen.computer - Where a local Agent runs.
   */
  fromSync(conversationId: string, seen: { pending: ChatPendingItem[]; awaiting: boolean; blocked: boolean; ownKey: 'self' | 'admin' | null; capNote: string | null; computer?: WaitingArea['computer'] }): void {
    update(conversationId, () => seen);
  },
  /**
   * A message left the queue: a run took it in, or it was taken back here or elsewhere.
   * @param conversationId - The conversation.
   * @param id - The message.
   */
  remove(conversationId: string, id: string): void {
    update(conversationId, (area) => ({ pending: area.pending.filter((p) => p.id !== id) }));
  },
  /**
   * Mark a message as being taken back, or clear the mark.
   * @param conversationId - The conversation.
   * @param id - The message.
   * @param how - Into the box or away; undefined once the answer came.
   */
  busy(conversationId: string, id: string, how: 'retract' | 'delete' | undefined): void {
    update(conversationId, (area) => {
      const { [id]: _was, ...rest } = area.busy;
      return { busy: how === undefined ? rest : { ...rest, [id]: how } };
    });
  },
  /**
   * Forget a conversation's waiting area, once it is gone from this page.
   * @param conversationId - The conversation.
   */
  forget(conversationId: string): void {
    useChatWaiting.setState((s) => {
      const { [conversationId]: _gone, ...rest } = s.byConversation;
      return { byConversation: rest };
    });
  },
  /** Forget every conversation's, when the project is left. */
  clearAll(): void {
    useChatWaiting.setState({ byConversation: {} });
  },
};
