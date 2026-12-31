// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/** "Local Agents" in the account menu (inner#2487): which program runs them here, and the way to their settings. */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

import { StudioAccountMenu } from '@web/pages/studio/shell/StudioAccountMenu';
import { useCurrentUserStore } from '@web/stores/current-user';
import { installLocalAgents, uninstallLocalAgents } from '@web/test-utils/local-agents-bridge';

vi.mock('@web/data/api/request', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@web/data/api/request')>()),
  apiGet: vi.fn(() => new Promise(() => {})),
}));

/** Open the menu. */
async function openMenu(): Promise<void> {
  render(
    <MemoryRouter>
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <StudioAccountMenu />
      </QueryClientProvider>
    </MemoryRouter>,
  );
  await userEvent.click(screen.getByRole('button', { name: 'Account' }));
}

describe('StudioAccountMenu — local Agents (inner#2487)', () => {
  beforeEach(() => {
    useCurrentUserStore.getState().clear();
    useCurrentUserStore.getState().setUser({ id: 'u1', name: 'Alex', email: 'alex@x.example', personalStudio: { name: 'Alex', slug: 'alex', avatarUrl: null }, membershipTier: 'base' });
  });
  afterEach(uninstallLocalAgents);

  it('names the program that runs them on this computer', async () => {
    installLocalAgents().chosen = { id: 'claude', name: 'Claude Code' };
    await openMenu();
    expect(await screen.findByRole('menuitem', { name: /Local Agents\s*Claude Code/ })).toBeInTheDocument();
  });

  it('opens their settings, which in a browser offer the client', async () => {
    await openMenu();
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Local Agents' }));
    expect(await screen.findByRole('dialog', { name: 'Local Agents' })).toHaveTextContent('Local Agents work in the desktop app');
  });
});
