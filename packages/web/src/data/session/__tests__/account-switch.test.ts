// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Which account this page still runs as, after another window of the same
 * browser signed in or out (inner#2399 design §6).
 *
 * The pins:
 *
 *   1. Every cell of the transition table (§6.4).
 *   2. Once the page leaves `matching` it never returns before a reload, and
 *      the side effects of leaving run exactly once (§6.5), for any sequence.
 *   3. While a recheck is out, `waitForAccountCheck` holds; it settles after
 *      the answer was applied, and also when the recheck fails (§6.6).
 *   4. Rechecks are single-flight, and an answer sent before another event
 *      was applied is dropped (§6.5 arbitration).
 *   5. The answer is classified into E4–E8, reading whether collab said the
 *      session ended at the moment the answer arrives.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fc from 'fast-check';

const muteToasts = vi.hoisted(() => vi.fn());
vi.mock('@web/lib/toast', () => ({ muteToasts }));

import {
  _resetAccountSwitchForTests,
  accountGateOpen,
  applyAccountEvent,
  onAccountLeft,
  nextAccountState,
  readAccountState,
  recheckAccount,
  subscribeAccountState,
  waitForAccountCheck,
  type AccountEvent,
  type AccountState,
} from '@web/data/session/account-switch';
import { ApiException } from '@web/data/api/types';

const MATCHING: AccountState = { kind: 'matching' };
const SWITCHED: AccountState = { kind: 'switched', email: 'old@example.test' };
const RE_SIGNED_IN: AccountState = { kind: 'reSignedIn' };
const ENDED: AccountState = { kind: 'ended' };

const E1: AccountEvent = { kind: 'other-signed-in', email: 'b@example.test' };
const E2: AccountEvent = { kind: 'same-signed-in' };
const E3: AccountEvent = { kind: 'signed-out' };
const E4: AccountEvent = { kind: 'answered-other', email: 'c@example.test' };
const E5: AccountEvent = { kind: 'answered-same-after-session-ended' };
const E6: AccountEvent = { kind: 'answered-same' };
const E7: AccountEvent = { kind: 'answered-signed-out' };
const E8: AccountEvent = { kind: 'answer-failed' };

/**
 * A promise and the functions that settle it.
 * @returns The promise with its resolve and reject.
 */
function deferred<T>(): { promise: Promise<T>; resolve: (v: T) => void; reject: (e: unknown) => void } {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/**
 * Whether a promise has settled by the time pending microtasks have run.
 * @param p - The promise.
 * @returns True once it settled.
 */
async function settled(p: Promise<unknown>): Promise<boolean> {
  let done = false;
  void p.then(() => { done = true; }, () => { done = true; });
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
  return done;
}

beforeEach(() => {
  _resetAccountSwitchForTests();
  muteToasts.mockReset();
});

afterEach(() => {
  _resetAccountSwitchForTests();
});

describe('the transition table (design §6.4)', () => {
  const table: [string, AccountState, AccountEvent, AccountState][] = [
    ['matching', MATCHING, E1, { kind: 'switched', email: 'b@example.test' }],
    ['matching', MATCHING, E2, RE_SIGNED_IN],
    ['matching', MATCHING, E3, ENDED],
    ['matching', MATCHING, E4, { kind: 'switched', email: 'c@example.test' }],
    ['matching', MATCHING, E5, RE_SIGNED_IN],
    ['matching', MATCHING, E6, MATCHING],
    ['matching', MATCHING, E7, ENDED],
    ['matching', MATCHING, E8, MATCHING],
    ['switched', SWITCHED, E1, { kind: 'switched', email: 'b@example.test' }],
    ['switched', SWITCHED, E2, RE_SIGNED_IN],
    ['switched', SWITCHED, E3, ENDED],
    ['switched', SWITCHED, E4, { kind: 'switched', email: 'c@example.test' }],
    ['switched', SWITCHED, E5, RE_SIGNED_IN],
    ['switched', SWITCHED, E6, RE_SIGNED_IN],
    ['switched', SWITCHED, E7, ENDED],
    ['switched', SWITCHED, E8, SWITCHED],
    ['reSignedIn', RE_SIGNED_IN, E1, { kind: 'switched', email: 'b@example.test' }],
    ['reSignedIn', RE_SIGNED_IN, E2, RE_SIGNED_IN],
    ['reSignedIn', RE_SIGNED_IN, E3, ENDED],
    ['reSignedIn', RE_SIGNED_IN, E4, { kind: 'switched', email: 'c@example.test' }],
    ['reSignedIn', RE_SIGNED_IN, E5, RE_SIGNED_IN],
    ['reSignedIn', RE_SIGNED_IN, E6, RE_SIGNED_IN],
    ['reSignedIn', RE_SIGNED_IN, E7, ENDED],
    ['reSignedIn', RE_SIGNED_IN, E8, RE_SIGNED_IN],
    ['ended', ENDED, E1, { kind: 'switched', email: 'b@example.test' }],
    ['ended', ENDED, E2, RE_SIGNED_IN],
    ['ended', ENDED, E3, ENDED],
    ['ended', ENDED, E4, { kind: 'switched', email: 'c@example.test' }],
    ['ended', ENDED, E5, RE_SIGNED_IN],
    ['ended', ENDED, E6, RE_SIGNED_IN],
    ['ended', ENDED, E7, ENDED],
    ['ended', ENDED, E8, ENDED],
  ];

  it.each(table)('%s on %j goes to the expected state', (_name, from, event, to) => {
    expect(nextAccountState(from, event)).toEqual(to);
  });
});

const anyEvent: fc.Arbitrary<AccountEvent> = fc.oneof(
  fc.emailAddress().map((email): AccountEvent => ({ kind: 'other-signed-in', email })),
  fc.constant(E2),
  fc.constant(E3),
  fc.emailAddress().map((email): AccountEvent => ({ kind: 'answered-other', email })),
  fc.constant(E5),
  fc.constant(E6),
  fc.constant(E7),
  fc.constant(E8),
);

describe('invariants over any sequence of events (design §6.5)', () => {
  it('never returns to matching once it left', () => {
    fc.assert(
      fc.property(fc.array(anyEvent, { maxLength: 30 }), (events) => {
        let state: AccountState = MATCHING;
        let left = false;
        for (const event of events) {
          state = nextAccountState(state, event);
          if (state.kind !== 'matching') left = true;
          if (left) expect(state.kind).not.toBe('matching');
        }
      }),
    );
  });

  it('runs the side effects of leaving exactly once, and only if it left', () => {
    fc.assert(
      fc.property(fc.array(anyEvent, { maxLength: 30 }), (events) => {
        _resetAccountSwitchForTests();
        muteToasts.mockReset();
        const told: AccountState[] = [];
        const stop = subscribeAccountState(() => told.push(readAccountState()));
        let expected: AccountState = MATCHING;
        for (const event of events) {
          applyAccountEvent(event);
          expected = nextAccountState(expected, event);
        }
        stop();
        expect(readAccountState()).toEqual(expected);
        expect(muteToasts).toHaveBeenCalledTimes(expected.kind === 'matching' ? 0 : 1);
        if (expected.kind !== 'matching') expect(told.at(-1)).toEqual(expected);
        expect(told.every((s) => s.kind !== 'matching')).toBe(true);
      }),
    );
  });

  it('tells subscribers each time the state changes, and not when it stays', () => {
    const listener = vi.fn();
    subscribeAccountState(listener);
    applyAccountEvent(E6);
    applyAccountEvent(E8);
    expect(listener).not.toHaveBeenCalled();
    applyAccountEvent(E3);
    applyAccountEvent(E3);
    applyAccountEvent(E1);
    expect(listener).toHaveBeenCalledTimes(2);
  });
});

describe('a recheck in flight (design §6.6)', () => {
  it('lets requests through at once when nothing is being checked', async () => {
    expect(await settled(waitForAccountCheck())).toBe(true);
  });

  it('holds requests until the answer was applied', async () => {
    const answer = deferred<{ id: string; email: string }>();
    const done = recheckAccount({ userId: 'u-a', sessionEnded: () => false, ask: () => answer.promise });
    const wait = waitForAccountCheck();
    expect(await settled(wait)).toBe(false);

    answer.resolve({ id: 'u-b', email: 'b@example.test' });
    await done;
    expect(await settled(wait)).toBe(true);
    expect(readAccountState()).toEqual({ kind: 'switched', email: 'b@example.test' });
  });

  it('lets requests through when the recheck fails, without changing the state', async () => {
    const answer = deferred<{ id: string; email: string }>();
    const done = recheckAccount({ userId: 'u-a', sessionEnded: () => false, ask: () => answer.promise });
    const wait = waitForAccountCheck();

    answer.reject(new ApiException({ status: 0, message: 'Network Error', network: true }));
    await done;
    expect(await settled(wait)).toBe(true);
    expect(readAccountState()).toEqual(MATCHING);
  });

  it('asks only once while a recheck is out', async () => {
    const answer = deferred<{ id: string; email: string }>();
    const ask = vi.fn(() => answer.promise);
    const first = recheckAccount({ userId: 'u-a', sessionEnded: () => false, ask });
    const second = recheckAccount({ userId: 'u-a', sessionEnded: () => false, ask });
    answer.resolve({ id: 'u-a', email: 'a@example.test' });
    await Promise.all([first, second]);
    expect(ask).toHaveBeenCalledTimes(1);
  });

  it('asks again after the previous recheck settled, in any state', async () => {
    const ask = vi.fn(async () => ({ id: 'u-b', email: 'b@example.test' }));
    applyAccountEvent(E7);
    await recheckAccount({ userId: 'u-a', sessionEnded: () => false, ask });
    expect(readAccountState()).toEqual({ kind: 'switched', email: 'b@example.test' });
    await recheckAccount({ userId: 'u-a', sessionEnded: () => false, ask });
    expect(ask).toHaveBeenCalledTimes(2);
  });

  it('drops an answer sent before another event was applied', async () => {
    const answer = deferred<{ id: string; email: string }>();
    const done = recheckAccount({ userId: 'u-a', sessionEnded: () => false, ask: () => answer.promise });
    applyAccountEvent({ kind: 'other-signed-in', email: 'b@example.test' });

    answer.reject(new ApiException({ status: 401, message: 'Unauthorized', fromServer: true }));
    await done;
    expect(readAccountState()).toEqual({ kind: 'switched', email: 'b@example.test' });
  });
});

describe('what the answer means (design §6.3 E4–E8)', () => {
  /**
   * Recheck once with the given answer and report the state it left.
   * @param ask - The answer to `/auth/me`.
   * @param sessionEnded - Whether collab said this page's session ended.
   * @returns The state after the recheck.
   */
  async function after(ask: () => Promise<{ id: string; email: string }>, sessionEnded = false): Promise<AccountState> {
    await recheckAccount({ userId: 'u-a', sessionEnded: () => sessionEnded, ask });
    return readAccountState();
  }

  it('another account answering is a switch to its email', async () => {
    expect(await after(async () => ({ id: 'u-b', email: 'b@example.test' }))).toEqual({ kind: 'switched', email: 'b@example.test' });
  });

  it('the same account after collab said the session ended is a new sign-in', async () => {
    expect(await after(async () => ({ id: 'u-a', email: 'a@example.test' }), true)).toEqual(RE_SIGNED_IN);
  });

  it('the same account with the session still standing changes nothing', async () => {
    expect(await after(async () => ({ id: 'u-a', email: 'a@example.test' }))).toEqual(MATCHING);
  });

  it('a 401 is a sign-out', async () => {
    expect(await after(async () => {
      throw new ApiException({ status: 401, message: 'Unauthorized', fromServer: true });
    })).toEqual(ENDED);
  });

  it.each([
    ['a lost connection', new ApiException({ status: 0, message: 'Network Error', network: true })],
    ['a server error', new ApiException({ status: 503, message: 'Unavailable', fromServer: true })],
    ['anything else thrown', new Error('boom')],
  ])('%s changes nothing', async (_name, error) => {
    expect(await after(async () => {
      throw error;
    })).toEqual(MATCHING);
  });

  it('asks again when the session ended while the answer was out, and goes by the second answer', async () => {
    const first = deferred<{ id: string; email: string }>();
    let ended = false;
    const ask = vi.fn()
      .mockImplementationOnce(() => first.promise)
      .mockImplementationOnce(async () => {
        throw new ApiException({ status: 401, message: 'Unauthorized', fromServer: true });
      });
    const done = recheckAccount({ userId: 'u-a', sessionEnded: () => ended, ask });
    ended = true;
    first.resolve({ id: 'u-a', email: 'a@example.test' });
    await done;
    expect(ask).toHaveBeenCalledTimes(2);
    expect(readAccountState()).toEqual(ENDED);
  });

  it('holds requests through the second ask, and an event applied during it beats the second answer', async () => {
    const second = deferred<{ id: string; email: string }>();
    let ended = false;
    const ask = vi.fn()
      .mockImplementationOnce(async () => {
        ended = true;
        return { id: 'u-a', email: 'a@example.test' };
      })
      .mockImplementationOnce(() => second.promise);
    const done = recheckAccount({ userId: 'u-a', sessionEnded: () => ended, ask });
    await vi.waitFor(() => expect(ask).toHaveBeenCalledTimes(2));
    const wait = waitForAccountCheck();
    expect(await settled(wait)).toBe(false);
    applyAccountEvent({ kind: 'other-signed-in', email: 'b@example.test' });
    second.reject(new ApiException({ status: 401, message: 'Unauthorized', fromServer: true }));
    await done;
    expect(await settled(wait)).toBe(true);
    expect(readAccountState()).toEqual({ kind: 'switched', email: 'b@example.test' });
  });

  it('takes the same account as signed in again when the session had already ended before asking', async () => {
    const ask = vi.fn(async () => ({ id: 'u-a', email: 'a@example.test' }));
    await recheckAccount({ userId: 'u-a', sessionEnded: () => true, ask });
    expect(ask).toHaveBeenCalledOnce();
    expect(readAccountState()).toEqual(RE_SIGNED_IN);
  });
});

describe('the gate every channel shares', () => {
  it('opens at once while the page runs as its own account', async () => {
    expect(await accountGateOpen()).toBe(true);
  });

  it('waits for a recheck that is out, then answers by its result', async () => {
    const answer = deferred<{ id: string; email: string }>();
    void recheckAccount({ userId: 'u-a', sessionEnded: () => false, ask: () => answer.promise });
    const open = accountGateOpen();
    expect(await settled(open)).toBe(false);
    answer.resolve({ id: 'u-b', email: 'b@example.test' });
    expect(await open).toBe(false);
  });

  it('tells each listener every time the page is told something after leaving, and nothing before', () => {
    const left = vi.fn();
    const stop = onAccountLeft(left);
    applyAccountEvent(E6);
    expect(left).not.toHaveBeenCalled();
    applyAccountEvent(E3);
    applyAccountEvent(E1);
    expect(left).toHaveBeenCalledTimes(2);
    stop();
    applyAccountEvent(E2);
    expect(left).toHaveBeenCalledTimes(2);
  });
});
