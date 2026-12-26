// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The Agents an annotation's entry offers (inner#2413 design 1.4): the rail's list in the rail's order, each with its
 * name and role; a spinner until the list is read, the reason when it could not be, and the next page once the end of
 * a long list is reached.
 */
import * as React from 'react';
import { act, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { Button } from '@web/components/ui/button';
import { AnnotationAssignProvider } from '@web/features/annotation-assign/assign-host';
import { AssignToAgentMenu } from '@web/features/annotation-assign/AssignToAgentMenu';
import { conversationRuntime, useConversationRuntime } from '@web/stores/conversation-runtime';
import { renderWithTooltips } from '@web/test-utils/render-with-tooltips';

const PROJECT = 'p1';

/** One Agent as the list carries it. */
function agent(id: string, title: string | null, template = 'general'): never {
  return { id, title, avatar: { kind: 'default' }, avatarColor: 'blue', uploadingAvatar: false, role: { template, prompt: '' } } as never;
}

/** What the store says of the Project's list. */
function list(rows: never[] | undefined, more = false, status: 'ready' | 'loading' | 'failed' = 'ready'): void {
  useConversationRuntime.setState((s) => ({
    listByProject: rows === undefined ? {} : { ...s.listByProject, [PROJECT]: rows },
    listHasMore: { [PROJECT]: more },
    listMoreFailed: {},
    openStatus: { [PROJECT]: status },
  }));
}

/** The watchers the list's end is watched with. */
let watching: Array<(entries: Array<{ isIntersecting: boolean }>) => void>;

beforeEach(() => {
  watching = [];
  vi.stubGlobal('IntersectionObserver', class {
    constructor(cb: (entries: Array<{ isIntersecting: boolean }>) => void) { watching.push(cb); }
    observe(): void { /* told by the case */ }
    disconnect(): void { /* nothing held */ }
  });
  vi.spyOn(conversationRuntime, 'ensureLoaded').mockResolvedValue(undefined);
  vi.spyOn(conversationRuntime, 'loadMoreConversations').mockResolvedValue(undefined);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  list(undefined);
});

/**
 * Open the menu.
 * @returns What a pick was handed.
 */
async function open(): Promise<ReturnType<typeof vi.fn>> {
  const onPick = vi.fn();
  renderWithTooltips(
    <AnnotationAssignProvider host={{ projectId: PROJECT, readSpaces: async () => null }}>
      <AssignToAgentMenu onPick={onPick}><Button>Assign</Button></AssignToAgentMenu>
    </AnnotationAssignProvider>,
  );
  await userEvent.click(screen.getByRole('button', { name: 'Assign' }));
  return onPick;
}

describe('AssignToAgentMenu', () => {
  it('lists the Agents in the rail\'s order with name and role, and hands over the picked one', async () => {
    list([agent('c1', 'Scout', 'director'), agent('c2', null)]);
    const onPick = await open();
    const rows = screen.getAllByTestId('annotation-assign-agent');
    expect(rows.map((r) => r.textContent)).toEqual([expect.stringMatching(/Scout.*Director/), expect.stringMatching(/Untitled Agent.*General/)]);
    await userEvent.click(rows[1]!);
    expect(onPick).toHaveBeenCalledExactlyOnceWith('c2');
  });

  // The box that cuts a name takes the name's direction, so in Arabic a Latin one is cut at its end, not its beginning.
  it('cuts each Agent\'s name in its own direction (inner#2466)', async () => {
    list([agent('c1', 'Scout')]);
    await open();
    expect(screen.getByText('Scout').closest('.truncate')).toHaveAttribute('dir', 'auto');
  });

  it('asks for the list and says it is loading until it is read', async () => {
    list(undefined, false, 'loading');
    await open();
    expect(conversationRuntime.ensureLoaded).toHaveBeenCalledWith(PROJECT);
    expect(screen.getByText('Loading your Agents…')).toBeInTheDocument();
  });

  it('says the list could not be read in place of a wait that never ends', async () => {
    list(undefined, false, 'failed');
    await open();
    expect(screen.queryByText('Loading your Agents…')).toBeNull();
    expect(screen.getByTestId('annotation-assign-failed')).toBeInTheDocument();
  });

  it('reads the next page once the end of the list is reached, and only while there is one', async () => {
    list([agent('c1', 'Scout')], true);
    await open();
    expect(conversationRuntime.loadMoreConversations).not.toHaveBeenCalled();
    act(() => watching.at(-1)?.([{ isIntersecting: true }]));
    expect(conversationRuntime.loadMoreConversations).toHaveBeenCalledWith(PROJECT);
    const before = watching.length;
    act(() => list([agent('c1', 'Scout'), agent('c2', 'Second')], false));
    expect(watching).toHaveLength(before);
  });

  it('shows no tooltip on the icon once an Agent is picked and focus comes back to it', async () => {
    list([agent('c1', 'Scout')]);
    renderWithTooltips(
      <AnnotationAssignProvider host={{ projectId: PROJECT, readSpaces: async () => null }}>
        <AssignToAgentMenu onPick={vi.fn()} tooltip><Button aria-label='Assign'>A</Button></AssignToAgentMenu>
      </AnnotationAssignProvider>,
    );
    await userEvent.click(screen.getByRole('button', { name: 'Assign' }));
    await userEvent.click(screen.getByTestId('annotation-assign-agent'));
    await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
    expect(screen.getByRole('button', { name: 'Assign' })).toHaveFocus();
    expect(screen.queryByRole('tooltip')).toBeNull();
  });
});

