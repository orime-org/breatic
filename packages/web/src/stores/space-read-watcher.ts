// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The Project page answers the Agent's reads of Spaces by itself (inner#2258,
 * design 5.2).
 *
 * A turn that calls `request_space_content` stops there, and the server
 * resumes it once the page sends what it read. Once the turn has settled and
 * let the conversation go, the server lists it as paused at a read and
 * publishes that; collab relays it only to this user's connections on the
 * project's meta document as `chat:awaiting-read`, which the Project page
 * hands here. This watcher lives as long as the Project page, not the Agent
 * column, and starts answering only while the tab is in view: a hidden tab
 * may be throttled, frozen or discarded by the browser, so what waits then is
 * answered once the tab is back; an answer or a list read already under way
 * when the tab goes hidden goes on. It learns of a paused turn two ways: that
 * message, and the paused conversations `GET /chat/agent-status` lists in `awaiting_read_ids` (a turn
 * paused at the old card before the server kept that list included), read
 * when the watcher opens, when the tab comes back into view or resumes from
 * frozen, and when the page comes back from the back/forward cache, each only
 * in view. For each it reads the conversation's history, reads the Spaces the waiting
 * call asks for and sends them back as `shared_spaces`, with no card. One
 * answer of a conversation runs at a time; announced again meanwhile, it runs
 * once more when that one is over, reading the history afresh. Each waiting
 * call is answered at most once by this page; one the watcher's closing cut
 * off while its Spaces were being read is taken up again by the next answer,
 * and a history read of a watcher since closed ends quietly, as does one that
 * failed while a rerun waits, which tells its own failure. A 409 because the
 * turn is busy (it was resumed elsewhere, and says so again if it pauses
 * again, when the call is taken up anew) or because another page answered
 * first is said to nobody. Any other failure of a conversation's answer is told to a panel
 * showing that conversation and is not sent again: the page has given up on
 * that read, and the reply's reading line says so (design 5.5). A list of the
 * waiting conversations that could not be read tells nobody, as no read may
 * wait at all; the reads waiting then say so on their replies. A message lost
 * while the page is closed, offline or hidden is made up only by those list
 * reads.
 */
import { newId, spaceRequestInputSchema, ASK_AWAITING_DATA_PART, GENERATION_PAUSED_REASON } from '@breatic/shared';
import type { ChatSpaceContext, SharedSpace, SpaceRequestInput } from '@breatic/shared';
import { chatApi } from '@web/data/api/chat';
import { tabVisible } from '@web/lib/tab-visible';
import type { StoredUiMessage } from '@web/data/api/chat';
import { ApiException } from '@web/data/api/types';
import { chatBody } from '@web/stores/chat-body';
import { readMishap, tell } from '@web/stores/chat-mishaps';

/** What a read of Spaces gives back. */
export interface SpacesRead {
  /** The Spaces asked for, as read. */
  spaces: SharedSpace[];
  /** The user's Spaces as they stand now, which every `/chat/message` body carries. */
  context: ChatSpaceContext;
}

/** What the Project page lends the watcher. */
export interface SpaceReadAnswerer {
  /** Read the Spaces a waiting call asks for; rejects once `signal` is raised. */
  read: (input: SpaceRequestInput, signal: AbortSignal) => Promise<SpacesRead>;
}

/** The Project page the watcher is open for. */
interface Opened {
  projectId: string;
  answerer: SpaceReadAnswerer;
  /** Raised when the watcher closes: every read it holds ends. */
  stop: AbortController;
}

/** A read the history holds as still waiting. */
interface WaitingRead {
  toolCallId: string;
  input: SpaceRequestInput;
}

/** The tool whose calls the page answers. */
const READ_TOOL_PART = 'tool-request_space_content';

/** The page open now, or null. */
let opened: Opened | null = null;

/**
 * The read calls this browser page took up, by conversation and call id as
 * the server knows them, and whether it gave up on them. A call is answered
 * at most once: a pause is told about from several places (the message, and
 * the list read at every opening, on the tab's return to view and after the
 * back/forward cache), and a
 * refused answer is not sent again (design 5.2). It lives as long as the page,
 * past the watcher closing and opening again when the meta connection drops
 * and comes back.
 */
const calls = new Map<string, 'taken' | 'gave-up'>();

/**
 * The conversations whose history this page could not read when it went to
 * answer them, so it does not know which read waits; cleared once a later
 * answer of an open watcher reads the history, or the user sends a message
 * in the conversation.
 */
const unreadHistories = new Set<string>();

/**
 * The conversations an answer of this page is under way for, each with
 * whether it was announced again meanwhile. One answer of a conversation
 * runs at a time: an announcement while one runs only asks for one more run
 * once it is over, which reads the history afresh.
 */
const answering = new Map<string, boolean>();

/**
 * Whether the last read of which conversations wait at a read failed; cleared
 * when a later one reads, and when the watcher opens or closes.
 */
let listUnread = false;

/** Told whenever what hasGivenUp answers may have changed. */
const givenUpListeners = new Set<() => void>();

/**
 * The `error.reason` a refusal carries, read where the busy-turn check reads it.
 * @param err - The refusal.
 * @returns The reason, if any.
 */
function reasonOf(err: ApiException): unknown {
  return err.details?.reason ?? err.reason;
}

/** How long to wait before answering again when a paused refusal names no Retry-After. */
const DEFAULT_PAUSED_RETRY_SECONDS = 30;

/**
 * Whether an answer failed because the server was restarting or out of reach, not because it refused the answer.
 * @param err - What the send rejected with.
 * @returns Whether to take the call up again at the next opening.
 */
function unreachable(err: unknown): boolean {
  if (!(err instanceof ApiException)) return false;
  if (err.network) return true;
  if (err.status === 503 && reasonOf(err) === 'shutting_down') return true;
  return !err.fromServer && (err.status === 502 || err.status === 503 || err.status === 504);
}

/**
 * A read call's key, as the server knows it: by conversation and call id.
 * @param conversationId - The conversation.
 * @param toolCallId - The read's call.
 * @returns The key.
 */
function callKey(conversationId: string, toolCallId: string): string {
  return `${conversationId}:${toolCallId}`;
}

/** Tell whoever draws a read that whether it was given up on may have changed. */
function givenUpChanged(): void {
  for (const listener of givenUpListeners) listener();
}

/**
 * Note whether which conversations wait at a read is unknown to this page.
 * @param unread - Whether the list could not be read.
 */
function markListUnread(unread: boolean): void {
  if (listUnread === unread) return;
  listUnread = unread;
  givenUpChanged();
}

/** Told once an answer of this watcher resumed a conversation's turn, or may have before its request broke off. */
const resumedListeners = new Set<(conversationId: string) => void>();

/**
 * The read a conversation's history holds as still waiting: a
 * `request_space_content` call the server named as the one the turn stopped
 * at, with nothing answering it yet.
 * @param messages - The newest page of the history.
 * @returns The read, or null when none waits.
 */
function waitingReadIn(messages: readonly StoredUiMessage[]): WaitingRead | null {
  for (const message of [...messages].reverse()) {
    if (message.role !== 'assistant') continue;
    const named = new Set(
      message.parts.flatMap((p) => (p.type === ASK_AWAITING_DATA_PART ? [(p as { data?: { toolCallId?: unknown } }).data?.toolCallId] : [])),
    );
    for (const part of message.parts) {
      const call = part as { type: string; toolCallId?: unknown; state?: unknown; input?: unknown };
      if (call.type !== READ_TOOL_PART || call.state !== 'input-available' || typeof call.toolCallId !== 'string') continue;
      if (!named.has(call.toolCallId)) continue;
      const input = spaceRequestInputSchema.safeParse(call.input);
      if (input.success) return { toolCallId: call.toolCallId, input: input.data };
    }
    return null;
  }
  return null;
}

/**
 * Answer the read a conversation's turn is paused at, if one is: read the
 * history, read the Spaces asked for and send them back. Each waiting call is
 * taken up at most once by this page, however many times it is announced, and
 * one answer of a conversation runs at a time; one announced meanwhile runs
 * once more after it, on the watcher open then.
 * @param page - The page open now.
 * @param conversationId - The conversation.
 * @returns When the answer is over, however it ended.
 */
async function answer(page: Opened, conversationId: string): Promise<void> {
  if (answering.has(conversationId)) {
    answering.set(conversationId, true);
    return;
  }
  answering.set(conversationId, false);
  try {
    await answerOnce(page, conversationId);
  } finally {
    const again = answering.get(conversationId) === true;
    answering.delete(conversationId);
    if (again && opened !== null && opened.projectId === page.projectId) void answer(opened, conversationId);
  }
}

/**
 * One run of `answer`, with no other answer of the conversation under way.
 * @param page - The page open now.
 * @param conversationId - The conversation.
 * @returns When it is over, however it ended.
 */
async function answerOnce(page: Opened, conversationId: string): Promise<void> {
  // Only reading the Spaces follows the watcher's closing, so only a failure
  // after the call was taken and before sending can be the closing's doing.
  let sending = false;
  let call: string | null = null;
  try {
    const history = await chatApi.readConversation(conversationId);
    // A watcher since closed acts on nothing it read, the unread mark
    // included: the opening after it reads the list again.
    if (opened !== page) return;
    if (unreadHistories.delete(conversationId)) givenUpChanged();
    const waiting = waitingReadIn(history.messages);
    if (waiting === null) return;
    const key = callKey(conversationId, waiting.toolCallId);
    if (calls.has(key)) return;
    calls.set((call = key), 'taken');
    givenUpChanged();
    const { spaces, context } = await page.answerer.read(waiting.input, page.stop.signal);
    sending = true;
    const body = await chatBody(page.projectId, conversationId, context, {
      message: '',
      shared_spaces: { toolCallId: waiting.toolCallId, spaces },
    });
    await chatApi.sendMessage(body, newId());
    for (const listener of resumedListeners) listener(conversationId);
  } catch (err) {
    // A history read of a watcher since closed says nothing either way, as
    // its success would not: the opening after it reads the list again.
    if (call === null && opened !== page) return;
    // A history read that failed while the conversation was announced again
    // says nothing: the run after this one reads the history afresh, and its
    // failure is the one told.
    if (call === null && answering.get(conversationId) === true) return;
    if (call !== null && !sending && page.stop.signal.aborted) {
      // Cut off by the closing before anything was sent: taken up again by
      // the next answer of the conversation, which a watcher opened since
      // asks for once it looks, as at every opening.
      calls.delete(call);
      givenUpChanged();
      return;
    }
    // Busy: the turn was resumed elsewhere. That page may yet fail to take it
    // and the server hand the turn back still waiting, so the call is this
    // page's to take up again when it is announced anew. Answered already:
    // another page of the user's read it first. Neither is anything for the
    // user to do.
    if (err instanceof ApiException && err.status === 409 && err.details?.reason === 'turn_busy') {
      if (call !== null) {
        calls.delete(call);
        givenUpChanged();
      }
      return;
    }
    if (err instanceof ApiException && err.status === 409 && err.details?.call !== undefined) return;
    // New generation is paused for a deployment (inner#2522): the turn stays paused at this read, so the page keeps
    // it and answers again once Retry-After has passed, while the tab is in view; a hidden tab answers on its return.
    if (err instanceof ApiException && err.status === 503 && reasonOf(err) === GENERATION_PAUSED_REASON) {
      if (call !== null) {
        calls.delete(call);
        givenUpChanged();
      }
      const timer = setTimeout(() => {
        if (opened === page && tabVisible()) void answer(page, conversationId);
      }, (err.retryAfterSeconds ?? DEFAULT_PAUSED_RETRY_SECONDS) * 1000);
      page.stop.signal.addEventListener('abort', () => clearTimeout(timer), { once: true });
      return;
    }
    // The server is restarting or could not be reached, as during that deployment: the call is this page's to take
    // up again at its next opening, as for a busy turn.
    if (unreachable(err)) {
      if (call !== null) {
        calls.delete(call);
        givenUpChanged();
      }
      return;
    }
    if (call === null) unreadHistories.add(conversationId);
    else calls.set(call, 'gave-up');
    givenUpChanged();
    tell({ projectId: page.projectId, conversationId, ...readMishap(err) });
    // The server may have stored the content, and how its turn ended, before the request broke off.
    if (sending) for (const listener of resumedListeners) listener(conversationId);
  }
}

/**
 * Read which conversations of this project are paused at a read, and answer
 * each, if the tab is in view.
 * @param page - The page open now.
 */
function answerListed(page: Opened): void {
  if (!tabVisible()) return;
  void chatApi
    .agentStatus(page.projectId)
    .then((listed) => {
      if (opened !== page) return;
      markListUnread(false);
      for (const id of listed.awaiting_read_ids) void answer(page, id);
    })
    .catch((err: unknown) => {
      if (opened !== page) return;
      // Which reads wait is not known, so none of them is taken up until one
      // is announced or the list is read again; each such read says so on its
      // reply, and no read may be waiting at all, so nothing is told.
      console.error('[chat] the reads waiting on this project could not be read', err);
      markListUnread(true);
    });
}

export const spaceReadWatcher = {
  /**
   * Open the watcher for the Project page, and answer each conversation the
   * server lists as paused at a read, now if the tab is in view and otherwise
   * once it is.
   * @param projectId - The project.
   * @param answerer - How the page reads Spaces.
   * @returns A close, for when the page goes.
   */
  open(projectId: string, answerer: SpaceReadAnswerer): () => void {
    opened?.stop.abort();
    const page: Opened = { projectId, answerer, stop: new AbortController() };
    opened = page;
    markListUnread(false);
    /**
     * A page restored from the back/forward cache missed every message sent
     * while it was frozen, so it reads the list again.
     * @param event - The page being shown.
     */
    const onPageShow = (event: PageTransitionEvent): void => {
      if (event.persisted) answerListed(page);
    };
    /**
     * A tab back in view answers what waited while it was hidden. A frozen tab
     * may resume still hidden, and one shown straight from frozen may fire
     * `resume` and `pageshow` with no `visibilitychange`, so both are heard
     * and the list is read only in view.
     * @returns Nothing.
     */
    const onShown = (): void => answerListed(page);
    window.addEventListener('pageshow', onPageShow);
    document.addEventListener('visibilitychange', onShown);
    document.addEventListener('resume', onShown);
    answerListed(page);
    return () => {
      window.removeEventListener('pageshow', onPageShow);
      document.removeEventListener('visibilitychange', onShown);
      document.removeEventListener('resume', onShown);
      if (opened !== page) return;
      page.stop.abort();
      opened = null;
      // Another project's page, or this one reopened, reads its own list.
      markListUnread(false);
    };
  },
  /**
   * Answer a conversation the server says paused at a read of Spaces, if the
   * tab is in view; a hidden one reads the list once back in view.
   * @param projectId - The project the message was relayed on.
   * @param conversationId - The conversation.
   */
  awaitingRead(projectId: string, conversationId: string): void {
    if (opened?.projectId === projectId && tabVisible()) void answer(opened, conversationId);
  },
  /**
   * Be told when an answer of this watcher resumed a turn, or was sent and may
   * have, so the page showing that conversation reads it.
   * @param listener - Told with the conversation.
   * @returns The way to stop being told.
   */
  onResumed(listener: (conversationId: string) => void): () => void {
    resumedListeners.add(listener);
    return () => resumedListeners.delete(listener);
  },
  /**
   * Whether this page gave up on a read. A call it took and could not answer
   * is given up for good, as it is never sent again from this page; a call
   * it never took is given up while its conversation's history or the list
   * could not be read, until an unread mark is cleared.
   * @param conversationId - The conversation.
   * @param toolCallId - The read's call.
   * @returns Whether it was given up on.
   */
  hasGivenUp(conversationId: string, toolCallId: string): boolean {
    const state = calls.get(callKey(conversationId, toolCallId));
    if (state !== undefined) return state === 'gave-up';
    return unreadHistories.has(conversationId) || listUnread;
  },
  /**
   * Forget that this page could not read a conversation's history: the user
   * sent a message in it, which is what a read given up on asks for. The
   * read the turn stops at next is then not drawn as given up on, unless the
   * list could not be read either.
   * @param conversationId - The conversation.
   */
  forget(conversationId: string): void {
    if (unreadHistories.delete(conversationId)) givenUpChanged();
  },
  /**
   * Be told whenever what hasGivenUp answers may have changed.
   * @param listener - Told with nothing; ask hasGivenUp.
   * @returns The way to stop being told.
   */
  onGivenUp(listener: () => void): () => void {
    givenUpListeners.add(listener);
    return () => givenUpListeners.delete(listener);
  },
};

/** Close the watcher between test cases; the listeners of other modules stay. */
export function resetSpaceReadWatcherForTests(): void {
  opened?.stop.abort();
  opened = null;
  calls.clear();
  answering.clear();
  unreadHistories.clear();
  listUnread = false;
}
