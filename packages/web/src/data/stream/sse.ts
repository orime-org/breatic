// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { fetchEventSource } from '@microsoft/fetch-event-source';
import { getLocale, t } from '@breatic/shared';

import { API_BASE_PATH } from '@web/data/api/base-path';
import { checkStaleRelease } from '@web/data/deployment/stale-release';
import { accountGateOpen, onAccountLeft } from '@web/data/session/account-switch';

/** The content-type of a stream that opened. Anything else is an answer. */
const EVENT_STREAM = 'text/event-stream';

/**
 * The request never reached the server.
 *
 * Offline, DNS, connection refused, the server not running. Nothing was sent,
 * so nothing was stored — not the reply, and not even the message the user
 * typed, which the server writes as the first thing inside the turn. Telling
 * these apart from a stream that opened and then died matters: one leaves a
 * half-written reply on the record, the other leaves no record at all.
 */
export class StreamUnreachableError extends Error {
  /**
   * Build one from whatever the transport threw.
   * @param cause - The underlying failure, kept for logs
   */
  constructor(readonly cause: unknown) {
    super('the request never reached the server');
    this.name = 'StreamUnreachableError';
  }
}

/**
 * The stream opened and then died before the server said it was done.
 *
 * The server sees this as the client going away and cannot tell it from the
 * user pressing stop, so it records the turn as stopped — whatever had been
 * written by then is on the record.
 */
export class StreamDroppedError extends Error {
  /**
   * Build one from whatever the transport threw.
   * @param cause - The underlying failure, kept for logs
   */
  constructor(readonly cause: unknown) {
    super('the stream died before the turn ended');
    this.name = 'StreamDroppedError';
  }
}

/**
 * A stream that was refused before it opened.
 *
 * The server answered, and what it answered with was not a stream. The status
 * is what tells the caller which refusal this is, and some of them are
 * recoverable — a conversation that is gone can be replaced, where a
 * permission failure cannot. Nothing was stored either way: the server writes
 * the user's own message inside the turn, which never ran.
 */
export class StreamRefusedError extends Error {
  /**
   * Build a refusal from what the server answered with.
   * @param status - The HTTP status the server answered with
   * @param message - What to tell the user, from the server when it said
   * @param fromServer - The message came out of our own envelope, which is
   *   what makes it a sentence written for this user rather than one this
   *   file supplied because the refusal needed to carry something
   * @param reason - The server's `error.reason`, when it marked the refusal
   * @param details - Every field of the server's `error` body, for refusals
   *   that carry more than a reason (a spend limit's scope, limit and reset)
   */
  constructor(
    readonly status: number,
    message: string,
    readonly fromServer: boolean,
    readonly reason?: string,
    readonly details?: Readonly<Record<string, unknown>>,
  ) {
    super(message);
    this.name = 'StreamRefusedError';
  }
}

/**
 * Decide what a non-streaming response means for the caller.
 *
 * The library's own `defaultOnOpen` looks at `content-type` and throws a
 * hardcoded English Error without reading the body — so the localised
 * `{error:{code,message}}` the server produced for a rejected body was being
 * discarded unread, and the user saw "Expected content-type to be
 * text/event-stream" instead of what was actually wrong.
 * @param response - The response that opened the stream.
 * @throws {StreamRefusedError} When the response is not a stream, carrying the
 *   status and the server's own message when it sent one.
 */
async function readEnvelopeOrOpen(response: Response): Promise<void> {
  const contentType = response.headers.get('content-type');
  if (contentType?.startsWith(EVENT_STREAM)) return;

  let message: string | undefined;
  let reason: string | undefined;
  let details: Readonly<Record<string, unknown>> | undefined;
  try {
    const body = (await response.json()) as
      | { error?: { message?: string; reason?: string } & Record<string, unknown> }
      | undefined;
    message = body?.error?.message;
    reason = body?.error?.reason;
    details = body?.error;
  } catch {
    // A proxy answering with plain text, or a truncated body — there is
    // nothing of ours to read, so fall through to the generic message.
  }
  // Never the library's string: it is hardcoded English and names transport
  // details the user has no use for. The fallback is not that string, but it
  // is still not the server's answer about this request -- so the refusal
  // carries whether the sentence in it came out of our envelope, and whoever
  // shows it decides what to do with one that did not.
  // Decided before the refusal reaches its caller, as `request.ts` does.
  await checkStaleRelease(reason);
  throw new StreamRefusedError(
    response.status,
    message ?? t('server.error.internal'),
    message !== undefined,
    reason,
    details,
  );
}

/**
 * Say how far this attempt got, which is what the caller has to act on.
 *
 * A caller can only tell the user the truth about an attempt it can tell
 * apart from the others: nothing sent, sent and refused, or sent and then cut
 * off. Handing all three over as one error is what makes a caller invent a
 * verdict, and inventing one is how the panel came to say a reply had been
 * stopped when no reply had ever been begun.
 * @param err - Whatever the transport threw
 * @param opened - Whether the stream had opened before this happened
 * @returns The same failure, said in terms of how far it got
 */
function classify(err: unknown, opened: boolean): Error {
  if (err instanceof StreamRefusedError) return err;
  return opened ? new StreamDroppedError(err) : new StreamUnreachableError(err);
}

interface SseOptions<TEvent> {
  /** Endpoint relative to `API_BASE_PATH` (or an absolute URL). */
  url: string;
  /** How the stream is asked for; `POST` unless told otherwise. */
  method?: 'GET' | 'POST';
  /** POST body sent with the open request. */
  body?: unknown;
  /**
   * Parse each `data:` payload into the typed event. The frame's `event:` name
   * comes alongside it (`message` when the server named none), for a stream
   * whose payloads say what they are only by that name.
   */
  parseEvent: (data: string, event: string) => TEvent | null;
  /** Called for every parsed event. */
  onEvent: (event: TEvent) => void;
  /** Called when the stream closes cleanly. */
  onClose?: () => void;
  /** Called on transport / parse / abort error. */
  onError?: (err: unknown) => void;
  /** Abort signal for caller-controlled cancellation. */
  signal?: AbortSignal;
  /** How long the server may say nothing, its heartbeats included, before the stream counts as dropped; no limit when absent. */
  silentMs?: number;
}

/**
 * Server-Sent Events (SSE) wrapper around `@microsoft/fetch-event-source`.
 *
 * Used for streaming endpoints:
 *   - `POST /chat/message` — Agent chat token stream
 *   - `POST /mini-tools/text` — text mini-tool token stream
 *   - `GET /local-agent/events` — what a computer's local Agents are told
 *
 * Both are relative: this wrapper puts them under `API_BASE_PATH`, the same
 * prefix the axios instance uses, so the two transports cannot drift apart.
 *
 * Auth: `credentials: 'include'` makes the browser attach the
 * httpOnly session cookie on the request (2026-05-26
 * cookie migration). No Bearer token is read from JS.
 *
 * Throws an immediate error if 4xx auth fails; otherwise retries on
 * transient network errors (handled by fetch-event-source defaults).
 *
 * Caller controls cancellation via an `AbortController` passed as
 * `signal` — closing the stream when the user clicks Abort.
 * @param root0 - SSE connection options.
 * @param root0.url - Endpoint relative to `API_BASE_PATH`, or an absolute URL.
 * @param root0.method - How the stream is asked for, `POST` by default.
 * @param root0.body - POST body sent with the open request.
 * @param root0.parseEvent - Parses each `data:` payload, with its frame's event name, into a typed event, or null to skip.
 * @param root0.onEvent - Invoked for every successfully parsed event.
 * @param root0.onClose - Invoked when the stream closes cleanly.
 * @param root0.onError - Invoked on transport / parse / abort error.
 * @param root0.signal - Abort signal for caller-controlled cancellation.
 * @param root0.silentMs - How long the server may say nothing before the stream counts as dropped.
 * @returns A promise that resolves when the stream closes or is aborted.
 */
export async function sseStream<TEvent>({
  url,
  method = 'POST',
  body,
  parseEvent,
  onEvent,
  onClose,
  onError,
  signal,
  silentMs,
}: SseOptions<TEvent>): Promise<void> {
  const fullUrl = url.startsWith('http') ? url : `${API_BASE_PATH}${url}`;

  // The stream carries the session cookie outside the axios gate, so it keeps
  // the same one (inner#2399): it opens only while the page runs as its own
  // account, and ends quietly the moment the page leaves it.
  // A caller can give up while the gate waits; nothing opens for it then.
  if (!(await accountGateOpen()) || signal?.aborted) return;
  const leaving = new AbortController();
  const stopWatching = onAccountLeft(() => leaving.abort());
  // Linked by hand: `AbortSignal.any` is missing before Safari 17.4.
  /**
   * End the stream when the caller gives up.
   * @returns Nothing.
   */
  const callerGaveUp = (): void => leaving.abort();
  signal?.addEventListener('abort', callerGaveUp, { once: true });

  // Set once the response turned out to be a stream, which is what separates
  // "never reached the server" from "died on the way".
  let opened = false;

  let silent = false;
  let watching: ReturnType<typeof setTimeout> | undefined;
  /** Count the silence from now; a server gone without a word leaves the connection looking open. */
  const heard = (): void => {
    if (silentMs === undefined) return;
    clearTimeout(watching);
    watching = setTimeout(() => {
      silent = true;
      leaving.abort();
    }, silentMs);
  };

  try {
    heard();
    await fetchEventSource(fullUrl, {
      method,
      headers: {
        'Content-Type': 'application/json',
        // This wrapper does not go through the axios instance, so the header
        // that instance adds is not here — without it the server negotiates
        // from the browser's language rather than the one the user picked.
        'Accept-Language': getLocale(),
      },
      credentials: 'include',
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: leaving.signal,
      openWhenHidden: true,
      async onopen(response) {
        await readEnvelopeOrOpen(response);
        opened = true;
        heard();
      },
      onmessage(msg) {
        // A comment, which is how the server beats, comes here as a message with no data.
        heard();
        if (!msg.data) return;
        const parsed = parseEvent(msg.data, msg.event || 'message');
        if (parsed) onEvent(parsed);
      },
      onclose() {
        onClose?.();
      },
      onerror(err) {
        // Only to stop the retrying: the library reads this handler's return
        // value as "wait this long and try again", and treats a throw as the
        // end. Reporting here as well is what told the caller twice -- the
        // throw comes straight back out of `fetchEventSource` and into the
        // catch below, which is the one place every failure passes through.
        throw err;
      },
    });
    // The library settles an aborted stream as if it had ended well.
    if (silent) throw new Error('the server said nothing');
  } catch (err) {
    // An abort is expected, whether the caller gave up or the page left its account — swallow.
    if (leaving.signal.aborted && !silent) return;
    onError?.(classify(err, opened));
  } finally {
    clearTimeout(watching);
    stopWatching();
    signal?.removeEventListener('abort', callerGaveUp);
  }
}
