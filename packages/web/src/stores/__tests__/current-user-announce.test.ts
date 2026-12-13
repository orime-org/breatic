// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Only this page's own sign-in and sign-out tell the other pages
 * (inner#2399 design §5.1, §6.5): reading the account at boot, refreshing it
 * or saving settings writes the same store and must stay silent.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const channel = vi.hoisted(() => ({ announceSignedIn: vi.fn(), announceSignedOut: vi.fn() }));
vi.mock('@web/data/session/account-channel', () => channel);

import { useCurrentUserStore, type CurrentUser } from '@web/stores/current-user';

const USER: CurrentUser = {
  id: 'u-b',
  name: 'Bea',
  email: 'b@example.test',
  personalStudio: { name: 'Bea', slug: 'bea', avatarUrl: null },
  membershipTier: 'base',
};

beforeEach(() => {
  useCurrentUserStore.getState().clear();
  channel.announceSignedIn.mockReset();
  channel.announceSignedOut.mockReset();
});

describe('signing in on this page', () => {
  it('puts the user in the store and tells the other pages who signed in', () => {
    useCurrentUserStore.getState().signIn(USER);
    expect(useCurrentUserStore.getState().user).toEqual(USER);
    expect(channel.announceSignedIn).toHaveBeenCalledExactlyOnceWith({ userId: 'u-b', email: 'b@example.test' });
    expect(channel.announceSignedOut).not.toHaveBeenCalled();
  });
});

describe('signing out on this page', () => {
  it('empties the store and tells the other pages', () => {
    useCurrentUserStore.getState().setUser(USER);
    useCurrentUserStore.getState().signOut();
    expect(useCurrentUserStore.getState().user).toBeNull();
    expect(channel.announceSignedOut).toHaveBeenCalledOnce();
    expect(channel.announceSignedIn).not.toHaveBeenCalled();
  });
});

describe('writes that are not a sign-in or sign-out', () => {
  it('setUser and clear tell nobody', () => {
    useCurrentUserStore.getState().setUser(USER);
    useCurrentUserStore.getState().setUser({ ...USER, name: 'Renamed' });
    useCurrentUserStore.getState().clear();
    expect(channel.announceSignedIn).not.toHaveBeenCalled();
    expect(channel.announceSignedOut).not.toHaveBeenCalled();
  });
});
