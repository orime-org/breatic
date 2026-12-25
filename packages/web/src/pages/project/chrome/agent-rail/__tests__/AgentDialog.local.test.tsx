// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/** Choosing where a new Agent runs (inner#2487, design 5): online, or on this computer with the program chosen for it. */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

import type { ConversationOnTheWire } from '@web/data/api/chat';
import { AgentDialog } from '@web/pages/project/chrome/agent-rail/AgentDialog';
import { conversationRuntime } from '@web/stores/conversation-runtime';
import { installLocalAgents, THIS_COMPUTER, uninstallLocalAgents, type FakeLocalAgents } from '@web/test-utils/local-agents-bridge';

const startNew = vi.spyOn(conversationRuntime, 'startNew');
const onClose = vi.fn();

/**
 * Open the dialog.
 * @param editing - The Agent being edited, if any.
 */
function open(editing?: ConversationOnTheWire): void {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <AgentDialog projectId='p-1' color='violet' editing={editing} onClose={onClose} />
    </QueryClientProvider>,
  );
}

const create = (): HTMLElement => screen.getByTestId('dialog-submit');

beforeEach(() => {
  startNew.mockReset().mockResolvedValue(true);
  onClose.mockReset();
});
afterEach(uninstallLocalAgents);

describe('where a new Agent runs', () => {
  it('is online unless told otherwise', async () => {
    installLocalAgents();
    open();
    expect(within(screen.getByTestId('home-online')).getByText('Online')).toBeInTheDocument();
    await userEvent.click(create());
    await waitFor(() => expect(startNew).toHaveBeenCalled());
    expect(startNew.mock.calls[0]![1]).not.toHaveProperty('computer');
  });

  it('is this computer when local is picked, with the program it runs with named', async () => {
    installLocalAgents().chosen = { id: 'claude', name: 'Claude Code' };
    open();
    await userEvent.click(screen.getByTestId('home-local'));
    expect(await screen.findByText(/Runs with/)).toHaveTextContent('Runs with Claude Code');
    await userEvent.click(create());
    await waitFor(() => expect(startNew.mock.calls[0]?.[1]).toMatchObject({ computer: THIS_COMPUTER, role: { template: 'general' } }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
  });

  it('waits for a program to be chosen, in the settings opened from here', async () => {
    const client: FakeLocalAgents = installLocalAgents();
    open();
    await userEvent.click(screen.getByTestId('home-local'));
    expect(await screen.findByText('No program is chosen to run it')).toBeInTheDocument();
    expect(create()).toBeDisabled();
    await userEvent.click(screen.getByRole('button', { name: 'Choose' }));
    const settings = await screen.findByTestId('local-agents-dialog');
    await userEvent.click(await within(settings).findByRole('button', { name: 'Use' }));
    expect(client.bridge.choose).toHaveBeenCalledWith('claude');
    await waitFor(() => expect(create()).toBeEnabled());
  });

  it('offers the client in a browser, where a local one cannot be made', async () => {
    open();
    await userEvent.click(screen.getByTestId('home-local'));
    expect(screen.getByRole('link', { name: 'Get the desktop app' })).toBeInTheDocument();
    expect(create()).toBeDisabled();
    await userEvent.click(screen.getByTestId('home-online'));
    expect(create()).toBeEnabled();
  });

  it('is not asked again when the Agent is edited', () => {
    installLocalAgents();
    open({ id: 'c-1', title: 'Ann', avatar: { kind: 'default' }, avatarColor: 'violet', role: { template: 'general', prompt: '' }, runsOn: 'local' } as unknown as ConversationOnTheWire);
    expect(screen.queryByTestId('home-local')).toBeNull();
  });
});
