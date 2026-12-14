// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Streams opened through `sseStream` while this page's account is in doubt
 * (inner#2399 design §5.1, §6.5): an open waits for a recheck that is out, no
 * stream opens once the page no longer runs as its own account, and a stream
 * being read is ended quietly when the page leaves it.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const fetchEventSourceMock = vi.hoisted(() => vi.fn());
vi.mock('@microsoft/fetch-event-source', () => ({ fetchEventSource: fetchEventSourceMock }));
vi.mock('@web/data/deployment/stale-release', () => ({ checkStaleRelease: async () => false }));
vi.mock('@web/lib/toast', () => ({ muteToasts: () => undefined }));

import { sseStream } from '@web/data/stream/sse';
import {
  _resetAccountSwitchForTests,
  applyAccountEvent,
  recheckAccount,
} from '@web/data/session/account-switch';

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
 * Open a stream with fresh callbacks.
 * @returns The stream's promise and its callbacks.
 */
function open(): { done: Promise<void>; onError: ReturnType<typeof vi.fn>; onClose: ReturnType<typeof vi.fn> } {
  const onError = vi.fn();
  const onClose = vi.fn();
  const done = sseStream({ url: '/mini-tools/text', body: {}, parseEvent: (d) => d, onEvent: () => undefined, onError, onClose });
  return { done, onError, onClose };
}

beforeEach(() => {
  _resetAccountSwitchForTests();
  fetchEventSourceMock.mockReset();
  fetchEventSourceMock.mockResolvedValue(undefined);
});

afterEach(() => {
  _resetAccountSwitchForTests();
});

describe('opening a stream', () => {
  it('waits for a recheck that is out before it connects', async () => {
    const answer = deferred<{ id: string; email: string }>();
    const done = recheckAccount({ userId: 'u-a', sessionEnded: () => false, ask: () => answer.promise });
    const stream = open();
    await flush();
    expect(fetchEventSourceMock).not.toHaveBeenCalled();

    answer.resolve({ id: 'u-a', email: 'a@example.test' });
    await done;
    await stream.done;
    expect(fetchEventSourceMock).toHaveBeenCalledOnce();
  });

  it('does not connect once the page no longer runs as its own account, and reports nothing', async () => {
    applyAccountEvent({ kind: 'other-signed-in', email: 'b@example.test' });
    const stream = open();
    await stream.done;
    expect(fetchEventSourceMock).not.toHaveBeenCalled();
    expect(stream.onError).not.toHaveBeenCalled();
  });
});

describe('a stream being read', () => {
  it('ends without an error when the page leaves its account', async () => {
    let signal: AbortSignal | undefined;
    fetchEventSourceMock.mockImplementation((_url: string, options: { signal?: AbortSignal }) => {
      signal = options.signal;
      return new Promise<void>((_resolve, reject) => {
        options.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
      });
    });
    const stream = open();
    await flush();
    expect(signal?.aborted).toBe(false);

    applyAccountEvent({ kind: 'signed-out' });
    await stream.done;
    expect(signal?.aborted).toBe(true);
    expect(stream.onError).not.toHaveBeenCalled();
  });

  it('keeps reading while the page stays on its own account', async () => {
    let signal: AbortSignal | undefined;
    fetchEventSourceMock.mockImplementation((_url: string, options: { signal?: AbortSignal }) => {
      signal = options.signal;
      return Promise.resolve();
    });
    await open().done;
    applyAccountEvent({ kind: 'answered-same' });
    expect(signal?.aborted).toBe(false);
  });
});

describe('a caller that gives up while the account is rechecked', () => {
  it('opens nothing once the caller aborted during the wait', async () => {
    const answer = deferred<{ id: string; email: string }>();
    const done = recheckAccount({ userId: 'u-a', sessionEnded: () => false, ask: () => answer.promise });
    const caller = new AbortController();
    const onError = vi.fn();
    const stream = sseStream({ url: '/mini-tools/text', body: {}, parseEvent: (d) => d, onEvent: () => undefined, onError, signal: caller.signal });
    caller.abort();
    answer.resolve({ id: 'u-a', email: 'a@example.test' });
    await done;
    await stream;
    expect(fetchEventSourceMock).not.toHaveBeenCalled();
    expect(onError).not.toHaveBeenCalled();
  });
});

describe('a browser without AbortSignal.any', () => {
  it('still hands the caller\'s abort to the transport', async () => {
    vi.stubGlobal('AbortSignal', new Proxy(AbortSignal, { get: (target, key) => (key === 'any' ? undefined : Reflect.get(target, key)) }));
    const caller = new AbortController();
    const seen: boolean[] = [];
    // The caller gives up while the stream is being read.
    fetchEventSourceMock.mockImplementation((_url: string, options: { signal?: AbortSignal }) => {
      seen.push(options.signal?.aborted ?? false);
      caller.abort();
      seen.push(options.signal?.aborted ?? false);
      return Promise.resolve();
    });
    const onError = vi.fn();
    await sseStream({ url: '/mini-tools/text', body: {}, parseEvent: (d) => d, onEvent: () => undefined, onError, signal: caller.signal });
    vi.unstubAllGlobals();
    expect(onError).not.toHaveBeenCalled();
    expect(seen).toEqual([false, true]);
  });
});
