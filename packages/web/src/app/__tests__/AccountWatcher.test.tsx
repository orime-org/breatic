// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * What makes a signed-in page check which account it still runs as
 * (inner#2399 design §5.1, §6.3).
 *
 * The pins:
 *
 *   1. A message from another page of the site is turned into E1, E2 or E3 by
 *      comparing its account with this page's.
 *   2. Becoming visible, getting focus, coming back from the page cache and
 *      collab ending the session each recheck `/auth/me` for this page's
 *      account; hiding does not.
 *   3. A page with nobody signed in listens to nothing, and unmounting stops
 *      every listener.
 */

import { act, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { AccountMessage } from '@web/data/session/account-channel';

const channel = vi.hoisted(() => ({
  listeners: new Set<(m: AccountMessage) => void>(),
}));
vi.mock('@web/data/session/account-channel', () => ({
  onAccountMessage: (listener: (m: AccountMessage) => void) => {
    channel.listeners.add(listener);
    return () => channel.listeners.delete(listener);
  },
}));

const switcher = vi.hoisted(() => ({ applyAccountEvent: vi.fn(), recheckAccount: vi.fn(async () => undefined) }));
vi.mock('@web/data/session/account-switch', () => switcher);

const collab = vi.hoisted(() => ({
  ended: new Set<() => void>(),
  readSessionEnded: vi.fn(() => false),
}));
vi.mock('@web/data/session/session-ended', () => ({
  readSessionEnded: collab.readSessionEnded,
  onSessionEnded: (listener: () => void) => {
    collab.ended.add(listener);
    return () => collab.ended.delete(listener);
  },
}));

const me = vi.hoisted(() => vi.fn(async () => ({ id: 'u-a', email: 'a@example.test' })));
vi.mock('@web/data/api/auth', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@web/data/api/auth')>();
  return { ...actual, authApi: { ...actual.authApi, me } };
});

import { AccountWatcher } from '@web/app/AccountWatcher';
import { useCurrentUserStore } from '@web/stores/current-user';

/**
 * Deliver a message as if another page of the site sent it.
 * @param message - The message.
 */
function fromOtherPage(message: AccountMessage): void {
  act(() => {
    for (const listener of channel.listeners) listener(message);
  });
}

/**
 * Set what `document.visibilityState` reports.
 * @param state - The state.
 */
function setVisibility(state: DocumentVisibilityState): void {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state });
}

beforeEach(() => {
  channel.listeners.clear();
  collab.ended.clear();
  switcher.applyAccountEvent.mockReset();
  switcher.recheckAccount.mockReset().mockResolvedValue(undefined);
  me.mockClear();
  setVisibility('visible');
  useCurrentUserStore.getState().setUser({
    id: 'u-a',
    name: 'Ana',
    email: 'a@example.test',
    personalStudio: { name: 'Ana', slug: 'ana', avatarUrl: null },
    membershipTier: 'base',
  });
});

afterEach(() => {
  useCurrentUserStore.getState().clear();
});

describe('a message from another page of the site', () => {
  it('another account signing in is E1, with its email', () => {
    render(<AccountWatcher />);
    fromOtherPage({ type: 'signed-in', userId: 'u-b', email: 'b@example.test' });
    expect(switcher.applyAccountEvent).toHaveBeenCalledExactlyOnceWith({ kind: 'other-signed-in', email: 'b@example.test' });
  });

  it('this page\'s account signing in again is E2', () => {
    render(<AccountWatcher />);
    fromOtherPage({ type: 'signed-in', userId: 'u-a', email: 'a@example.test' });
    expect(switcher.applyAccountEvent).toHaveBeenCalledExactlyOnceWith({ kind: 'same-signed-in' });
  });

  it('signing out is E3', () => {
    render(<AccountWatcher />);
    fromOtherPage({ type: 'signed-out' });
    expect(switcher.applyAccountEvent).toHaveBeenCalledExactlyOnceWith({ kind: 'signed-out' });
  });
});

describe('what rechecks the account', () => {
  /**
   * The page account the last recheck was for, after asking it once.
   * @returns The recheck's arguments.
   */
  async function lastRecheck(): Promise<{ userId: string; sessionEnded: () => boolean; ask: () => Promise<unknown> }> {
    const call = switcher.recheckAccount.mock.calls.at(-1) as unknown as [{ userId: string; sessionEnded: () => boolean; ask: () => Promise<unknown> }];
    return call[0];
  }

  it.each([
    ['becoming visible', () => document.dispatchEvent(new Event('visibilitychange'))],
    ['getting focus', () => window.dispatchEvent(new Event('focus'))],
    ['coming back from the page cache', () => window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }))],
    ['collab ending the session', () => { for (const listener of collab.ended) listener(); }],
  ])('%s rechecks for this page\'s account', async (_name, trigger) => {
    render(<AccountWatcher />);
    act(() => trigger());
    expect(switcher.recheckAccount).toHaveBeenCalledOnce();
    const args = await lastRecheck();
    expect(args.userId).toBe('u-a');
    expect(args.sessionEnded).toBe(collab.readSessionEnded);
    await args.ask();
    expect(me).toHaveBeenCalledOnce();
  });

  it('an ordinary page load does not', () => {
    render(<AccountWatcher />);
    act(() => {
      window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: false }));
    });
    expect(switcher.recheckAccount).not.toHaveBeenCalled();
  });

  it('becoming hidden does not', () => {
    render(<AccountWatcher />);
    setVisibility('hidden');
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    expect(switcher.recheckAccount).not.toHaveBeenCalled();
  });
});

describe('when it listens', () => {
  it('listens to nothing while nobody is signed in', () => {
    useCurrentUserStore.getState().clear();
    render(<AccountWatcher />);
    fromOtherPage({ type: 'signed-out' });
    act(() => {
      window.dispatchEvent(new Event('focus'));
    });
    expect(switcher.applyAccountEvent).not.toHaveBeenCalled();
    expect(switcher.recheckAccount).not.toHaveBeenCalled();
  });

  it('stops every listener when unmounted', () => {
    const view = render(<AccountWatcher />);
    view.unmount();
    expect(channel.listeners.size).toBe(0);
    expect(collab.ended.size).toBe(0);
    act(() => {
      window.dispatchEvent(new Event('focus'));
      window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
      document.dispatchEvent(new Event('visibilitychange'));
    });
    expect(switcher.recheckAccount).not.toHaveBeenCalled();
  });
});

describe('what the desktop client is told (inner#2487)', () => {
  const signedIn = vi.fn();
  beforeEach(() => {
    signedIn.mockClear();
    (window as { breaticDesktop?: unknown }).breaticDesktop = { localAgents: { signedIn } };
  });
  afterEach(() => {
    delete (window as { breaticDesktop?: unknown }).breaticDesktop;
  });

  it('who is signed in, and that they left', () => {
    act(() => useCurrentUserStore.getState().setBootstrapped(true));
    render(<AccountWatcher />);
    expect(signedIn.mock.calls).toEqual([['u-a']]);
    act(() => useCurrentUserStore.getState().clear());
    expect(signedIn.mock.lastCall).toEqual([null]);
  });

  it('nothing while nobody knows whether anyone is signed in', () => {
    act(() => {
      useCurrentUserStore.getState().clear();
      useCurrentUserStore.getState().setBootstrapped(false);
    });
    render(<AccountWatcher />);
    act(() => useCurrentUserStore.getState().failBoot());
    expect(signedIn).not.toHaveBeenCalled();
  });
});
