// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The conversation on screen, kept in step with the server (inner#1717).
 *
 * A run is the server's. This page follows it for the one conversation it is
 * showing: it asks where the conversation stands every few seconds (`sync`),
 * and whenever a run holds it -- a sync says so, a send opened or joined one,
 * a run said the next is open -- it reads the newest page of history and
 * attaches to the run's stream. When the stream ends, however it ends, it
 * asks again at once. A conversation not on screen holds no stream and is
 * not asked about; its run goes on on the server.
 */
import { create } from 'zustand';
import { newId, t } from '@breatic/shared';
import type { AskUserAnswer, ChatAttachedChip, ChatPendingItem, ChatSendAnswer, ChatSyncAnswer, ChatSpaceContext } from '@breatic/shared';
import { chatApi } from '@web/data/api/chat';
import { chatBody } from '@web/stores/chat-body';
import { chatAttachments, readyItem } from '@web/stores/chat-attachments';
import { mishapLine, readMishap, tell } from '@web/stores/chat-mishaps';
import { chatWaiting, useChatWaiting } from '@web/stores/chat-waiting';
import { composerHistory } from '@web/stores/composer-history';
import { conversationRuntime, useConversationRuntime } from '@web/stores/conversation-runtime';
import { noteReadAdvanced, noteTurnRunning } from '@web/stores/running-turns';
import { runOnce } from '@web/stores/task-actions-in-flight';
import { toast } from '@web/lib/toast';
import { tabVisible } from '@web/lib/tab-visible';
import { spaceReadWatcher } from '@web/stores/space-read-watcher';
import { ApiException } from '@web/data/api/types';
import { spendCapSentence } from '@web/lib/spend-cap-message';
import { isReadingRun, layLatestPage, letGoOfRun, readRun, runNamedIn, settleAsk, type CardResult } from '@web/stores/chat-sessions';

/** The conversation this page shows, and its project. */
interface Showing {
  projectId: string;
  conversationId: string;
  /** The wait for the next sync, when one is scheduled. */
  timer: ReturnType<typeof setTimeout> | null;
  /** How long to wait between syncs, as the server last said. */
  intervalMs: number | null;
  /** A sync is out. */
  syncing: boolean;
  /** No sync has landed since it was shown, so its history has not been read again. */
  fresh: boolean;
}

/** What the composer reads about the conversation on screen. */
interface ChatLiveState {
  /** A message is on its way, from the press until the server answered. */
  sending: Record<string, true>;
  /** A stop is on its way. */
  stopping: Record<string, true>;
}

export const useChatLive = create<ChatLiveState>(() => ({ sending: {}, stopping: {} }));

/** The one conversation shown, or null. */
let showing: Showing | null = null;

/** The attaches under way, by conversation, so one is never started twice. */
const attaching = new Map<string, Promise<void>>();

/**
 * The attaches asked for while one under way was past its run, reading the
 * history after it: a run opened since, which that one would not read.
 */
const askedAgain = new Set<string>();

/**
 * What the tray says when a spend limit stopped the waiting messages' run
 * (inner#1968, design 3.10 and 21 row 23): the toast's own sentence, with its
 * reset day and, for a person's own limit, the amount; a bare one only from a
 * server that sent neither.
 * @param seen - What the sync answered.
 * @returns The sentence, or null when no limit stopped it.
 */
function capNoteOf(seen: ChatSyncAnswer): string | null {
  if (seen.blocked !== 'spend_cap') return null;
  return spendCapSentence(seen, t('credits.refusal.spendCap'));
}

/**
 * Whether a conversation is the one on screen.
 * @param conversationId - The conversation.
 * @returns True while it is.
 */
function isShowing(conversationId: string): boolean {
  return showing?.conversationId === conversationId;
}

/**
 * Wait for the next sync of the conversation on screen.
 * @param shown - What is shown.
 */
function scheduleSync(shown: Showing): void {
  if (shown.timer !== null) clearTimeout(shown.timer);
  shown.timer = null;
  if (showing !== shown || !tabVisible() || shown.intervalMs === null) return;
  shown.timer = setTimeout(() => {
    shown.timer = null;
    void syncNow(shown.conversationId);
  }, shown.intervalMs);
}

/** Where a conversation on screen stood at a sync. */
export interface ChatSynced {
  projectId: string;
  conversationId: string;
  running: boolean;
  awaiting: boolean;
}

/** Whoever hears each sync answer of the conversation on screen. */
const syncWatchers = new Set<(synced: ChatSynced) => void>();

/**
 * Hear each sync answer of the conversation on screen (inner#2413: the page
 * checks then whether an assignment's turn ended).
 * @param watch - Takes each answer.
 * @returns Stops hearing.
 */
export function watchChatSyncs(watch: (synced: ChatSynced) => void): () => void {
  syncWatchers.add(watch);
  return () => {
    syncWatchers.delete(watch);
  };
}

/**
 * Ask where the conversation on screen stands, and act on the answer: the
 * waiting area takes what the server holds, and a run that holds it is
 * attached to.
 * @param conversationId - The conversation.
 */
async function syncNow(conversationId: string): Promise<void> {
  const shown = showing;
  if (shown?.conversationId !== conversationId || shown.syncing || !tabVisible()) return;
  shown.syncing = true;
  if (shown.timer !== null) clearTimeout(shown.timer);
  shown.timer = null;
  try {
    if (shown.intervalMs === null) {
      shown.intervalMs = (await chatApi.streamConfig().catch(() => null))?.syncIntervalMs ?? null;
    }
    const seen = await chatApi.sync(conversationId, shown.projectId);
    // Before the check below: the read mark moved on the server whether or
    // not this conversation is still on screen.
    if (seen.read_advanced) noteReadAdvanced();
    if (showing !== shown) return;
    shown.intervalMs = seen.next_sync_ms;
    // A message that waited here and waits no more was read by a run; one that
    // came and went between two syncs, as a local Agent's can, is in the
    // history only.
    const left = useChatWaiting.getState().byConversation[conversationId]?.pending.some((was) => !seen.pending.some((one) => one.id === was.id)) ?? false;
    chatWaiting.fromSync(conversationId, { pending: seen.pending, awaiting: seen.awaiting, blocked: seen.blocked === 'credits', ownKey: seen.own_key ?? null, capNote: capNoteOf(seen), computer: seen.computer });
    for (const watch of syncWatchers) watch({ projectId: shown.projectId, conversationId, running: seen.running, awaiting: seen.awaiting });
    // Shown again with no run holding it: a run that ended while it was away
    // is in the history only. An attach under way reads it before its run and
    // again after; a read of ours landing during that run would replace the
    // reply being drawn.
    const fresh = shown.fresh || left;
    shown.fresh = false;
    if (seen.running && !isReadingRun(conversationId)) void attach(conversationId);
    else if (fresh && !seen.running && !attaching.has(conversationId)) void readLatest(conversationId);
  } catch (err) {
    // Asked again at the next interval; a sync that does not land changes
    // nothing on screen, so there is nothing to tell.
    console.error('[chat] a sync did not land', err);
  } finally {
    shown.syncing = false;
    scheduleSync(shown);
  }
}

/** The last history read started for each conversation; only it is laid. */
const latestRead = new Map<string, number>();

/**
 * Read the newest page of a conversation's history and lay it on the list,
 * unless a read started after it is already on its way. A read that does not
 * land is read again at the next sync of the conversation on screen.
 * @param conversationId - The conversation.
 * @returns Whether it was read; false when it did not land.
 */
async function readLatest(conversationId: string): Promise<boolean> {
  const mine = (latestRead.get(conversationId) ?? 0) + 1;
  latestRead.set(conversationId, mine);
  let read;
  try {
    read = await chatApi.readConversation(conversationId);
  } catch (err) {
    console.error('[chat] the newest page of history did not land', err);
    if (showing?.conversationId === conversationId) showing.fresh = true;
    return false;
  }
  if (!isShowing(conversationId) || latestRead.get(conversationId) !== mine) return true;
  // A local Agent's run says no name on its stream; the first message it took named the conversation.
  if (read.conversation.title && useConversationRuntime.getState().conversations[conversationId]?.title === null) {
    conversationRuntime.applyTitle(showing!.projectId, conversationId, read.conversation.title);
  }
  if (layLatestPage(conversationId, read.messages) === 'replaced') conversationRuntime.tookLatestPage(conversationId, read);
  return true;
}

/**
 * Read the newest page of a conversation's history and attach to the run
 * that holds it, following it into the next run and back after a lost
 * connection, and sync once it is over.
 * @param conversationId - The conversation.
 * @returns When reading is over.
 */
function attach(conversationId: string): Promise<void> {
  const under = attaching.get(conversationId);
  if (under) {
    askedAgain.add(conversationId);
    return under;
  }
  let streamed = false;
  const run = (async (): Promise<void> => {
    for (;;) {
      if (!isShowing(conversationId) || isReadingRun(conversationId)) return;
      // Switched away while it was read: the conversation on screen is the
      // only one whose run this page reads.
      if (!(await readLatest(conversationId)) || !isShowing(conversationId)) return;
      // An attach asked for until now is served by the read that follows.
      askedAgain.delete(conversationId);
      const ended = await readRun(conversationId, () => noteTurnRunning(conversationId));
      // 'none': the run that was there ended since the page was read.
      if (ended !== 'none') {
        streamed = true;
        if (ended === 'let-go') return;
        if (ended === 'next') continue;
        if (ended === 'lost' || ended === 'broken') {
          tell({ projectId: showing?.projectId ?? '', conversationId, kind: 'network' });
          continue;
        }
        if (ended === 'failed') tell({ projectId: showing?.projectId ?? '', conversationId, kind: 'turn' });
      }
      // What the run stored, which a run opened or handed over while this
      // page read the history can hold beyond what was streamed here.
      await readLatest(conversationId);
      if (!askedAgain.delete(conversationId)) break;
    }
  })().finally(() => {
    attaching.delete(conversationId);
    askedAgain.delete(conversationId);
  });
  attaching.set(conversationId, run);
  // Once a stream is over, however it ended, ask where things stand: a run may
  // have opened for what waits, here or on another server. With no stream to
  // read, the next sync at its interval asks.
  void run.then(() => {
    if (streamed) void syncNow(conversationId);
  });
  return run;
}

// A read of Spaces the page answered resumes the turn, and the conversation on
// screen reads it as it would after a card's answer (inner#2258).
spaceReadWatcher.onResumed((conversationId) => {
  if (isShowing(conversationId) && !isReadingRun(conversationId)) void attach(conversationId);
});

/** What a message is sent with. */
export interface Sending {
  projectId: string;
  conversationId: string;
  /** What the user typed, trimmed. */
  words: string;
  /** What is attached, carried ahead of the words. */
  chips: readonly ChatAttachedChip[];
  /** The user's Spaces, read at the press. */
  spaces: ChatSpaceContext;
  /** The model the conversation is answered by, as the picker last set it (#1363). */
  model?: string;
  /** The id to send it under, when the caller must know it before the answer (an assignment, inner#2413). */
  id?: string;
}

/** How a message is sent. */
export interface SendOptions {
  /** Leave the box and the tray as they are: the message did not come from them (an assignment, inner#2413). */
  keepDraft?: boolean;
}

/** How a send ended: answered, refused, or let go with no answer to act on. */
export type SendOutcome = 'sent' | 'refused' | 'unknown';

/** The sends of each conversation, chained so one goes once the one before was answered. */
const sendChains = new Map<string, Promise<unknown>>();

/**
 * Send one message and act on the answer.
 * @param sending - What is sent, and where.
 * @param options - How it is sent.
 * @returns How it ended.
 */
async function sendOne(sending: Sending, options: SendOptions): Promise<SendOutcome> {
  const { projectId, conversationId, words, chips, spaces, model } = sending;
  // Made at the press and carried by every re-send, so the server takes the
  // message once however often it arrives (inner#1717).
  const id = sending.id ?? newId();
  markFlag('sending', conversationId, true);
  try {
    const outcome = await runOnce<object, ChatSendAnswer>(`chat-send:${conversationId}:${id}`, {
      scope: 'conversation',
      prepare: () =>
        chatBody(projectId, conversationId, spaces, {
          id,
          message: words,
          attached_chips: chips,
          ...(model === undefined ? {} : { model }),
        }),
      send: (key, body) => chatApi.sendMessage(body, key),
      onDone: (answer) => {
        // The server holds the message now, so it leaves the box, and the
        // items it carried leave with it (an item attached after the press is
        // for the next message). A draft left for a message brought back
        // returns (inner#1568).
        composerHistory.went(conversationId, { id, words, chips });
        if (options.keepDraft !== true) {
          conversationRuntime.setDraft(conversationId, composerHistory.sent(conversationId, chips));
        }
        chatWaiting.fromSend(conversationId, answer.pending);
        spaceReadWatcher.forget(conversationId);
        if (answer.running && isShowing(conversationId) && !isReadingRun(conversationId)) void attach(conversationId);
        return undefined;
      },
      onFailure: (err) => {
        // The words stay in the box; the model picker asks again in case the
        // refusal was about the model (#1363).
        conversationRuntime.askModelListAgain();
        const mishap = { projectId, conversationId, ...readMishap(err) };
        // The panel says only what its own conversation's box sent. A message
        // from elsewhere is said here: the column may be put away by now.
        if (options.keepDraft === true) toast.error(mishapLine(mishap));
        else tell(mishap);
      },
    });
    return outcome.kind === 'done' ? 'sent' : outcome.kind === 'failed' ? 'refused' : 'unknown';
  } finally {
    markFlag('sending', conversationId, false);
  }
}

/** What answering a card sends. */
export interface Answering {
  projectId: string;
  conversationId: string;
  /** The questionnaire's answer, naming its call. */
  answer: AskUserAnswer;
  /** The user's Spaces, read at the press. */
  spaces: ChatSpaceContext;
}

/**
 * How the server says a card's call already stands, when it refused an answer
 * because the call was answered (409 with the call in the error envelope).
 * @param err - What the request failed with.
 * @returns The call's result, when it ended in success.
 */
function callAlreadyAnswered(err: unknown): CardResult | undefined {
  if (!(err instanceof ApiException) || err.status !== 409) return undefined;
  const call = err.details?.call as { status?: unknown; output?: unknown } | undefined;
  return call?.status === 'success' ? (call.output as CardResult) : undefined;
}

/**
 * Change a flag kept per conversation.
 * @param key - Which flag.
 * @param conversationId - The conversation.
 * @param on - Set or cleared.
 */
function markFlag(key: keyof ChatLiveState, conversationId: string, on: boolean): void {
  useChatLive.setState((s) => {
    const { [conversationId]: _was, ...rest } = s[key];
    return { [key]: on ? { ...rest, [conversationId]: true as const } : rest };
  });
}

/**
 * Asked when the tab is shown or hidden: a hidden tab stops syncing, and one
 * shown again asks at once.
 */
function onVisibility(): void {
  if (showing === null) return;
  if (tabVisible()) void syncNow(showing.conversationId);
  else scheduleSync(showing);
}

export const chatLive = {
  /**
   * Send a message to a conversation, once the one this page sent before it
   * was answered.
   * @param sending - What is sent, and where.
   * @param options - How it is sent.
   * @returns How it ended.
   */
  send(sending: Sending, options: SendOptions = {}): Promise<SendOutcome> {
    const before = sendChains.get(sending.conversationId) ?? Promise.resolve();
    const mine = before.then(() => sendOne(sending, options));
    const chained = mine.catch(() => undefined);
    sendChains.set(sending.conversationId, chained);
    void chained.then(() => {
      if (sendChains.get(sending.conversationId) === chained) sendChains.delete(sending.conversationId);
    });
    return mine;
  },
  /**
   * Answer the card a conversation's run stopped at; the run it resumes is
   * attached to, and the card is drawn as the server says it stands.
   * @param answering - The answer, and where.
   * @returns When the answer is settled one way or the other.
   */
  async answerCard(answering: Answering): Promise<void> {
    const { projectId, conversationId, answer, spaces } = answering;
    const { toolCallId } = answer;
    try {
      const body = await chatBody(projectId, conversationId, spaces, { answer, message: '' });
      const answered = await chatApi.sendMessage(body, newId());
      if (answered.running) {
        if (isShowing(conversationId) && !isReadingRun(conversationId)) void attach(conversationId);
        return;
      }
      // The run ended before it ran (a shutdown, a failed check, no credits): what it left is in the history.
      await readLatest(conversationId);
    } catch (err) {
      const stands = callAlreadyAnswered(err);
      if (stands !== undefined) {
        settleAsk(conversationId, toolCallId, stands);
        return;
      }
      tell({ projectId, conversationId, ...readMishap(err) });
      // The server may have stored the answer and opened its run before the request broke off.
      if (isShowing(conversationId) && !isReadingRun(conversationId)) void attach(conversationId);
    }
  },
  /**
   * Stop the run that holds a conversation. The stream goes on to its end,
   * where the server writes that it was stopped.
   * @param projectId - Its project.
   * @param conversationId - The conversation.
   * @returns When the server answered.
   */
  async stop(projectId: string, conversationId: string): Promise<void> {
    markFlag('stopping', conversationId, true);
    try {
      await chatApi.stop(conversationId, projectId, runNamedIn(conversationId));
    } catch (err) {
      tell({ projectId, conversationId, ...readMishap(err) });
    } finally {
      markFlag('stopping', conversationId, false);
    }
  },
  /**
   * Take a waiting message back: into the box, or away.
   * @param projectId - Its project.
   * @param conversationId - The conversation.
   * @param item - The message.
   * @param how - Back into the box, or deleted.
   * @returns When the server answered.
   */
  async takeBack(projectId: string, conversationId: string, item: ChatPendingItem, how: 'retract' | 'delete'): Promise<void> {
    chatWaiting.busy(conversationId, item.id, how);
    try {
      const status = await chatApi.removeQueued(conversationId, item.id, projectId);
      // Taken: a run has it, and it shows in the reply soon.
      if (status === 'taken') return;
      chatWaiting.remove(conversationId, item.id);
      composerHistory.tookBack(conversationId, item.id);
      // Gone: another page took it back first, so it is not this page's to put back.
      if (status !== 'removed' || how !== 'retract') return;
      // A send under way empties the box once it is answered; the words go in after.
      await sendChains.get(conversationId);
      const draft = conversationRuntime.draftOf(conversationId);
      conversationRuntime.setDraft(conversationId, draft === '' ? item.words : `${item.words}\n${draft}`);
      // They were sent once already, so they go back whole; the limits are
      // the server's to hold the next send to.
      if (item.chips.length > 0) {
        chatAttachments.add(
          conversationId,
          item.chips.map(readyItem),
          { maxItems: Infinity, maxChars: Infinity },
        );
      }
    } catch (err) {
      tell({ projectId, conversationId, ...readMishap(err) });
    } finally {
      chatWaiting.busy(conversationId, item.id, undefined);
    }
  },
  /**
   * Show a conversation: sync it at once and every interval after, attaching
   * to whatever run holds it.
   * @param projectId - Its project.
   * @param conversationId - The conversation.
   */
  show(projectId: string, conversationId: string): void {
    if (showing?.conversationId === conversationId) return;
    if (showing !== null) chatLive.hide(showing.conversationId);
    showing = { projectId, conversationId, timer: null, intervalMs: null, syncing: false, fresh: true };
    if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVisibility);
    void syncNow(conversationId);
  },
  /**
   * Ask again where a conversation stands, when it is the one shown.
   * @param conversationId - The conversation.
   * @returns When the answer is taken.
   */
  sync(conversationId: string): Promise<void> {
    return syncNow(conversationId);
  },
  /**
   * Stop showing a conversation: no more syncs, and its stream is let go of.
   * Its run goes on on the server.
   * @param conversationId - The conversation.
   */
  hide(conversationId: string): void {
    if (showing?.conversationId !== conversationId) return;
    if (showing.timer !== null) clearTimeout(showing.timer);
    showing = null;
    if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisibility);
    letGoOfRun(conversationId);
  },
};

/** Forget everything between test cases. */
export function resetChatLiveForTests(): void {
  if (showing !== null) chatLive.hide(showing.conversationId);
  attaching.clear();
  askedAgain.clear();
  sendChains.clear();
  latestRead.clear();
  useChatLive.setState({ sending: {}, stopping: {} });
}
