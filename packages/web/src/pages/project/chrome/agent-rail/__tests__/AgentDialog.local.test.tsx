// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/** Choosing where a new Agent runs (inner#2487, design 5): online, or on this computer with the program chosen for it. */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

import { authApi } from '@web/data/api/auth';
import type { ConversationOnTheWire } from '@web/data/api/chat';
import { AgentDialog } from '@web/pages/project/chrome/agent-rail/AgentDialog';
import { conversationRuntime, useConversationRuntime } from '@web/stores/conversation-runtime';
import { installLocalAgents, THIS_COMPUTER, uninstallLocalAgents, type FakeLocalAgents } from '@web/test-utils/local-agents-bridge';

const options = vi.spyOn(authApi, 'options');

/** Where a deployment that offers the desktop app has it. */
const DOWNLOAD_URL = 'https://example.test/download/';

/**
 * Say where this deployment offers the desktop app.
 * @param desktopDownloadUrl - The address, or null while it offers none.
 */
function offerDownload(desktopDownloadUrl: string | null): void {
  options.mockResolvedValue({ emailVerification: false, referralEnabled: false, googleSignIn: false, desktopAppScheme: 'ai.breatic.desktop', desktopAppName: 'Breatic', desktopDownloadUrl });
}

const startNew = vi.spyOn(conversationRuntime, 'startNew');
const onClose = vi.fn();

/**
 * Open the dialog.
 * @param editing - The Agent being edited, if any.
 */
function open(editing?: ConversationOnTheWire): void {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <AgentDialog projectId='p-1' projectName='Film' color='violet' editing={editing} onClose={onClose} />
    </QueryClientProvider>,
  );
}

const create = (): HTMLElement => screen.getByTestId('dialog-submit');

beforeEach(() => {
  startNew.mockReset().mockResolvedValue(true);
  onClose.mockReset();
  offerDownload(null);
});
afterEach(() => {
  uninstallLocalAgents();
  useConversationRuntime.setState({ listByProject: {} });
});

describe('where a new Agent runs', () => {
  it('is online in the client too while no program is chosen', async () => {
    installLocalAgents();
    open();
    expect(within(screen.getByTestId('home-online')).getByText('Online')).toBeInTheDocument();
    await userEvent.click(create());
    await waitFor(() => expect(startNew).toHaveBeenCalled());
    expect(startNew.mock.calls[0]![1]).not.toHaveProperty('computer');
  });

  it('is this computer once a program is chosen, which is named', async () => {
    installLocalAgents().chosen = { id: 'claude', name: 'Claude Code' };
    open();
    expect(await screen.findByText(/Runs with/)).toHaveTextContent('Runs with Claude Code');
    await userEvent.click(create());
    await waitFor(() => expect(startNew.mock.calls[0]?.[1]).toMatchObject({ computer: THIS_COMPUTER, role: { template: 'general' } }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
  });

  it('is online when online is picked, whatever is chosen on this computer', async () => {
    installLocalAgents().chosen = { id: 'claude', name: 'Claude Code' };
    open();
    await screen.findByText(/Runs with/);
    await userEvent.click(screen.getByTestId('home-online'));
    await userEvent.click(create());
    await waitFor(() => expect(startNew).toHaveBeenCalled());
    expect(startNew.mock.calls[0]![1]).not.toHaveProperty('computer');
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

  it('is greyed out in a browser while the deployment does not offer the desktop app, and says so', async () => {
    open();
    expect(screen.getByTestId('home-local')).toHaveTextContent('Desktop app coming soon');
    expect(screen.getByTestId('home-local-radio')).toBeDisabled();
    await userEvent.click(screen.getByTestId('home-local'));
    expect(screen.queryByTestId('local-get-client')).toBeNull();
    expect(create()).toBeEnabled();
  });

  it('offers the client in a browser once the deployment does, where a local one cannot be made', async () => {
    offerDownload(DOWNLOAD_URL);
    open();
    await waitFor(() => expect(screen.getByTestId('home-local-radio')).toBeEnabled());
    await userEvent.click(screen.getByTestId('home-local'));
    expect(screen.getByRole('link', { name: 'Get the desktop app' })).toHaveAttribute('href', DOWNLOAD_URL);
    expect(create()).toBeDisabled();
    await userEvent.click(screen.getByTestId('home-online'));
    expect(create()).toBeEnabled();
  });

  it('is not asked again when the Agent is edited, which can be saved whatever became of the folder', async () => {
    const client = installLocalAgents();
    client.chosen = { id: 'claude', name: 'Claude Code' };
    client.folder = { ...client.folder, missing: true };
    open({ id: 'c-1', title: 'Ann', avatar: { kind: 'default' }, avatarColor: 'violet', role: { template: 'general', prompt: '' }, runsOn: 'local' } as unknown as ConversationOnTheWire);
    await waitFor(() => expect(client.bridge.folder).toHaveBeenCalled());
    await new Promise((done) => { setTimeout(done); });
    expect(screen.queryByTestId('home-local')).toBeNull();
    expect(create()).toBeEnabled();
  });
});

describe('the folder a new local Agent works in', () => {
  /**
   * Open the dialog on a local Agent.
   * @returns The client, and the row that names the folder.
   */
  async function openLocal(folder: Partial<FakeLocalAgents['folder']> = {}): Promise<{ client: FakeLocalAgents; row: HTMLElement }> {
    const client = installLocalAgents();
    client.chosen = { id: 'claude', name: 'Claude Code' };
    client.folder = { ...client.folder, ...folder };
    open();
    await userEvent.click(screen.getByTestId('home-local'));
    return { client, row: await screen.findByTestId('home-folder') };
  }

  it('is named before it exists, and made with the Agent', async () => {
    const { client, row } = await openLocal();
    expect(row).toHaveTextContent('~/Breatic/Film');
    expect(row).toHaveTextContent('is made with the Agent');
    expect(client.bridge.makeFolder).not.toHaveBeenCalled();
    await userEvent.click(create());
    await waitFor(() => expect(startNew).toHaveBeenCalled());
    expect(client.bridge.makeFolder).toHaveBeenCalledWith(expect.objectContaining({ projectId: 'p-1', name: 'Film' }));
    expect(client.bridge.makeFolder).toHaveBeenCalledBefore(startNew);
  });

  it('makes no Agent when the folder cannot be made', async () => {
    const { client } = await openLocal();
    client.bridge.makeFolder.mockRejectedValueOnce(new Error('EACCES'));
    await userEvent.click(create());
    await waitFor(() => expect(client.bridge.makeFolder).toHaveBeenCalled());
    await waitFor(() => expect(create()).toBeEnabled());
    expect(startNew).not.toHaveBeenCalled();
  });

  it('is not made for an online Agent', async () => {
    const { client } = await openLocal();
    await userEvent.click(screen.getByTestId('home-online'));
    await userEvent.click(create());
    await waitFor(() => expect(startNew).toHaveBeenCalled());
    expect(client.bridge.makeFolder).not.toHaveBeenCalled();
  });

  it('can be picked, and picked again until an Agent uses it', async () => {
    const { client, row } = await openLocal();
    client.bridge.chooseFolder.mockImplementation(async () => {
      client.folder = { path: '/Volumes/Films/Rain', shown: '/Volumes/Films/Rain', missing: false, made: true };
      client.change();
      return 'chosen';
    });
    await userEvent.click(within(row).getByRole('button', { name: 'Choose a folder' }));
    await waitFor(() => expect(row).toHaveTextContent('/Volumes/Films/Rain'));
    expect(within(row).getByRole('button', { name: 'Choose a folder' })).toBeInTheDocument();
  });

  it('is only named once other local Agents of the Project on this computer use it', async () => {
    useConversationRuntime.setState({ listByProject: { 'p-1': [{ id: 'c-1', runsOn: 'local', computerId: THIS_COMPUTER.id } as unknown as ConversationOnTheWire] } });
    const { row } = await openLocal({ made: true });
    await waitFor(() => expect(row).toHaveTextContent('All local Agents of this Project share it'));
    expect(within(row).queryByRole('button')).toBeNull();
    expect(create()).toBeEnabled();
  });

  it('has to be picked again when it is gone', async () => {
    const { row } = await openLocal({ made: true, missing: true });
    expect(row).toHaveTextContent('is not there');
    expect(create()).toBeDisabled();
    expect(within(row).getByRole('button', { name: 'Choose the folder' })).toBeInTheDocument();
  });
});
