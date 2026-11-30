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
 * column, and learns of a paused turn three ways: that message, the paused
 * conversations `GET /chat/running` lists when the watcher opens, and the
 * same read once more when the page comes back from the back/forward cache.
 * For each it reads the conversation's history, reads the Spaces the waiting
 * call asks for and sends them back as `shared_spaces`, with no card; each
 * waiting call is taken up at most once by this page. A 409
 * because the turn is busy (it was resumed elsewhere, and says so again if it
 * pauses again) or because another page answered first is said to nobody;
 * any other failure is told once and not sent again. A message lost while
 * the page is closed or offline is made up only by those reads.
 */
import { newId, spaceRequestInputSchema } from '@breatic/shared';
import type { ChatSpaceContext, SharedSpace, SpaceRequestInput } from '@breatic/shared';
import { chatApi } from '@web/data/api/chat';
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

/** The part the server names a waiting call with. */
const AWAITING = 'data-ask-awaiting';

/** The page open now, or null. */
let opened: Opened | null = null;

/**
 * The read calls this browser page took up, by conversation and call id as
 * the server knows them, each answered at most once: a pause is told about
 * from several places (the message, the list at every opening, the list after
 * the back/forward cache), and a refused answer is not sent again (inner#2258
 * design 5.2). It lives as long as the page, past the watcher closing and
 * opening again when the meta connection drops and comes back; a read the
 * closing cut off before it was sent is taken off, so it is answered after.
 */
const handled = new Set<string>();

/**
 * The read calls this page gave up on: their answer was refused, or failed,
 * and is not sent again (design 5.2). The reply's reading line becomes an
 * ending line for them (design 5.5).
 */
const givenUp = new Set<string>();

/** Told whenever this page gives up on a read. */
const givenUpListeners = new Set<() => void>();

/** Told once an answer of this watcher resumed a conversation's turn. */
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
 * Answer the read a conversation's turn is paused at, if one is: read the
 * history, read the Spaces asked for and send them back. Each waiting call is
 * taken up at most once by this page, however many times it is announced.
 * @param page - The page open now.
 * @param conversationId - The conversation.
 * @returns When the answer is over, however it ended.
 */
async function answer(page: Opened, conversationId: string): Promise<void> {
  let call: string | null = null;
  try {
    const waiting = waitingReadIn((await chatApi.readConversation(conversationId)).messages);
    if (waiting === null || opened !== page) return;
    const key = `${conversationId}:${waiting.toolCallId}`;
    if (handled.has(key)) return;
    handled.add((call = key));
    const { spaces, context } = await page.answerer.read(waiting.input, page.stop.signal);
    const body = await chatBody(page.projectId, conversationId, context, {
      message: '',
      shared_spaces: { toolCallId: waiting.toolCallId, spaces },
    });
    await chatApi.sendMessage(body, newId());
    for (const listener of resumedListeners) listener(conversationId);
  } catch (err) {
    if (page.stop.signal.aborted) {
      if (call !== null) handled.delete(call);
      return;
    }
    // Busy: the turn was resumed elsewhere, and says so again if it pauses
    // again. Answered already: another page of the user's read it first.
    // Neither is anything for the user to do.
    if (err instanceof ApiException && err.status === 409 && (err.details?.reason === 'turn_busy' || err.details?.call !== undefined)) return;
    if (call !== null) {
      givenUp.add(call);
      for (const listener of givenUpListeners) listener();
    }
    tell({ projectId: page.projectId, conversationId, ...readMishap(err) });
  }
}

/**
 * Read which conversations of this project are paused at a read, and answer each.
 * @param page - The page open now.
 */
function answerListed(page: Opened): void {
  void chatApi
    .running(page.projectId)
    .then((listed) => {
      if (opened !== page) return;
      for (const id of listed.awaiting_conversation_ids ?? []) void answer(page, id);
    })
    .catch((err: unknown) => {
      if (opened === page) console.error('[chat] the reads waiting on this project could not be read', err);
    });
}

export const spaceReadWatcher = {
  /**
   * Open the watcher for the Project page, and answer each conversation the
   * server lists as paused at a read.
   * @param projectId - The project.
   * @param answerer - How the page reads Spaces.
   * @returns A close, for when the page goes.
   */
  open(projectId: string, answerer: SpaceReadAnswerer): () => void {
    opened?.stop.abort();
    const page: Opened = { projectId, answerer, stop: new AbortController() };
    opened = page;
    /**
     * A page restored from the back/forward cache missed every message sent
     * while it was frozen, so it reads the list again.
     * @param event - The page being shown.
     */
    const onPageShow = (event: PageTransitionEvent): void => {
      if (event.persisted) answerListed(page);
    };
    window.addEventListener('pageshow', onPageShow);
    answerListed(page);
    return () => {
      window.removeEventListener('pageshow', onPageShow);
      if (opened !== page) return;
      page.stop.abort();
      opened = null;
    };
  },
  /**
   * Answer a conversation the server says paused at a read of Spaces.
   * @param projectId - The project the message was relayed on.
   * @param conversationId - The conversation.
   */
  awaitingRead(projectId: string, conversationId: string): void {
    if (opened?.projectId === projectId) void answer(opened, conversationId);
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
  /**
   * Whether this page gave up on a read: its answer was refused or failed and
   * is not sent again.
   * @param conversationId - The conversation.
   * @param toolCallId - The read's call.
   * @returns Whether it was given up on.
   */
  hasGivenUp(conversationId: string, toolCallId: string): boolean {
    return givenUp.has(`${conversationId}:${toolCallId}`);
  },
  /**
   * Be told whenever this page gives up on a read.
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
  handled.clear();
  givenUp.clear();
}
