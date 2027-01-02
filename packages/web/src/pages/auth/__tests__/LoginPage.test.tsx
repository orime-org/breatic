// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Signing in has to put the user's REAL display name in the store.
 *
 * This is the client half of #1882's first root cause. The login response
 * never carried the personal studio at all, so the display name fell back to
 * the email prefix from the very first render — a name nobody chose, wrong
 * before anything could go stale. The server half is fixed and asserted at
 * all five auth exits; this is the half that decides whether the fix reaches
 * anything the user sees.
 *
 * The whole page had no test file, so the callsite could be reverted to the
 * email-prefix fallback and nothing would notice. The store assertions below
 * use a studio name that is NOT derivable from the email, so a regression to
 * any fallback fails rather than coincidentally matching.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';

import { authApi } from '@web/data/api/auth';
import { ApiException } from '@web/data/api/types';
import LoginPage from '@web/pages/auth/LoginPage';
import { useCurrentUserStore } from '@web/stores';
import { getLocale } from '@breatic/shared';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { changeLocale } from '@web/i18n/locale-bootstrap';

// Mock only the network call; the projection into the store stays real.
// inner#2399: the other pages of the site hear this page's own sign-in and sign-out.
const accountChannel = vi.hoisted(() => ({ announceSignedIn: vi.fn(), announceSignedOut: vi.fn() }));
vi.mock('@web/data/session/account-channel', () => accountChannel);
vi.mock('@web/data/api/auth', async () => {
  const actual = await vi.importActual<typeof import('@web/data/api/auth')>(
    '@web/data/api/auth',
  );
  return { ...actual, authApi: { login: vi.fn(), options: vi.fn(async () => ({ emailVerification: false, referralEnabled: false, desktopAppScheme: 'ai.breatic.desktop', desktopAppName: 'Breatic', desktopDownloadUrl: null })) } };
});

/** Render the login route with the destinations it can navigate to. */
function setup() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(['auth', 'options'], { emailVerification: false, referralEnabled: false, desktopAppScheme: 'ai.breatic.desktop', desktopAppName: 'Breatic', desktopDownloadUrl: null });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/login']}>
        <Routes>
          <Route path='/login' element={<LoginPage />} />
          <Route path='/studio' element={<div data-testid='studio-page' />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

/** Fill the form and submit it. */
async function signIn(): Promise<void> {
  const user = userEvent.setup();
  await user.type(screen.getByLabelText('Email'), 'ada@example.com');
  await user.type(screen.getByLabelText('Password'), 'correct-horse');
  await user.click(screen.getByRole('button', { name: 'Sign in' }));
}

describe('LoginPage', () => {
  it('shows the development build label on the login card', () => {
    setup();
    expect(screen.getByText('Dev')).toBeInTheDocument();
  });

  beforeEach(() => {
    vi.clearAllMocks();
    useCurrentUserStore.setState({
      user: null,
      role: null,
      loading: false,
      bootstrapped: true,
    });
  });

  it('stores the display name from the personal studio, not the email', async () => {
    vi.mocked(authApi.login).mockResolvedValue({
      user: {
        id: 'u-ada',
        email: 'ada@example.com',
        personalStudio: {
          name: 'Ada Lovelace',
          slug: 'ada-l',
          avatarUrl: 'https://cdn.example/ada.png',
        },
      },
    } as Awaited<ReturnType<typeof authApi.login>>);

    setup();
    await signIn();

    await waitFor(() =>
      expect(useCurrentUserStore.getState().user?.name).toBe('Ada Lovelace'),
    );
    const stored = useCurrentUserStore.getState().user;
    expect(stored?.avatarUrl).toBe('https://cdn.example/ada.png');
    expect(stored?.personalStudio?.slug).toBe('ada-l');
    expect(accountChannel.announceSignedIn).toHaveBeenCalledWith({ userId: 'u-ada', email: 'ada@example.com' });
  });

  it('falls back to the email prefix only when there is no studio yet', async () => {
    // A user who registered but has not picked a slug. There is genuinely no
    // display name to show, so the prefix is the honest answer — and the
    // onboarding gate reads the null to route them to slug setup.
    vi.mocked(authApi.login).mockResolvedValue({
      user: { id: 'u-new', email: 'newcomer@example.com', personalStudio: null },
    } as Awaited<ReturnType<typeof authApi.login>>);

    setup();
    await signIn();

    await waitFor(() =>
      expect(useCurrentUserStore.getState().user?.name).toBe('newcomer'),
    );
    expect(useCurrentUserStore.getState().user?.personalStudio).toBeNull();
  });

  it('leaves the avatar unset rather than blank when the studio has none', async () => {
    // The avatar component picks between the image and the initials fallback
    // on this value, and an empty string reads as a present-but-broken source.
    vi.mocked(authApi.login).mockResolvedValue({
      user: {
        id: 'u-ada',
        email: 'ada@example.com',
        personalStudio: { name: 'Ada', slug: 'ada', avatarUrl: null },
      },
    } as Awaited<ReturnType<typeof authApi.login>>);

    setup();
    await signIn();

    await waitFor(() =>
      expect(useCurrentUserStore.getState().user?.name).toBe('Ada'),
    );
    expect(useCurrentUserStore.getState().user?.avatarUrl).toBeUndefined();
  });
  it('switches the interface to the account language', async () => {
    vi.mocked(authApi.login).mockResolvedValue({
      user: {
        id: 'u-ada',
        email: 'ada@example.com',
        personalStudio: null,
        membershipTier: 'base',
        locale: 'ko',
      },
    });
    try {
      setup();
      await signIn();
      await waitFor(() => expect(getLocale()).toBe('ko'));
    } finally {
      changeLocale('en');
    }
  });

  it('marks the submit button busy while the server answers, then clears it after a success', async () => {
    let answer!: (value: Awaited<ReturnType<typeof authApi.login>>) => void;
    vi.mocked(authApi.login).mockReturnValue(new Promise((resolve) => { answer = resolve; }));

    setup();
    await signIn();

    const busy = screen.getByRole('button', { name: 'Signing in...' });
    expect(busy).toHaveAttribute('aria-busy', 'true');
    // Read-only keeps the focus Enter left in a field, so a refused submit is
    // corrected by typing straight away (inner#1652).
    const held = document.querySelectorAll('form input');
    expect(held.length).toBeGreaterThan(0);
    for (const field of held) {
      expect(field).toHaveAttribute('readonly');
      expect(field).not.toBeDisabled();
    }
    expect(busy).toHaveAttribute('aria-disabled', 'true');

    answer({
      user: { id: 'u-ada', email: 'ada@example.com', personalStudio: null },
    } as Awaited<ReturnType<typeof authApi.login>>);
    await screen.findByTestId('studio-page');
    expect(screen.queryByRole('button', { busy: true })).toBeNull();
  });

  it('clears the busy mark on the submit button after a failed sign-in', async () => {
    let fail!: (reason: unknown) => void;
    vi.mocked(authApi.login).mockReturnValue(new Promise((_, reject) => { fail = reject; }));

    setup();
    await signIn();
    expect(screen.getByRole('button', { name: 'Signing in...' })).toHaveAttribute('aria-busy', 'true');

    fail(new Error('network'));
    const idle = await screen.findByRole('button', { name: 'Sign in' });
    expect(idle).not.toHaveAttribute('aria-busy');
    expect(idle).not.toHaveAttribute('aria-disabled');
  });

  it('says sign-in failed in our own words when the request never reached us', async () => {
    vi.mocked(authApi.login).mockRejectedValueOnce(new ApiException({ status: 0, message: 'Network Error', fromServer: false, network: true }));

    setup();
    await signIn();

    expect(await screen.findByText('Sign-in failed. Please try again.')).toBeInTheDocument();
    expect(screen.queryByText('Network Error')).toBeNull();
  });

  // #302: the terms line sits at the foot of the card, after the cross-link.
  it('shows the terms line under the footer', () => {
    setup();
    const notice = screen.getByTestId('auth-terms-notice');
    expect(notice.previousElementSibling?.tagName).toBe('FOOTER');
    expect(notice.previousElementSibling).toHaveTextContent('Don\'t have an account?');
    expect(within(notice).getByRole('link', { name: 'Terms of Service' })).toBeInTheDocument();
  });
});
