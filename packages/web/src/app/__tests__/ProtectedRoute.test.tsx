// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { describe, it, expect, beforeEach } from 'vitest';
import * as React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from 'react-router-dom';

import ProtectedRoute from '@web/app/ProtectedRoute';
import { LoadingScreenHost } from '@web/components/LoadingScreen';
import type { PersonalStudioRef } from '@breatic/shared';
// Loaded with this file, so its lazy load inside a test does not run into the time a test waits.
import '@web/features/membership/TierLimitHost';
import { useTierLimitPrompt } from '@web/data/tier-limit/tier-limit-prompt';
import { useMembershipPanel } from '@web/stores/membership-panel';
import { useCurrentUserStore } from '@web/stores';

// Use the declarative `<MemoryRouter>` + `<Routes>` form rather than
// `createMemoryRouter` — the data router triggers an internal fetcher
// that hits a jsdom/undici AbortSignal mismatch on `<Navigate>` (see
// `src/app/__tests__/routes.test.tsx` for the same workaround).
function renderAt(
  initialPath: string,
  protectedChildren: React.ReactNode,
  requirePersonalStudio = true,
) {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <LoadingScreenHost />
      <MemoryRouter initialEntries={[initialPath]}>
        <Routes>
          <Route
            path='/protected'
            element={
              <ProtectedRoute requirePersonalStudio={requirePersonalStudio}>
                {protectedChildren}
              </ProtectedRoute>
            }
          />
          <Route path='/login' element={<LoginProbe />} />
          <Route
            path='/choose-slug'
            element={<OnboardingProbe />}
          />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

/**
 * Stand-in login page that exposes the query string it was reached with, so
 * tests can assert the guard carried the intended destination along.
 * @returns The probe element.
 */
function LoginProbe(): React.ReactElement {
  const location = useLocation();
  return <div data-testid='login-page'>{location.search}</div>;
}

/** Exposes the onboarding query so the intended destination can be verified. */
function OnboardingProbe(): React.ReactElement {
  const location = useLocation();
  return <div data-testid='onboarding-page'>{location.search}</div>;
}

const studio: PersonalStudioRef = {
  name: 'Alice',
  slug: 'alice',
  avatarUrl: null,
};

describe('ProtectedRoute', () => {
  beforeEach(() => {
    useCurrentUserStore.setState({
      user: null,
      role: null,
      loading: false,
      bootstrapped: false,
      bootFailed: false,
    });
  });

  it('!bootstrapped renders the loading shell (no redirect during initial /auth/me)', () => {
    // Initial boot: bootstrapped=false, user=null. ProtectedRoute must
    // NOT redirect — that would flash /login before the boot ping
    // resolves. Show the loading shell instead.
    renderAt('/protected', <div data-testid='protected-content' />);
    expect(screen.getByTestId('loading-screen')).toBeInTheDocument();
    expect(screen.queryByTestId('login-page')).not.toBeInTheDocument();
    expect(screen.queryByTestId('protected-content')).not.toBeInTheDocument();
  });

  it('bootstrapped + user=null bounces to /login', () => {
    useCurrentUserStore.setState({
      user: null,
      role: null,
      loading: false,
      bootstrapped: true,
    });
    renderAt('/protected', <div data-testid='protected-content' />);
    expect(screen.getByTestId('login-page')).toBeInTheDocument();
    expect(screen.queryByTestId('protected-content')).not.toBeInTheDocument();
  });

  it('a failed boot stays on the address and offers a retry instead of the login page', () => {
    useCurrentUserStore.setState({ user: null, bootstrapped: true, bootFailed: true });
    renderAt('/protected', <div data-testid='protected-content' />);
    expect(screen.queryByTestId('login-page')).not.toBeInTheDocument();
    expect(screen.queryByTestId('protected-content')).not.toBeInTheDocument();
    // Centred on the window, where the loading screen it alternates with sits.
    expect(screen.getByRole('main')).toHaveClass('grid', 'min-h-screen');
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(useCurrentUserStore.getState()).toMatchObject({ bootstrapped: false, bootFailed: false });
    expect(screen.getByTestId('loading-screen')).toBeInTheDocument();
  });

  it.each(['clear', 'signOut'] as const)('goes to the login page on %s after signing in past a failed boot', (leave) => {
    useCurrentUserStore.setState({ user: null, bootstrapped: true, bootFailed: true });
    useCurrentUserStore.getState().signIn({ id: 'u1', name: 'Alice', email: 'a@b.com', personalStudio: studio, membershipTier: 'base' });
    useCurrentUserStore.getState()[leave]();
    renderAt('/protected', <div data-testid='protected-content' />);
    expect(screen.getByTestId('login-page')).toBeInTheDocument();
  });

  it('bootstrapped + user + personalStudio populated renders children', () => {
    useCurrentUserStore.setState({
      user: { id: 'u1', name: 'Alice', email: 'a@b.com', personalStudio: studio, membershipTier: 'base' },
      role: null,
      loading: false,
      bootstrapped: true,
    });
    renderAt('/protected', <div data-testid='protected-content' />);
    expect(screen.getByTestId('protected-content')).toBeInTheDocument();
    expect(screen.queryByTestId('login-page')).not.toBeInTheDocument();
    expect(screen.queryByTestId('onboarding-page')).not.toBeInTheDocument();
  });

  // INVARIANT (design §5.2 / §7 #4): an authenticated user whose
  // onboarding is incomplete (`personalStudio === null`) must be bounced
  // to the onboarding slug page — NOT rendered the protected page. This
  // is the gate that catches a half-finished email registration on any
  // protected URL.
  it('bootstrapped + user + personalStudio=null bounces to /choose-slug (not the protected page)', () => {
    useCurrentUserStore.setState({
      user: { id: 'u1', name: 'a', email: 'a@b.com', personalStudio: null, membershipTier: 'base' },
      role: null,
      loading: false,
      bootstrapped: true,
    });
    renderAt('/protected', <div data-testid='protected-content' />);
    expect(screen.getByTestId('onboarding-page')).toBeInTheDocument();
    expect(screen.queryByTestId('protected-content')).not.toBeInTheDocument();
    expect(screen.queryByTestId('login-page')).not.toBeInTheDocument();
  });

  // INVARIANT (design §5.2): the onboarding page itself opts out of the
  // personal-studio gate (`requirePersonalStudio={false}`). Without this
  // exemption it would redirect to itself forever — the user is there
  // precisely because they have no personal studio yet.
  it('requirePersonalStudio=false renders children even when personalStudio=null (onboarding exemption)', () => {
    useCurrentUserStore.setState({
      user: { id: 'u1', name: 'a', email: 'a@b.com', personalStudio: null, membershipTier: 'base' },
      role: null,
      loading: false,
      bootstrapped: true,
    });
    renderAt('/protected', <div data-testid='protected-content' />, false);
    expect(screen.getByTestId('protected-content')).toBeInTheDocument();
    expect(screen.queryByTestId('onboarding-page')).not.toBeInTheDocument();
  });

  // The gate still requires a session: an unauthenticated user on the
  // exempt route bounces to /login, not onboarding (no studio is only
  // checked after the user-exists check).
  it('requirePersonalStudio=false still bounces unauthenticated users to /login', () => {
    useCurrentUserStore.setState({
      user: null,
      role: null,
      loading: false,
      bootstrapped: true,
    });
    renderAt('/protected', <div data-testid='protected-content' />, false);
    expect(screen.getByTestId('login-page')).toBeInTheDocument();
    expect(screen.queryByTestId('protected-content')).not.toBeInTheDocument();
  });

  it('sends the intended destination along, search string included', () => {
    // The email decision links live behind this guard as /decision?token=...;
    // a guard that forgets the ?token= strands the recipient on /studio after
    // they sign in, with no way back to the thing they clicked.
    useCurrentUserStore.setState({ user: null, bootstrapped: true });
    renderAt('/protected?token=abc123', <div data-testid='protected-content' />);
    expect(screen.getByTestId('login-page').textContent).toBe(
      `?next=${encodeURIComponent('/protected?token=abc123')}`,
    );
  });

  it('carries the full decision destination through the personal Studio gate', () => {
    useCurrentUserStore.setState({
      user: { id: 'u1', name: 'Recipient', email: 'recipient@example.test', personalStudio: null, membershipTier: 'base' },
      bootstrapped: true,
    });
    renderAt('/protected?token=abc123', <div data-testid='protected-content' />);
    expect(screen.getByTestId('onboarding-page')).toHaveTextContent(
      `?next=${encodeURIComponent('/protected?token=abc123')}`,
    );
  });

  it('closes the plan prompt and the membership panel as the user is signed out', () => {
    useCurrentUserStore.setState({ user: { id: 'u1', name: 'Alice', email: 'a@b.com', personalStudio: studio, membershipTier: 'base' }, bootstrapped: true });
    renderAt('/protected', <div />);
    act(() => {
      useMembershipPanel.setState({ open: true });
      useTierLimitPrompt.setState({ prompt: { reached: { limit: 'projects', max: 3, remedy: 'upgrade' }, doing: 'upload', everyStudio: false } });
    });
    act(() => useCurrentUserStore.setState({ user: null }));
    expect(screen.getByTestId('login-page')).toBeInTheDocument();
    expect(useMembershipPanel.getState().open).toBe(false);
    expect(useTierLimitPrompt.getState().prompt).toBeNull();
  });

  // One guard serves every page, so it closes both when the address changes (inner#1040 L4).
  it.each([
    ['a project to a studio', '/studio/alice', '/project/p1'],
    ['one studio to another', '/studio/alice', '/studio/bob'],
    ['one tab of a studio to another', '/studio/alice', '/studio/alice/members'],
    ['one project to another', '/project/p1', '/project/p2'],
  ])('draws a reached plan ceiling and the membership over the page, and going back from %s leaves both behind', async (_what, before, here) => {
    useCurrentUserStore.setState({ user: { id: 'u1', name: 'Alice', email: 'a@b.com', personalStudio: studio, membershipTier: 'base' }, bootstrapped: true });
    let back!: () => void;
    /**
     * A page that can go back.
     * @returns Its name.
     */
    function Page(): React.ReactElement {
      const navigate = useNavigate();
      back = () => void navigate(-1);
      return <p>{useLocation().pathname}</p>;
    }
    const page = <ProtectedRoute><Page /></ProtectedRoute>;
    render(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter initialEntries={[before, here]} initialIndex={1}>
          <Routes><Route path='/studio/:slug/*' element={page} /><Route path='/project/:id' element={page} /></Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );
    act(() => useTierLimitPrompt.setState({ prompt: { reached: { limit: 'storage', max: null, remedy: 'ask_admin' }, doing: 'upload', everyStudio: false } }));
    expect(await screen.findByTestId('tier-limit-dialog')).toBeInTheDocument();
    act(() => useMembershipPanel.setState({ open: true }));
    act(back);
    expect(screen.getByText(before)).toBeInTheDocument();
    await waitFor(() => expect(useTierLimitPrompt.getState().prompt).toBeNull());
    expect(useMembershipPanel.getState().open).toBe(false);
    expect(screen.queryByTestId('tier-limit-dialog')).not.toBeInTheDocument();
  });
});
