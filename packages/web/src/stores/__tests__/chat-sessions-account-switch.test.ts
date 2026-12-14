// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The Agent's run stream while this page's account is in doubt (inner#2399
 * design §5.1, §6.5). It is read through the ai SDK's own fetch, outside the
 * axios gate, so it carries the same gate: attaching waits for a recheck that
 * is out, nothing attaches once the page no longer runs as its own account,
 * and a run being read is let go of when the page leaves it.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@web/lib/toast', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@web/lib/toast')>()),
  muteToasts: () => undefined,
}));

import { chatSessionFor, evictAllChatSessions, isReadingRun, readRun } from '@web/stores/chat-sessions';
import {
  _resetAccountSwitchForTests,
  applyAccountEvent,
  recheckAccount,
} from '@web/data/session/account-switch';

let fetched: string[];

/**
 * A promise and its resolve function.
 * @returns Both.
 */
function deferred<T>(): { promise: Promise<T>; resolve: (v: T) => void } {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

/**
 * Let pending microtasks run.
 * @returns After a macrotask turn.
 */
function flush(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

/**
 * Answer the stream request with a run that keeps going until the request is aborted.
 * @param url - The requested URL.
 * @param init - The request options.
 * @returns A streaming response.
 */
async function endlessRun(url: string, init?: RequestInit): Promise<Response> {
  fetched.push(url);
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      init?.signal?.addEventListener('abort', () => controller.error(new DOMException('aborted', 'AbortError')));
    },
  });
  return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } });
}

beforeEach(() => {
  fetched = [];
  _resetAccountSwitchForTests();
  evictAllChatSessions();
  vi.stubGlobal('fetch', vi.fn(endlessRun));
  chatSessionFor({ projectId: 'p-1', conversationId: 'c-1', history: [], onTitled: () => undefined });
});

afterEach(() => {
  evictAllChatSessions();
  _resetAccountSwitchForTests();
  vi.unstubAllGlobals();
});

describe('attaching to a run', () => {
  it('waits for a recheck that is out before it asks for the stream', async () => {
    const answer = deferred<{ id: string; email: string }>();
    const done = recheckAccount({ userId: 'u-a', sessionEnded: () => false, ask: () => answer.promise });
    const read = readRun('c-1', () => undefined);
    await flush();
    expect(fetched).toEqual([]);

    answer.resolve({ id: 'u-a', email: 'a@example.test' });
    await done;
    await vi.waitFor(() => expect(fetched).toHaveLength(1));
    applyAccountEvent({ kind: 'signed-out' });
    await read;
  });

  it('asks for nothing once the page no longer runs as its own account', async () => {
    applyAccountEvent({ kind: 'other-signed-in', email: 'b@example.test' });
    expect(await readRun('c-1', () => undefined)).toBe('none');
    expect(fetched).toEqual([]);
  });
});

describe('a run being read', () => {
  it('is let go of when the page leaves its account', async () => {
    const read = readRun('c-1', () => undefined);
    await vi.waitFor(() => expect(fetched).toHaveLength(1));
    expect(isReadingRun('c-1')).toBe(true);

    applyAccountEvent({ kind: 'same-signed-in' });
    expect(await read).toBe('let-go');
    expect(isReadingRun('c-1')).toBe(false);
  });
});
