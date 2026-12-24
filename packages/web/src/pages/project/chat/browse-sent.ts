// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Bringing the messages sent in a conversation back into its box, one press
 * of an arrow at a time (inner#1568).
 *
 * They are read from the conversation: the messages the page holds, then
 * older pages of the same history. An older page read here goes no further;
 * the column shows what it showed.
 */
import { chipOfPart } from '@breatic/shared';

import { chatApi, type StoredUiMessage } from '@web/data/api/chat';
import { splitAtAnswer } from '@web/pages/project/chat/to-chat-message';
import { useChatLive } from '@web/stores/chat-live';
import { readMishap, tell } from '@web/stores/chat-mishaps';
import { sessionMessages } from '@web/stores/chat-sessions';
import { useChatWaiting } from '@web/stores/chat-waiting';
import { composerHistory, type SentMessage } from '@web/stores/composer-history';
import { conversationRuntime, useConversationRuntime } from '@web/stores/conversation-runtime';

/** Which way an arrow goes. */
export type BrowseDirection = 'older' | 'newer';

/** What has been read of one conversation since its box left the draft. */
interface Read {
  /** What the user sent, newest first; the same message twice in a row once. */
  sent: SentMessage[];
  /** The oldest turn read, which the next page is asked back from; null when nothing is older. */
  olderThan: number | null;
}

const reads = new Map<string, Read>();
/** The conversations an older message is being looked for in. */
const looking = new Set<string>();
/** How many messages back the arrows reach, once the server has said. */
let reach: number | undefined;

/**
 * The messages of the user's among stored ones, the ones a reply took in
 * while it ran included.
 * @param messages - The stored messages, oldest first.
 * @returns What the user sent, newest first.
 */
function sentIn(messages: readonly StoredUiMessage[]): SentMessage[] {
  return messages
    .flatMap((message) => splitAtAnswer(message))
    .filter((message) => message.role === 'user')
    .map((message) => ({
      // One a reply took in is drawn under `<reply>~<its id>`; it waited under its own.
      id: message.id.split('~').at(-1) ?? message.id,
      words: message.parts.map((part) => (part.type === 'text' ? part.text : '')).join(''),
      chips: message.parts.flatMap((part) => chipOfPart(part) ?? []),
    }))
    .reverse();
}

/**
 * The messages with words, one sent twice in a row once.
 * @param sent - Newest first.
 * @returns Them, without the repeats.
 */
function withoutRepeats(sent: readonly SentMessage[]): SentMessage[] {
  /**
   * Whether two messages went out the same.
   * @param a - One, if there is one.
   * @param b - The other.
   * @returns True when their words and attachments are the same.
   */
  const same = (a: SentMessage | undefined, b: SentMessage): boolean =>
    a !== undefined && a.words === b.words && JSON.stringify(a.chips) === JSON.stringify(b.chips);
  return sent.filter((message, i) => message.words !== '' && !same(sent[i - 1], message));
}

/**
 * What the page holds of a conversation now.
 * @param conversationId - The conversation.
 * @returns What the user sent in it, what still waits for the Agent first, then what a run took before this page reads it.
 */
function readHeld(conversationId: string): Read {
  const waiting = useChatWaiting.getState().byConversation[conversationId]?.pending ?? [];
  const held = useConversationRuntime.getState().conversations[conversationId];
  const shown = sentIn(sessionMessages(conversationId));
  const waits = new Set(waiting.map((message) => message.id));
  const taken = composerHistory.notIn(conversationId, new Set(shown.map((message) => message.id))).filter((message) => !waits.has(message.id));
  return {
    sent: withoutRepeats([...[...waiting].reverse(), ...taken, ...shown]),
    olderThan: held?.hasMore === true ? held.oldestLoadedTurn : null,
  };
}

/**
 * Read one page further back.
 * @param conversationId - The conversation.
 * @param read - What has been read.
 * @param olderThan - The turn to read back from.
 * @returns What has been read now.
 */
async function readFurther(conversationId: string, read: Read, olderThan: number): Promise<Read> {
  const page = await chatApi.messagesBefore(conversationId, olderThan);
  const oldest = Math.min(...page.messages.map((message) => message.metadata?.turnIndex ?? Infinity));
  return {
    sent: withoutRepeats([...read.sent, ...sentIn(page.messages)]),
    olderThan: page.hasMore && oldest < olderThan ? oldest : null,
  };
}

/**
 * Show a message, or the draft, in the box.
 * @param conversationId - The conversation.
 * @param read - What has been read.
 * @param to - Its place in `read.sent`; -1 for the draft.
 * @param shown - Told just before the box changes.
 */
function show(conversationId: string, read: Read, to: number, shown: () => void): void {
  const place = composerHistory.placeOf(conversationId);
  const leaving = read.sent.find((message) => message.id === place);
  const words = conversationRuntime.draftOf(conversationId);
  if (to < 0) reads.delete(conversationId);
  else reads.set(conversationId, read);
  shown();
  conversationRuntime.setDraft(conversationId, composerHistory.show(conversationId, words, leaving, read.sent[to] ?? null));
}

/**
 * Whether the box takes nothing now: its message is going out, or the panel
 * is moving to another conversation or has.
 * @param projectId - The project.
 * @param conversationId - The conversation.
 * @returns True while it is held.
 */
function boxHeld(projectId: string, conversationId: string): boolean {
  const s = useConversationRuntime.getState();
  return (
    s.currentByProject[projectId] !== conversationId ||
    s.sendingByProject[projectId] === true ||
    s.navigatingByProject[projectId] === true ||
    useChatLive.getState().sending[conversationId] === true
  );
}

/**
 * Show the next older message, reading older pages until there is one. A box
 * the user wrote in, or that was sent, meanwhile is left as it is.
 * @param projectId - The project.
 * @param conversationId - The conversation.
 * @param held - What has been read.
 * @param to - The place wanted in it.
 * @param shown - Told just before the box changes.
 */
async function showOlder(projectId: string, conversationId: string, held: Read, to: number, shown: () => void): Promise<void> {
  if (looking.has(conversationId)) return;
  looking.add(conversationId);
  const place = composerHistory.placeOf(conversationId);
  const words = conversationRuntime.draftOf(conversationId);
  let read = held;
  try {
    reach = (await chatApi.streamConfig()).composerHistoryMaxMessages;
    while (read.sent[to] === undefined && read.olderThan !== null) {
      read = await readFurther(conversationId, read, read.olderThan);
    }
  } catch (err) {
    tell({ projectId, conversationId, ...readMishap(err) });
    return;
  } finally {
    looking.delete(conversationId);
  }
  const asLeft = composerHistory.placeOf(conversationId) === place && conversationRuntime.draftOf(conversationId) === words;
  if (!asLeft || boxHeld(projectId, conversationId)) return;
  if (read.sent[to] !== undefined) show(conversationId, read, to, shown);
  else if (place !== null) reads.set(conversationId, read);
}

/**
 * Bring the next older or newer message sent into the box; newer than the
 * newest is the draft the user left.
 * @param projectId - The project.
 * @param conversationId - The conversation on screen.
 * @param direction - Which way.
 * @param shown - Told just before the box changes, which for an older page is later.
 * @returns False when there is nothing that way, and the key is the caret's.
 */
export function browseSent(projectId: string, conversationId: string, direction: BrowseDirection, shown: () => void): boolean {
  const place = composerHistory.placeOf(conversationId);
  if (direction === 'newer' && place === null) return false;
  // From the draft the messages are read afresh; on the way they stand still.
  const read = (place === null ? undefined : reads.get(conversationId)) ?? readHeld(conversationId);
  const at = read.sent.findIndex((message) => message.id === place);
  if (direction === 'newer') {
    show(conversationId, read, at - 1, shown);
    return true;
  }
  const to = at + 1;
  if (to >= (reach ?? Infinity) || (read.sent[to] === undefined && read.olderThan === null)) return false;
  void showOlder(projectId, conversationId, read, to, shown);
  return true;
}

/** Forget what was read, for tests that share the module. */
export function resetBrowseSentForTests(): void {
  reads.clear();
  looking.clear();
  reach = undefined;
}
