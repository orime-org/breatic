// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The Project page answers the Agent's reads of Spaces by itself (inner#2258,
 * design 5.2).
 *
 * A turn that calls `request_space_content` stops there, and the server
 * resumes it once the page sends what it read. This watcher lives as long as
 * the Project page, not the Agent column: it follows the run stream of each
 * conversation this page sent to or answered, and of each the server says
 * waits at a read when the page opens (`GET /chat/running`, asked once). When
 * a stream ends and the history holds a read still waiting, it reads the
 * Spaces asked for and sends them back as `shared_spaces`, with no card. The
 * server has settled the paused turn before it closes the stream, so the
 * answer does not meet a busy turn; when it does, or another page answered
 * first, nobody is told, and the conversation's next stream decides. Nothing
 * here reads the server on a timer.
 */
import { DefaultChatTransport } from 'ai';
import type { UIMessageChunk } from 'ai';
import { getLocale, newId, spaceRequestInputSchema } from '@breatic/shared';
import type { ChatSpaceContext, SharedSpace, SpaceRequestInput } from '@breatic/shared';
import { chatApi } from '@web/data/api/chat';
import type { StoredUiMessage } from '@web/data/api/chat';
import { ApiException } from '@web/data/api/types';
import { chatBody } from '@web/stores/chat-body';
import { readMishap, tell } from '@web/stores/chat-mishaps';

/** What the Project page lends the watcher. */
export interface SpaceReadAnswerer {
  /** Read the Spaces a waiting call asks for; rejects once `signal` is raised. */
  read: (conversationId: string, input: SpaceRequestInput, signal: AbortSignal) => Promise<SharedSpace[]>;
  /** The user's Spaces as they stand now, which every `/chat/message` body carries. */
  spaces: () => ChatSpaceContext;
}

/** The Project page the watcher is open for. */
interface Opened {
  projectId: string;
  answerer: SpaceReadAnswerer;
  /** Raised when the page closes: every stream and read it holds ends. */
  stop: AbortController;
}

/** A read the history holds as still waiting. */
interface WaitingRead {
  toolCallId: string;
  input: SpaceRequestInput;
}

/** How sending what was read ended. */
type Answered = 'resumed' | 'not-now' | 'refused';

/** The tool whose calls the page answers. */
const READ_TOOL_PART = 'tool-request_space_content';

/** The part the server names a waiting call with. */
const AWAITING = 'data-ask-awaiting';

/** The page open now, or null. */
let opened: Opened | null = null;

/** The conversations a follow is under way for. */
const following = new Set<string>();

/**
 * The follows asked for while one under way was already looking: a run
 * opened since, which the look it was on may have missed.
 */
const askedAgain = new Set<string>();

/** Told once an answer of this watcher resumed a conversation's turn. */
const resumedListeners = new Set<(conversationId: string) => void>();

/**
 * Read a conversation's run stream, from its start, to its end.
 * @param conversationId - The conversation.
 * @param signal - Raised when the page closes.
 * @returns Whether a run's stream was there to read.
 * @throws {unknown} What the connection failed with.
 */
async function readStreamToEnd(conversationId: string, signal: AbortSignal): Promise<boolean> {
  const wire = new DefaultChatTransport<StoredUiMessage>({
    api: chatApi.streamPath(conversationId),
    credentials: 'include',
    prepareReconnectToStreamRequest: () => ({
      api: chatApi.streamPath(conversationId),
      credentials: 'include',
      headers: { 'Accept-Language': getLocale() },
    }),
  });
  const stream: ReadableStream<UIMessageChunk> | null = await wire.reconnectToStream({ chatId: conversationId, abortSignal: signal });
  if (stream === null) return false;
  const reader = stream.getReader();
  try {
    for (let next = await reader.read(); !next.done; next = await reader.read()) {
      if (signal.aborted) break;
    }
  } finally {
    reader.releaseLock();
  }
  return true;
}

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
      message.parts.flatMap((p) => (p.type === AWAITING ? [(p as { data?: { toolCallId?: unknown } }).data?.toolCallId] : [])),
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
 * Read the Spaces a waiting call asks for and send them back.
 * @param page - The page open now.
 * @param conversationId - The conversation.
 * @param waiting - The read.
 * @returns `resumed` when the turn goes on; `not-now` when it was busy or
 *   another page answered first, which is said to nobody; `refused` otherwise,
 *   once the user is told.
 */
async function answer(page: Opened, conversationId: string, waiting: WaitingRead): Promise<Answered> {
  try {
    const spaces = await page.answerer.read(conversationId, waiting.input, page.stop.signal);
    const body = await chatBody(page.projectId, conversationId, page.answerer.spaces(), {
      message: '',
      shared_spaces: { toolCallId: waiting.toolCallId, decision: 'shared', spaces },
    });
    await chatApi.sendMessage(body, newId());
    for (const listener of resumedListeners) listener(conversationId);
    return 'resumed';
  } catch (err) {
    if (page.stop.signal.aborted) return 'refused';
    // Busy: the turn has not settled yet. Answered already: another page of
    // the user's read it first. Neither is anything for the user to do.
    if (err instanceof ApiException && err.status === 409 && (err.details?.reason === 'turn_busy' || err.details?.call !== undefined)) {
      return 'not-now';
    }
    tell({ projectId: page.projectId, conversationId, ...readMishap(err) });
    return 'refused';
  }
}

/**
 * Follow one conversation until no read of it waits: read each run stream to
 * its end, then answer a read the history holds as waiting.
 * @param page - The page open now.
 * @param conversationId - The conversation.
 * @returns When the follow is over.
 */
async function followUntilSettled(page: Opened, conversationId: string): Promise<void> {
  // A stream ended with nothing waiting, so a missing stream after it means
  // the conversation has settled and its history need not be read again.
  let settledOnce = false;
  try {
    for (;;) {
      if (opened !== page) return;
      // A follow asked for until now is served by the look that follows.
      askedAgain.delete(conversationId);
      const streamed = await readStreamToEnd(conversationId, page.stop.signal);
      if (opened !== page) return;
      // A follow asked for during that look names a run it may have missed,
      // whose history is read before letting go.
      if (!streamed && settledOnce && !askedAgain.delete(conversationId)) return;
      const read = await chatApi.readConversation(conversationId);
      if (opened !== page) return;
      const waiting = waitingReadIn(read.messages);
      if (waiting === null) {
        // A run that ended may have handed over to one opened for what
        // waited; it is followed too.
        if (!streamed && !askedAgain.delete(conversationId)) return;
        settledOnce = true;
        continue;
      }
      // Busy, or answered by another page: only a run's stream says when to
      // try again, so a look that finds none ends the follow.
      const answered = await answer(page, conversationId, waiting);
      if (answered === 'refused') return;
      settledOnce = answered === 'not-now';
    }
  } catch (err) {
    // Asked again the next time this page sends to it, or opens; a lost
    // connection is not promised more than that.
    if (!page.stop.signal.aborted) console.error('[chat] a read of Spaces is not being followed', err);
  } finally {
    // A page opened since keeps its own follows.
    if (opened === page) {
      following.delete(conversationId);
      askedAgain.delete(conversationId);
    }
  }
}

export const spaceReadWatcher = {
  /**
   * Open the watcher for the Project page, and follow each conversation the
   * server says is running or waits at a read.
   * @param projectId - The project.
   * @param answerer - How the page reads Spaces and what it says of them.
   * @returns A close, for when the page goes.
   */
  open(projectId: string, answerer: SpaceReadAnswerer): () => void {
    if (opened !== null) opened.stop.abort();
    following.clear();
    askedAgain.clear();
    const page: Opened = { projectId, answerer, stop: new AbortController() };
    opened = page;
    /** A navigation cuts every stream off; the page is going, so nothing it held is said. */
    const onPageHide = (): void => {
      page.stop.abort();
    };
    window.addEventListener('pagehide', onPageHide);
    // A run going on now may pause at a read later, and one paused waits for
    // this page: both are followed.
    void chatApi
      .running(projectId)
      .then((answer) => {
        if (opened !== page) return;
        for (const id of [...answer.conversation_ids, ...(answer.awaiting_conversation_ids ?? [])]) spaceReadWatcher.follow(id);
      })
      .catch((err: unknown) => console.error('[chat] the reads waiting on this project could not be read', err));
    return () => {
      window.removeEventListener('pagehide', onPageHide);
      if (opened !== page) return;
      page.stop.abort();
      opened = null;
      following.clear();
      askedAgain.clear();
    };
  },
  /**
   * Follow a conversation whose run this page learned of: whatever its turn
   * reads of the Spaces is answered here. A conversation already followed is
   * left as it is.
   * @param conversationId - The conversation.
   */
  follow(conversationId: string): void {
    const page = opened;
    if (page === null) return;
    if (following.has(conversationId)) {
      askedAgain.add(conversationId);
      return;
    }
    following.add(conversationId);
    void followUntilSettled(page, conversationId);
  },
  /**
   * Be told when an answer of this watcher resumed a turn, so the page showing
   * that conversation reads it.
   * @param listener - Told with the conversation.
   * @returns The way to stop being told.
   */
  onResumed(listener: (conversationId: string) => void): () => void {
    resumedListeners.add(listener);
    return () => resumedListeners.delete(listener);
  },
};

/** Close the watcher between test cases; the listeners of other modules stay. */
export function resetSpaceReadWatcherForTests(): void {
  opened?.stop.abort();
  opened = null;
  following.clear();
  askedAgain.clear();
}
