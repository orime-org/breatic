// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { useSyncExternalStore } from 'react';

import { ApiException } from '@web/data/api/types';
import { muteToasts } from '@web/lib/toast';

/**
 * Which account this page still runs as (inner#2399 design §6.2).
 *
 * The session is a cookie every page of the browser shares, so a sign-in or
 * sign-out in another window changes the account this page's requests run as
 * while it still shows the one it opened with. `matching` is the page running
 * as its own account; the other three are why it no longer does.
 */
export type AccountState =
  | { kind: 'matching' }
  | { kind: 'switched'; email: string }
  | { kind: 'reSignedIn' }
  | { kind: 'ended' };

/** What can tell the page about its account (design §6.3, E1–E8). */
export type AccountEvent =
  /** E1: another page signed in as a different account. */
  | { kind: 'other-signed-in'; email: string }
  /** E2: another page signed in as this page's account. */
  | { kind: 'same-signed-in' }
  /** E3: another page signed out. */
  | { kind: 'signed-out' }
  /** E4: the recheck answered with a different account. */
  | { kind: 'answered-other'; email: string }
  /** E5: the recheck answered with this account after collab said its session ended. */
  | { kind: 'answered-same-after-session-ended' }
  /** E6: the recheck answered with this account, its session standing. */
  | { kind: 'answered-same' }
  /** E7: the recheck answered 401. */
  | { kind: 'answered-signed-out' }
  /** E8: the recheck got no answer. */
  | { kind: 'answer-failed' };

/** What a recheck needs from the page that asks. */
export interface AccountCheck {
  /** The account this page opened with. */
  userId: string;
  /** Whether collab said this page's session ended; read when asking and again when each answer arrives. */
  sessionEnded: () => boolean;
  /** Ask `/auth/me`, past the hold this recheck puts on other requests. */
  ask: () => Promise<{ id: string; email: string }>;
}

/**
 * The state an event moves the page to (design §6.4).
 *
 * A page that left `matching` never returns to it: its connections are gone
 * and only a reload brings back a page running as one account.
 * @param state - Where the page is.
 * @param event - What it was told.
 * @returns Where it goes.
 */
export function nextAccountState(state: AccountState, event: AccountEvent): AccountState {
  switch (event.kind) {
    case 'other-signed-in':
    case 'answered-other':
      return { kind: 'switched', email: event.email };
    case 'same-signed-in':
    case 'answered-same-after-session-ended':
      return { kind: 'reSignedIn' };
    case 'signed-out':
    case 'answered-signed-out':
      return { kind: 'ended' };
    case 'answered-same':
      return state.kind === 'matching' ? state : { kind: 'reSignedIn' };
    case 'answer-failed':
      return state;
  }
}

const MATCHING: AccountState = { kind: 'matching' };

let state: AccountState = MATCHING;
/** How many events were applied; an answer asked for before the latest one is dropped. */
let applied = 0;
let inFlight: Promise<void> | null = null;
const listeners = new Set<() => void>();

/**
 * Apply one event; the only writer of the page's account state (design §6.5).
 * Leaving `matching` silences toasts once: every refusal after it is a
 * consequence of the switch the dialog already says.
 * @param event - What the page was told.
 */
export function applyAccountEvent(event: AccountEvent): void {
  applied += 1;
  const next = nextAccountState(state, event);
  if (sameState(next, state)) return;
  if (state.kind === 'matching') muteToasts();
  state = next;
  for (const listener of listeners) listener();
}

/**
 * Whether two states say the same thing.
 * @param a - One state.
 * @param b - The other.
 * @returns True when they are equal.
 */
function sameState(a: AccountState, b: AccountState): boolean {
  return a.kind === b.kind && (a.kind !== 'switched' || b.kind !== 'switched' || a.email === b.email);
}

/**
 * Ask which account the cookie now names, holding this page's requests until
 * the answer is in (design §6.6). One at a time: a second ask while one is out
 * waits for that one.
 * @param check - This page's account and how to ask.
 * @returns Once the answer was applied, or dropped as stale.
 */
export function recheckAccount(check: AccountCheck): Promise<void> {
  inFlight ??= runCheck(check).finally(() => {
    inFlight = null;
  });
  return inFlight;
}

/**
 * Ask and apply what the answer means, unless another event was applied after
 * it was asked.
 *
 * An answer that names this page's account but was read before collab said the
 * session ended describes a session that no longer stands, so it is asked again
 * and the second answer decides.
 * @param check - This page's account and how to ask.
 * @returns Once done.
 */
async function runCheck(check: AccountCheck): Promise<void> {
  const askedAt = applied;
  const endedWhenAsked = check.sessionEnded();
  let event = await askOnce(check);
  if (event.kind === 'answered-same-after-session-ended' && !endedWhenAsked) event = await askOnce(check);
  if (applied !== askedAt) return;
  applyAccountEvent(event);
}

/**
 * Ask `/auth/me` once and say what the answer means (design §6.3, E4–E8).
 * @param check - This page's account and how to ask.
 * @returns The event the answer is.
 */
function askOnce(check: AccountCheck): Promise<AccountEvent> {
  return check.ask().then(
    (user): AccountEvent => {
      if (user.id !== check.userId) return { kind: 'answered-other', email: user.email };
      return check.sessionEnded() ? { kind: 'answered-same-after-session-ended' } : { kind: 'answered-same' };
    },
    (err: unknown): AccountEvent =>
      err instanceof ApiException && err.status === 401 ? { kind: 'answered-signed-out' } : { kind: 'answer-failed' },
  );
}

/**
 * Wait for a recheck that is out; resolves at once when none is.
 * @returns Once no recheck is out.
 */
export function waitForAccountCheck(): Promise<void> {
  return inFlight ?? Promise.resolve();
}

/**
 * The gate every channel that carries the session cookie passes: wait for a
 * recheck that is out, then say whether this page still runs as its own account.
 * @returns True when the channel may send.
 */
export async function accountGateOpen(): Promise<boolean> {
  await waitForAccountCheck();
  return state.kind === 'matching';
}

/**
 * Be told each time the page is told something once it left its own account,
 * so a channel can close itself; nothing before it leaves.
 * @param listener - Called on each change after leaving.
 * @returns The unsubscribe function.
 */
export function onAccountLeft(listener: () => void): () => void {
  return subscribeAccountState(() => {
    if (state.kind !== 'matching') listener();
  });
}

/**
 * The page's account state now.
 * @returns The state.
 */
export function readAccountState(): AccountState {
  return state;
}

/**
 * Be told each time the state changes.
 * @param listener - Called after each change.
 * @returns The unsubscribe function.
 */
export function subscribeAccountState(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * The page's account state, re-rendering on change.
 * @returns The state.
 */
export function useAccountState(): AccountState {
  return useSyncExternalStore(subscribeAccountState, readAccountState);
}

/**
 * Put the page back on its own account between tests; the module outlives a
 * single case. Subscriptions stay: other modules make theirs once, at load.
 */
export function _resetAccountSwitchForTests(): void {
  state = MATCHING;
  applied = 0;
  inFlight = null;
}
