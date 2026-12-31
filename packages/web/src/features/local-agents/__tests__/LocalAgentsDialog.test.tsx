// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The local Agents settings (inner#2487, design 5): the programs of this
 * computer, how each stands, and which one runs the local Agents here.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const toastMock = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() }));
vi.mock('@web/lib/toast', () => ({ toast: toastMock }));

import { authApi } from '@web/data/api/auth';
import { LocalAgentsDialog } from '@web/features/local-agents/LocalAgentsDialog';
import { installLocalAgents, uninstallLocalAgents, type FakeLocalAgents } from '@web/test-utils/local-agents-bridge';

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

/** Open the settings. */
function open(): void {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <LocalAgentsDialog open onOpenChange={() => undefined} />
    </QueryClientProvider>,
  );
}

/**
 * A program's row.
 * @param id - The program.
 * @returns The row.
 */
const row = (id: string): Promise<HTMLElement> => screen.findByTestId(`local-program-${id}`);

let client: FakeLocalAgents;
beforeEach(() => {
  client = installLocalAgents();
  offerDownload(null);
  toastMock.error.mockReset();
});
afterEach(uninstallLocalAgents);

describe('the programs on this computer', () => {
  it('are listed, saying once of the others that we have not tried them', async () => {
    open();
    await row('goose');
    expect(screen.getByText('We haven’t tried these yet')).toBeInTheDocument();
  });

  it('show their own mark, or a letter where it cannot be had', async () => {
    open();
    const claude = await row('claude');
    expect(await row('goose')).toHaveTextContent(/^ggoose/);
    const mark = claude.querySelector('img')!;
    expect(mark).toHaveAttribute('src', 'https://icons.test/claude.svg');
    fireEvent.error(mark);
    expect(claude.querySelector('img')).toBeNull();
    expect(claude).toHaveTextContent(/^CClaude Code/);
  });

  it('are found by name', async () => {
    open();
    await row('goose');
    await userEvent.type(screen.getByPlaceholderText('Search'), 'qwen');
    expect(screen.queryByTestId('local-program-goose')).toBeNull();
    expect(await row('qwen-code')).toBeInTheDocument();
    await userEvent.type(screen.getByPlaceholderText('Search'), 'zzz');
    expect(screen.getByText('Nothing found')).toBeInTheDocument();
  });

  it('are installed with one press, how far it is shown, and can be left', async () => {
    open();
    await userEvent.click(await within(await row('codex')).findByRole('button', { name: 'Install' }));
    expect(client.bridge.prepare).toHaveBeenCalledWith('codex', 'install', undefined);
    act(() => client.change('codex', { state: 'installing', percent: 40 }));
    await waitFor(async () => expect(await row('codex')).toHaveTextContent('Installing 40%'));
    expect((await row('codex')).querySelector('.animate-spin')).not.toBeNull();
    await userEvent.click(within(await row('codex')).getByRole('button', { name: 'Cancel' }));
    expect(client.bridge.cancelPreparing).toHaveBeenCalledWith('codex');
  });

  it('are asked again only when they themselves changed', async () => {
    open();
    await within(await row('claude')).findByRole('button', { name: 'Use' });
    client.bridge.programState.mockClear();
    act(() => client.change('codex', { state: 'installing', percent: 41 }));
    await waitFor(async () => expect(await row('codex')).toHaveTextContent('41%'));
    expect(client.bridge.programState.mock.calls.map(([id]) => id)).toEqual(['codex']);
  });

  it('are signed in to in the browser', async () => {
    client.states.set('codex', { state: 'signed_out', methods: [] });
    open();
    await userEvent.click(await within(await row('codex')).findByRole('button', { name: 'Sign in' }));
    expect(client.bridge.prepare).toHaveBeenCalledWith('codex', 'sign_in', undefined);
    act(() => client.change('codex', { state: 'signing_in' }));
    await waitFor(async () => expect(await row('codex')).toHaveTextContent('Finish signing in in your browser'));
  });

  it('are signed in to the way the user picks when there are several', async () => {
    client.states.set('opencode', { state: 'signed_out', methods: [{ id: 'a', name: 'With Google' }, { id: 'b', name: 'With a key' }] });
    open();
    await userEvent.click(await within(await row('opencode')).findByRole('button', { name: 'Sign in' }));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'With a key' }));
    expect(client.bridge.prepare).toHaveBeenCalledWith('opencode', 'sign_in', 'b');
  });

  it('say why they did not install and try that step again', async () => {
    client.states.set('codex', { state: 'failed', said: 'the download broke off', step: 'install' });
    open();
    const codex = await row('codex');
    await waitFor(() => expect(codex).toHaveTextContent('Not installed: the download broke off'));
    await userEvent.click(within(codex).getByRole('button', { name: 'Try again' }));
    expect(client.bridge.prepare).toHaveBeenCalledWith('codex', 'install', undefined);
  });

  it('try a sign-in that failed again the way the user picked', async () => {
    client.states.set('opencode', { state: 'failed', said: 'closed', step: 'sign_in', method: 'b' });
    open();
    await userEvent.click(await within(await row('opencode')).findByRole('button', { name: 'Try again' }));
    expect(client.bridge.prepare).toHaveBeenCalledWith('opencode', 'sign_in', 'b');
  });

  it('are brought up to date when they are too old', async () => {
    client.states.set('claude', { state: 'outdated' });
    open();
    await userEvent.click(await within(await row('claude')).findByRole('button', { name: 'Update' }));
    expect(client.bridge.prepare).toHaveBeenCalledWith('claude', 'install', undefined);
  });

  it('say the command that installs what they lack', async () => {
    client.states.set('claude', { state: 'needs_packages', command: 'sudo apt-get install -y bubblewrap socat' });
    open();
    await waitFor(async () => expect(await row('claude')).toHaveTextContent('sudo apt-get install -y bubblewrap socat'));
  });
});

describe('the program all local Agents here run with', () => {
  it('is chosen with one press and shown as in use', async () => {
    open();
    await userEvent.click(await within(await row('claude')).findByRole('button', { name: 'Use' }));
    expect(client.bridge.choose).toHaveBeenCalledWith('claude');
    await waitFor(async () => expect(await row('claude')).toHaveTextContent('In use'));
    expect(within(await row('claude')).queryByRole('button', { name: 'Use' })).toBeNull();
  });

  it('comes first when the settings open, wherever it stands in the list', async () => {
    client.chosen = { id: 'qwen-code', name: 'Qwen Code' };
    open();
    await row('qwen-code');
    const ids = screen.getAllByTestId(/^local-program-/).map((one) => one.dataset['testid']);
    expect(ids).toEqual(['qwen-code', 'claude', 'codex', 'opencode', 'goose'].map((id) => `local-program-${id}`));
  });

  it('stays where it was pressed until the settings are opened again', async () => {
    client.states.set('goose', { state: 'ready' });
    open();
    await userEvent.click(await within(await row('goose')).findByRole('button', { name: 'Use' }));
    await waitFor(async () => expect(await row('goose')).toHaveTextContent('In use'));
    expect(screen.getAllByTestId(/^local-program-/)[0]).toBe(await row('claude'));
  });

  it('still offers its sign-in when that has lapsed', async () => {
    client.chosen = { id: 'claude', name: 'Claude Code' };
    client.states.set('claude', { state: 'signed_out', methods: [] });
    open();
    expect(await within(await row('claude')).findByRole('button', { name: 'Sign in' })).toBeInTheDocument();
  });
});

describe('in a browser', () => {
  it('says the desktop app is coming while the deployment does not offer it', () => {
    uninstallLocalAgents();
    open();
    expect(screen.getByRole('button', { name: 'Desktop app coming soon' })).toBeDisabled();
    expect(screen.queryByRole('link')).toBeNull();
  });

  it('offers the client in place of the programs once the deployment does', async () => {
    offerDownload(DOWNLOAD_URL);
    uninstallLocalAgents();
    open();
    expect(await screen.findByRole('link', { name: 'Get the desktop app' })).toHaveAttribute('href', DOWNLOAD_URL);
    expect(screen.queryByText(/Pick a program installed/)).toBeNull();
    expect(screen.queryByPlaceholderText('Search')).toBeNull();
  });
});
