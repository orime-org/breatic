// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, render, waitFor } from '@testing-library/react';

import AuthBootstrap from '@web/app/AuthBootstrap';
import { authApi } from '@web/data/api/auth';
import { ApiException } from '@web/data/api/types';
import { useCurrentUserStore } from '@web/stores';
import { getLocale } from '@breatic/shared';
import { changeLocale } from '@web/i18n/locale-bootstrap';
import { STORAGE_KEYS } from '@web/lib/storage-keys';

// `vi.mock` replaces the WHOLE module — when AuthBootstrap also
// pulls `deriveDisplayName` from the same module, omitting it from
// the factory makes the import resolve to `undefined`, which then
// throws inside the `.then` and silently lands in the `.catch` —
// `setUser` never runs and tests see `user?.id === undefined`. Use
// `importActual` to keep `deriveDisplayName` real while still
// mocking the network-touching `authApi.me`.
vi.mock('@web/data/api/auth', async () => {
  const actual = await vi.importActual<typeof import('@web/data/api/auth')>(
    '@web/data/api/auth',
  );
  return {
    ...actual,
    authApi: { me: vi.fn() },
  };
});

describe('AuthBootstrap', () => {
  beforeEach(() => {
    useCurrentUserStore.setState({
      user: null,
      role: null,
      loading: false,
      bootstrapped: false,
      bootFailed: false,
    });
    vi.clearAllMocks();
  });

  it('200 OK populates user + personalStudio + flips bootstrapped=true', async () => {
    // Server `/auth/me` returns the user with `personalStudio: { name,
    // slug } | null`. AuthBootstrap projects the studio name into
    // `useCurrentUserStore.user.name` via `deriveDisplayName` (which
    // prefers the personal-studio name) and mirrors the raw
    // `personalStudio` so ProtectedRoute's onboarding gate can read it.
    vi.mocked(authApi.me).mockResolvedValueOnce({
      id: 'u1',
      email: 'a@b.com',
      personalStudio: {
        name: 'Alice',
        slug: 'alice',
        avatarUrl: 'https://cdn/alice.png',
      },
      membershipTier: 'base',
      locale: 'en',
    });
    render(
      <AuthBootstrap>
        <div data-testid='child' />
      </AuthBootstrap>,
    );
    await waitFor(() =>
      expect(useCurrentUserStore.getState().bootstrapped).toBe(true),
    );
    const s = useCurrentUserStore.getState();
    expect(s.user?.id).toBe('u1');
    expect(s.user?.name).toBe('Alice');
    expect(s.user?.email).toBe('a@b.com');
    expect(s.user?.personalStudio).toEqual({
      name: 'Alice',
      slug: 'alice',
      avatarUrl: 'https://cdn/alice.png',
    });
    // #1882: the avatar has to land on the store too, not just inside the
    // mirrored studio ref. StudioAccountMenu reads `user.avatarUrl`, and
    // before this the only writer was the studio-settings save handler — so
    // a reload dropped the avatar back to the initials fallback.
    expect(s.user?.avatarUrl).toBe('https://cdn/alice.png');
  });

  it('a studio with no avatar leaves the store avatar undefined, not an empty string', async () => {
    // The absent case has to stay absent: StudioAvatar decides between the
    // image and the initials fallback on this value, and '' would read as a
    // present-but-broken image source.
    vi.mocked(authApi.me).mockResolvedValueOnce({
      id: 'u3',
      email: 'c@d.com',
      personalStudio: { name: 'Chen', slug: 'chen', avatarUrl: null },
      membershipTier: 'base',
      locale: 'en',
    });
    render(
      <AuthBootstrap>
        <div />
      </AuthBootstrap>,
    );
    await waitFor(() =>
      expect(useCurrentUserStore.getState().bootstrapped).toBe(true),
    );
    expect(useCurrentUserStore.getState().user?.avatarUrl).toBeUndefined();
  });

  it('200 OK with null personalStudio falls back to email local-part and stays gated', async () => {
    // The half-finished registration case: the account exists but the
    // slug step hasn't run, so `personalStudio` is null. The display
    // name falls back to the email local-part, and the null studio is
    // mirrored so ProtectedRoute bounces the user to onboarding rather
    // than rendering the raw UUID as an actor.
    vi.mocked(authApi.me).mockResolvedValueOnce({
      id: 'u2',
      email: 'songxiuxing@gmail.com',
      personalStudio: null,
      membershipTier: 'base',
      locale: 'en',
    });
    render(
      <AuthBootstrap>
        <div />
      </AuthBootstrap>,
    );
    await waitFor(() =>
      expect(useCurrentUserStore.getState().bootstrapped).toBe(true),
    );
    const s = useCurrentUserStore.getState();
    expect(s.user?.name).toBe('songxiuxing');
    expect(s.user?.personalStudio).toBeNull();
  });

  it('401 keeps user=null + flips bootstrapped=true (ProtectedRoute handles bounce)', async () => {
    vi.mocked(authApi.me).mockRejectedValueOnce(
      new ApiException({ status: 401, message: 'Unauthorized', fromServer: true }),
    );
    render(
      <AuthBootstrap>
        <div />
      </AuthBootstrap>,
    );
    await waitFor(() =>
      expect(useCurrentUserStore.getState().bootstrapped).toBe(true),
    );
    expect(useCurrentUserStore.getState().user).toBeNull();
    expect(useCurrentUserStore.getState().bootFailed).toBe(false);
  });

  it.each([
    ['a server error', 500, true],
    ['a proxy with no server behind it', 502, false],
    ['a rate limit', 429, true],
    ['no answer at all', 0, false],
  ])('%s says nothing about the session: the boot failed and the browser still remembers it', async (_name, status, fromServer) => {
    localStorage.setItem(STORAGE_KEYS.sessionSeen, '1');
    vi.mocked(authApi.me).mockRejectedValueOnce(new ApiException({ status, message: 'x', fromServer }));
    render(<AuthBootstrap><div /></AuthBootstrap>);
    await waitFor(() => expect(useCurrentUserStore.getState().bootstrapped).toBe(true));
    expect(useCurrentUserStore.getState().bootFailed).toBe(true);
    expect(localStorage.getItem(STORAGE_KEYS.sessionSeen)).toBe('1');
  });

  it('asks again once per retry, and a retry that is answered signs the user in', async () => {
    vi.mocked(authApi.me)
      .mockRejectedValueOnce(new ApiException({ status: 500, message: 'x', fromServer: true }))
      .mockRejectedValueOnce(new ApiException({ status: 500, message: 'x', fromServer: true }))
      .mockResolvedValueOnce({
        id: 'u1',
        email: 'a@b.com',
        personalStudio: null,
        membershipTier: 'base',
        locale: 'en',
      });
    render(<AuthBootstrap><div /></AuthBootstrap>);
    await waitFor(() => expect(useCurrentUserStore.getState().bootFailed).toBe(true));
    act(() => useCurrentUserStore.getState().retryBoot());
    expect(useCurrentUserStore.getState().bootstrapped).toBe(false);
    await waitFor(() => expect(useCurrentUserStore.getState().bootFailed).toBe(true));
    expect(authApi.me).toHaveBeenCalledTimes(2);
    act(() => useCurrentUserStore.getState().retryBoot());
    await waitFor(() => expect(useCurrentUserStore.getState().user?.id).toBe('u1'));
    expect(useCurrentUserStore.getState().bootstrapped).toBe(true);
    expect(useCurrentUserStore.getState().bootFailed).toBe(false);
    expect(authApi.me).toHaveBeenCalledTimes(3);
  });

  it('a failure that lands after a sign-in does not count as a failed boot', async () => {
    let reject = (): void => {};
    vi.mocked(authApi.me).mockReturnValueOnce(new Promise((_resolve, rejectIt) => {
      reject = (): void => rejectIt(new ApiException({ status: 500, message: 'x', fromServer: true }));
    }));
    render(<AuthBootstrap><div /></AuthBootstrap>);
    useCurrentUserStore.getState().setUser({ id: 'u1', name: 'A', email: 'a@b.com', personalStudio: null, membershipTier: 'base' });
    reject();
    await waitFor(() => expect(useCurrentUserStore.getState().bootstrapped).toBe(true));
    expect(useCurrentUserStore.getState().bootFailed).toBe(false);
  });

  it('network error also flips bootstrapped=true so the app doesn\'t hang on the loading shell', async () => {
    vi.mocked(authApi.me).mockRejectedValueOnce(new Error('Network down'));
    render(
      <AuthBootstrap>
        <div />
      </AuthBootstrap>,
    );
    await waitFor(() =>
      expect(useCurrentUserStore.getState().bootstrapped).toBe(true),
    );
    expect(useCurrentUserStore.getState().user).toBeNull();
  });

  it('children render unconditionally (the loading shell is ProtectedRoute concern)', () => {
    // /auth/me hangs forever; AuthBootstrap still mounts children so route
    // tree (including unauthenticated pages like /login) can render.
    vi.mocked(authApi.me).mockImplementation(() => new Promise(() => {}));
    const { getByTestId } = render(
      <AuthBootstrap>
        <div data-testid='child' />
      </AuthBootstrap>,
    );
    expect(getByTestId('child')).toBeInTheDocument();
  });

  it('leaves a user who signed in while the ping was still out', async () => {
    // On a slow link the boot ping can answer after the user has signed in,
    // and that answer is about a session they no longer have. Clearing on it
    // bounces them straight back to /login.
    let reject = (): void => {};
    vi.mocked(authApi.me).mockReturnValueOnce(
      new Promise((_resolve, rejectIt) => {
        reject = (): void => {
          rejectIt(new Error('401'));
        };
      }),
    );

    render(
      <AuthBootstrap>
        <div />
      </AuthBootstrap>,
    );

    useCurrentUserStore.setState({
      user: {
        id: 'signed-in',
        name: 'A',
        email: 'a@example.com',
        personalStudio: null,
        membershipTier: 'base',
      },
    });
    reject();

    await waitFor(() => {
      expect(useCurrentUserStore.getState().bootstrapped).toBe(true);
    });
    expect(useCurrentUserStore.getState().user?.id).toBe('signed-in');
  });

  it('leaves a user who signed in while the ping was still out, when it answers', async () => {
    // The mirror image of the case above: the ping succeeds, but about the
    // session the user had before they signed in as someone else. Writing
    // that answer leaves the store naming one account while every request
    // carries another's cookie.
    let land = (): void => {};
    vi.mocked(authApi.me).mockReturnValueOnce(
      new Promise((resolve) => {
        land = (): void => {
          resolve({
            id: 'the-old-session',
            email: 'old@example.com',
            personalStudio: { name: 'Old', slug: 'old', avatarUrl: null },
            membershipTier: 'base',
          } as never);
        };
      }),
    );

    render(
      <AuthBootstrap>
        <div />
      </AuthBootstrap>,
    );

    useCurrentUserStore.setState({
      user: {
        id: 'signed-in',
        name: 'A',
        email: 'a@example.com',
        personalStudio: null,
        membershipTier: 'base',
      },
    });
    land();

    await waitFor(() => {
      expect(useCurrentUserStore.getState().bootstrapped).toBe(true);
    });
    expect(useCurrentUserStore.getState().user?.id).toBe('signed-in');
  });
  it('switches the interface to the account language', async () => {
    vi.mocked(authApi.me).mockResolvedValueOnce({
      id: 'u1',
      email: 'a@b.com',
      personalStudio: null,
      membershipTier: 'base',
      locale: 'ja',
    });
    try {
      render(
        <AuthBootstrap>
          <div />
        </AuthBootstrap>,
      );
      await waitFor(() => expect(getLocale()).toBe('ja'));
      expect(localStorage.getItem(STORAGE_KEYS.locale)).toBe('ja');
    } finally {
      changeLocale('en');
    }
  });
});
