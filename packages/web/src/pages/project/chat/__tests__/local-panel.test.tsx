// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/** What the chat panel shows and offers for a local Agent (inner#2487, design 5). */

import * as React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { localAgentApi } from '@web/data/api/local-agent';
import { getLocalAgents } from '@web/features/local-agents/local-agents-query';
import { LocalAskCard } from '@web/pages/project/chat/LocalAskCard';
import { LocalElsewhere, LocalHomeBar, LocalProgram } from '@web/pages/project/chat/LocalHomeBar';
import { LocalEnding, LocalStepLine } from '@web/pages/project/chat/LocalSteps';
import { LocalHomeContext, type LocalHome } from '@web/pages/project/chat/local-home';
import { ProposalSurroundingsContext } from '@web/pages/project/chat/proposal-surroundings';
import { runNamedIn } from '@web/stores/chat-sessions';
import { conversationRuntime } from '@web/stores/conversation-runtime';
import { useCanvasRevealStore } from '@web/stores/canvas-reveal';
import { useSpaceOpenRequestStore } from '@web/stores/space-open-request';
import { TooltipProvider } from '@web/components/ui/tooltip';
import { installLocalAgents, THIS_COMPUTER, uninstallLocalAgents } from '@web/test-utils/local-agents-bridge';

vi.mock('@web/stores/chat-sessions', async (original) => ({ ...(await original<typeof import('@web/stores/chat-sessions')>()), runNamedIn: vi.fn() }));

const HOME: LocalHome = {
  conversationId: 'c1',
  project: { userId: 'u1', projectId: 'p1', name: 'Film' },
  computerName: THIS_COMPUTER.name,
  online: true,
  here: true,
  elsewhereFrom: undefined,
  program: { id: 'claude', name: 'Claude Code' },
};

const SPACES = [{ id: 's1', name: 'Board', type: 'canvas' }, { id: 's2', name: 'Script', type: 'document' }, { id: 's3', name: 'Cafe', type: '3d' }] as React.ContextType<typeof ProposalSurroundingsContext>['spaces'];

/** Draw something of the panel's, for a home. */
function draw(what: React.JSX.Element, home: LocalHome | null = HOME): void {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <ProposalSurroundingsContext.Provider value={{ projectId: 'p1', spaces: SPACES, activeSpaceId: null }}>
        <LocalHomeContext.Provider value={home}><TooltipProvider>{what}</TooltipProvider></LocalHomeContext.Provider>
      </ProposalSurroundingsContext.Provider>
    </QueryClientProvider>,
  );
}

let agents: ReturnType<typeof installLocalAgents>;
beforeEach(() => {
  agents = installLocalAgents();
});
afterEach(() => {
  uninstallLocalAgents();
  vi.restoreAllMocks();
  useSpaceOpenRequestStore.getState().dispatch({ type: 'reset' });
});

describe('the line over the messages', () => {
  it('says it is this computer, with the whole address of the folder in its menu', async () => {
    draw(<LocalHomeBar home={HOME} />);
    expect(screen.getByTestId('local-home')).toHaveTextContent(/^This computer/);
    expect(screen.getByTestId('local-home')).not.toHaveTextContent('Claude Code');
    await waitFor(() => expect(screen.getByTestId('local-folder')).toHaveTextContent('Film'));
    await userEvent.click(screen.getByTestId('local-folder'));
    expect(await screen.findByText('~/Breatic/Film')).toBeInTheDocument();
  });

  it('names a folder not made yet after what the Project is called now', async () => {
    const client = new QueryClient();
    const folder = vi.spyOn(getLocalAgents()!, 'folder').mockImplementation(async ({ name }) => ({ path: `/h/${name}`, shown: `~/${name}`, missing: false, made: false }));
    const bar = (name: string): React.JSX.Element => (
      <QueryClientProvider client={client}>
        <LocalHomeBar home={{ ...HOME, project: { ...HOME.project, name } }} />
      </QueryClientProvider>
    );
    const { rerender } = render(bar('Film'));
    await waitFor(() => expect(screen.getByTestId('local-folder')).toHaveTextContent('Film'));
    rerender(bar('Night Train'));
    await waitFor(() => expect(screen.getByTestId('local-folder')).toHaveTextContent('Night Train'));
    expect(folder).toHaveBeenCalledTimes(2);
  });

  it('says the computer is offline and offers no folder elsewhere', () => {
    draw(<LocalHomeBar home={{ ...HOME, here: false, online: false, program: undefined }} />);
    expect(screen.getByTestId('local-home')).toHaveTextContent(`${THIS_COMPUTER.name}Offline`);
    expect(screen.queryByTestId('local-folder')).toBeNull();
  });
});

describe('the program by the send button', () => {
  it('opens the settings to change it, on its own computer', async () => {
    draw(<LocalProgram home={HOME} />);
    fireEvent.click(screen.getByRole('button', { name: 'Claude Code' }));
    expect(await screen.findByTestId('local-agents-dialog')).toBeInTheDocument();
  });

  it('leads to the settings when none is chosen there', () => {
    draw(<LocalProgram home={{ ...HOME, program: null }} />);
    expect(screen.getByRole('button')).toHaveTextContent('Choose a program');
  });

  it('is not there elsewhere', () => {
    draw(<LocalProgram home={{ ...HOME, here: false, program: undefined }} />);
    expect(screen.queryByTestId('local-program')).toBeNull();
  });
});

describe('moving it here', () => {
  it('is offered in a client on another computer only', async () => {
    const move = vi.spyOn(conversationRuntime, 'moveToComputer').mockResolvedValue(true);
    draw(<LocalElsewhere home={{ ...HOME, here: false, computerName: 'Studio Mac', elsewhereFrom: THIS_COMPUTER }} />);
    expect(screen.getByTestId('local-elsewhere')).toHaveTextContent('Studio Mac');
    fireEvent.click(screen.getByRole('button', { name: 'Move to this computer' }));
    await waitFor(() => expect(move).toHaveBeenCalledWith('p1', 'c1', THIS_COMPUTER));
  });

  it('is not offered on its own computer or in a browser', () => {
    draw(<LocalElsewhere home={HOME} />);
    expect(screen.queryByTestId('local-elsewhere')).toBeNull();
  });
});

describe('what its program asks', () => {
  const ask = { id: 'k1', title: '~/Desktop/a.png', options: ['once', 'deny'] as Array<'once' | 'deny'> };

  it('is answered for the run that asks, once', async () => {
    vi.mocked(runNamedIn).mockReturnValue('r1');
    const answer = vi.spyOn(localAgentApi, 'answer').mockResolvedValue({});
    draw(<LocalAskCard ask={ask} conversationId='c1' />);
    expect(screen.getByTestId('local-ask')).toHaveTextContent('Claude Code needs your OK to do this');
    expect(screen.getByTestId('local-ask')).toHaveTextContent('~/Desktop/a.png');
    expect(screen.queryByRole('button', { name: 'Always allow' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Allow once' }));
    await waitFor(() => expect(answer).toHaveBeenCalledWith('r1', 'k1', 'once'));
    expect(screen.getByRole('button', { name: 'Don’t allow' })).toBeDisabled();
  });

  it('is still asked where the program is not known', () => {
    draw(<LocalAskCard ask={ask} conversationId='c1' />, { ...HOME, here: false, program: undefined });
    expect(screen.getByTestId('local-ask')).toHaveTextContent('The program that runs it needs your OK to do this');
  });

  it('can be answered again when the answer did not get through', async () => {
    vi.mocked(runNamedIn).mockReturnValue('r1');
    vi.spyOn(localAgentApi, 'answer').mockRejectedValue(new Error('offline'));
    draw(<LocalAskCard ask={ask} conversationId='c1' />);
    fireEvent.click(screen.getByRole('button', { name: 'Allow once' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Don’t allow' })).toBeEnabled());
  });
});

describe('a step it took', () => {
  it('leads to the node it placed', () => {
    draw(<LocalStepLine step={{ mark: 'canvas', key: 'chat.local.step.placed', params: { count: 2, generating: 'yes' }, landed: { spaceId: 's1', nodeIds: ['n1', 'n2'] } }} />);
    expect(screen.getByTestId('local-step')).toHaveTextContent('Placed 2 nodes on “Board” and started generating');
    const reveal = vi.spyOn(useCanvasRevealStore.getState(), 'reveal');
    fireEvent.click(screen.getByRole('button', { name: 'Show' }));
    expect(useSpaceOpenRequestStore.getState().state).toMatchObject({ status: 'requesting', request: { type: 'canvas', spaceId: 's1' } });
    expect(reveal).toHaveBeenCalledWith('s1', 'n1');
  });

  it('shows what watching something cost', () => {
    draw(<LocalStepLine step={{ mark: 'read', key: 'chat.local.step.watched', credits: 1.5 }} />);
    expect(screen.getByTestId('local-step-cost')).toHaveTextContent('Used 1.5');
  });

  it.each([
    [['exact'], 'About 20 credits'],
    [['at_least'], 'At least 20 credits'],
    [['at_most'], 'Up to 20 credits'],
    [['at_most', undefined], 'About 20 credits, 1 run unpriced'],
  ])('says what started costs without the word for starting it: %j', (bounds, words) => {
    const generating = bounds.map((bound) => (bound === undefined ? {} : { estimate: { credits: 20, bound } })) as never;
    draw(<LocalStepLine step={{ mark: 'generate', key: 'chat.local.step.generatingModel', landed: { spaceId: 's3', generating } }} />);
    expect(screen.getByTestId('local-step-cost').textContent).toBe(words);
    expect(screen.getByTestId('local-step').querySelector('.lucide-sparkles')).not.toBeNull();
  });

  it('shows the whole sentence on hover only where the line is cut', async () => {
    draw(<LocalStepLine step={{ mark: 'edit', key: 'chat.local.step.imported', params: { detail: 'Lamp' }, landed: { spaceId: 's3' } }} />);
    const line = screen.getByText(/Imported/);
    await userEvent.hover(line);
    expect(screen.queryByRole('tooltip')).toBeNull();
    await userEvent.unhover(line);
    vi.spyOn(line, 'scrollHeight', 'get').mockReturnValue(64);
    vi.spyOn(line, 'clientHeight', 'get').mockReturnValue(48);
    await userEvent.hover(line);
    expect(await screen.findByRole('tooltip')).toHaveTextContent('Imported “Lamp” into “Cafe”');
  });

  it('leads to a document', () => {
    draw(<LocalStepLine step={{ mark: 'edit', key: 'chat.local.step.edited', params: { count: 0, generating: 'no' }, landed: { spaceId: 's2' } }} />);
    fireEvent.click(screen.getByRole('button', { name: 'Show' }));
    expect(useSpaceOpenRequestStore.getState().state).toMatchObject({ request: { type: 'document', spaceId: 's2' } });
  });

  it('leads to a 3D scene it changed, and nowhere for only looking at it (inner#2488)', () => {
    draw(<LocalStepLine step={{ mark: 'read', key: 'chat.local.step.viewed', landed: { spaceId: 's3' } }} />);
    expect(screen.getByTestId('local-step')).toHaveTextContent('Looked at “Cafe”');
    expect(screen.queryByRole('button')).toBeNull();
    cleanup();
    draw(<LocalStepLine step={{ mark: 'edit', key: 'chat.local.step.imported', params: { detail: 'Lamp' }, landed: { spaceId: 's3' } }} />);
    fireEvent.click(screen.getByRole('button', { name: 'Show' }));
    expect(useSpaceOpenRequestStore.getState().state).toMatchObject({ request: { type: '3d', spaceId: 's3' } });
  });

  it('tells what the user refused from what went wrong', () => {
    draw(<><LocalStepLine step={{ mark: 'refused', key: 'chat.local.answered.deny', params: { detail: 'a' } }} /><LocalStepLine step={{ mark: 'no', key: 'chat.local.step.failed', params: { detail: 'a' } }} /></>);
    const [refused, broke] = screen.getAllByTestId('local-step');
    expect(refused!.querySelector('.lucide-ban')).not.toBeNull();
    expect(broke!.querySelector('.lucide-circle-alert')).not.toBeNull();
  });

  it('leads nowhere once the Space is deleted', () => {
    draw(<LocalStepLine step={{ mark: 'edit', key: 'chat.local.step.edited', params: { generating: 'no' }, landed: { spaceId: 'gone' } }} />);
    expect(screen.getByTestId('local-step')).toHaveTextContent('Edited “a deleted Space”');
    expect(screen.queryByRole('button')).toBeNull();
  });
});

describe('why it stopped', () => {
  it('offers the way out on its own computer', async () => {
    draw(<LocalEnding ending={{ reason: 'local_folder_missing', said: '/Users/mei/Breatic/Film' }} />);
    expect(screen.getByTestId('local-ending')).toHaveTextContent('/Users/mei/Breatic/Film');
    fireEvent.click(screen.getByRole('button', { name: 'Choose the folder' }));
    await waitFor(() => expect(agents.bridge.chooseFolder).toHaveBeenCalledWith(HOME.project));
  });

  it('opens the settings to sign in or switch', async () => {
    draw(<LocalEnding ending={{ reason: 'local_signed_out', program: 'Codex' }} />);
    expect(screen.getByTestId('local-ending')).toHaveTextContent('Codex is not signed in');
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(await screen.findByTestId('local-agents-dialog')).toBeInTheDocument();
  });

  it('leads to choosing a program when this computer has none', async () => {
    draw(<LocalEnding ending={{ reason: 'local_no_program' }} />);
    expect(screen.getByTestId('local-ending')).toHaveTextContent('No program that can run it is chosen on this computer.');
    fireEvent.click(screen.getByRole('button', { name: 'Choose a program' }));
    expect(await screen.findByTestId('local-agents-dialog')).toBeInTheDocument();
  });

  it('only says so elsewhere', () => {
    draw(<LocalEnding ending={{ reason: 'local_quota', said: 'limit reached' }} />, { ...HOME, here: false, program: undefined });
    expect(screen.getByTestId('local-ending')).toHaveTextContent('limit reached');
    expect(screen.queryByRole('button')).toBeNull();
  });
});
