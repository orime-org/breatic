// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { ConnectionBanner } from '@web/pages/project/chrome/ConnectionBanner';

describe('ConnectionBanner', () => {
  // Banner is conditional-render (early return null) when status is
  // connected / connecting — no max-height transition. Layout-shift
  // concern that motivated always-mounted wrapper is gone now that
  // the banner is `fixed top-0 z-50` (outside document flow), so
  // mount/unmount no longer pushes TopBar. Per 2026-05-26 user spec,
  // banner + workspace-overlay must appear/disappear on the same frame
  // — both are now plain conditional renders, no entry animation.

  it('renders nothing when status is connected', () => {
    const { container } = render(<ConnectionBanner status='connected' />);
    expect(container.firstChild).toBeNull();
  });

  it('renders nothing when status is connecting (avoid flash on brief reconnects)', () => {
    const { container } = render(<ConnectionBanner status='connecting' />);
    expect(container.firstChild).toBeNull();
  });

  it('renders the authFailed banner with re-login action', async () => {
    const user = userEvent.setup();
    const onReLogin = vi.fn();
    render(<ConnectionBanner status='authFailed' onReLogin={onReLogin} />);
    const banner = screen.getByTestId('connection-banner');
    expect(banner).toHaveAttribute('data-status', 'authFailed');
    await user.click(screen.getByTestId('connection-banner-relogin'));
    expect(onReLogin).toHaveBeenCalledTimes(1);
  });

  it('renders the disconnected banner with reload action', async () => {
    const user = userEvent.setup();
    const onReload = vi.fn();
    render(<ConnectionBanner status='disconnected' onReload={onReload} />);
    const banner = screen.getByTestId('connection-banner');
    expect(banner).toHaveAttribute('data-status', 'disconnected');
    expect(banner).toHaveTextContent('Reconnecting automatically');
    // No re-login button in disconnected state
    expect(
      screen.queryByTestId('connection-banner-relogin'),
    ).not.toBeInTheDocument();
    await user.click(screen.getByTestId('connection-banner-reload'));
    expect(onReload).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['authFailed', 'error'],
    ['disconnected', 'warning'],
  ] as const)('renders %s copy with the normal foreground and its %s surface', (status, tone) => {
    render(<ConnectionBanner status={status} onReLogin={() => {}} onReload={() => {}} />);
    const surface = screen.getByTestId('connection-banner-surface');
    expect(surface).toHaveClass(
      `bg-status-${tone}-bg`,
      'text-foreground',
      `border-status-${tone}-border`,
    );
    expect(surface).not.toHaveClass(`text-status-${tone}-foreground`);
  });

  it.each([
    ['authFailed', 'error'],
    ['disconnected', 'warning'],
  ] as const)('retains %s action geometry and %s hover and focus styling', (status, tone) => {
    render(<ConnectionBanner status={status} onReLogin={() => {}} onReload={() => {}} />);
    const actions = screen.getAllByRole('button');
    expect(actions).toHaveLength(status === 'authFailed' ? 2 : 1);
    for (const action of actions) {
      expect(action).toHaveClass(
        'h-8', 'px-3', 'rounded-md', 'text-foreground',
        `border-status-${tone}-border`,
        `hover:bg-status-${tone}-bg`,
        `focus-visible:ring-status-${tone}`,
      );
      expect(action).not.toHaveClass(`text-status-${tone}-foreground`);
    }
  });

  it.each([
    ['authFailed', 'error'],
    ['disconnected', 'warning'],
  ] as const)('retains the %s status and reload icons in the %s foreground', (status, tone) => {
    render(<ConnectionBanner status={status} onReLogin={() => {}} onReload={() => {}} />);
    const surface = screen.getByTestId('connection-banner-surface');
    const statusIcon = surface.firstElementChild?.querySelector('svg');
    const reloadIcon = screen.getByTestId('connection-banner-reload').querySelector('svg');
    expect(statusIcon).toHaveClass(`text-status-${tone}-foreground`);
    expect(reloadIcon).toHaveClass(`text-status-${tone}-foreground`);
  });

  it('authFailed banner shows reload too if onReload is provided', () => {
    render(
      <ConnectionBanner
        status='authFailed'
        onReLogin={() => {}}
        onReload={() => {}}
      />,
    );
    expect(
      screen.getByTestId('connection-banner-relogin'),
    ).toBeInTheDocument();
    expect(screen.getByTestId('connection-banner-reload')).toBeInTheDocument();
  });
});
