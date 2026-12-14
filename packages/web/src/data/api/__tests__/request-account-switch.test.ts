// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Requests to our backend while this page's account is in doubt
 * (inner#2399 design §5.1, §6.5): they wait while a recheck is out, and once
 * the page no longer runs as its own account they are refused here, before
 * any of them reaches the network under the other account's cookie.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AxiosAdapter, InternalAxiosRequestConfig } from 'axios';

vi.mock('@web/data/deployment/stale-release', () => ({ checkStaleRelease: async () => false }));
vi.mock('@web/lib/toast', () => ({ muteToasts: () => undefined }));

import { ACCOUNT_SWITCHED_REASON, accountCheckRequest, apiGet, request } from '@web/data/api/request';
import { ApiException } from '@web/data/api/types';
import {
  _resetAccountSwitchForTests,
  applyAccountEvent,
  recheckAccount,
} from '@web/data/session/account-switch';

const originalAdapter = request.defaults.adapter;
let sent: string[];

/**
 * Answer every request that reaches the network with an empty envelope, and
 * write down which ones did.
 */
const adapter: AxiosAdapter = async (config: InternalAxiosRequestConfig) => {
  sent.push(config.url ?? '');
  return { data: { data: { ok: true } }, status: 200, statusText: 'OK', headers: {}, config };
};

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

beforeEach(() => {
  sent = [];
  _resetAccountSwitchForTests();
  request.defaults.adapter = adapter;
});

afterEach(() => {
  request.defaults.adapter = originalAdapter;
  _resetAccountSwitchForTests();
});

describe('while the page runs as its own account', () => {
  it('sends requests as before', async () => {
    await expect(apiGet('/projects')).resolves.toEqual({ ok: true });
    expect(sent).toEqual(['/projects']);
  });
});

describe('while a recheck is out', () => {
  it('holds a request until the answer is in, then sends it', async () => {
    const answer = deferred<{ id: string; email: string }>();
    const done = recheckAccount({ userId: 'u-a', sessionEnded: () => false, ask: () => answer.promise });
    const pending = apiGet('/projects');
    await flush();
    expect(sent).toEqual([]);

    answer.resolve({ id: 'u-a', email: 'a@example.test' });
    await done;
    await expect(pending).resolves.toEqual({ ok: true });
    expect(sent).toEqual(['/projects']);
  });

  it('refuses a held request locally when the answer is another account', async () => {
    const answer = deferred<{ id: string; email: string }>();
    const done = recheckAccount({ userId: 'u-a', sessionEnded: () => false, ask: () => answer.promise });
    const pending = apiGet('/projects');

    answer.resolve({ id: 'u-b', email: 'b@example.test' });
    await done;
    const error = await pending.catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiException);
    expect((error as ApiException).reason).toBe(ACCOUNT_SWITCHED_REASON);
    expect(sent).toEqual([]);
  });

  it('sends the recheck itself without waiting on it', async () => {
    const answer = deferred<{ id: string; email: string }>();
    void recheckAccount({ userId: 'u-a', sessionEnded: () => false, ask: () => answer.promise });
    await expect(apiGet('/auth/me', accountCheckRequest())).resolves.toEqual({ ok: true });
    expect(sent).toEqual(['/auth/me']);
    answer.resolve({ id: 'u-a', email: 'a@example.test' });
  });
});

describe('once the page no longer runs as its own account', () => {
  it.each([
    ['switched', { kind: 'other-signed-in', email: 'b@example.test' }],
    ['signed in again', { kind: 'same-signed-in' }],
    ['signed out', { kind: 'signed-out' }],
  ] as const)('refuses every request locally after %s', async (_name, event) => {
    applyAccountEvent(event);
    const error = await apiGet('/projects').catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiException);
    expect((error as ApiException).reason).toBe(ACCOUNT_SWITCHED_REASON);
    expect((error as ApiException).fromServer).toBe(false);
    expect(sent).toEqual([]);
  });

  it('still sends the recheck', async () => {
    applyAccountEvent({ kind: 'signed-out' });
    await expect(apiGet('/auth/me', accountCheckRequest())).resolves.toEqual({ ok: true });
    expect(sent).toEqual(['/auth/me']);
  });
});
