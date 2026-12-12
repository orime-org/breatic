// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * inner#2291 design 7.2: on the Project page the region whose right to edit can be lost is the Space region, and it is
 * lost when the user's role goes below Editor or the Project is archived. The top bar is not in it.
 */

import type * as React from 'react';
import { beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { t, type ProjectRole } from '@breatic/shared';

import { TooltipProvider } from '@web/components/ui/tooltip';
import { toast } from '@web/lib/toast';
import { useCurrentUserStore, useUIStore } from '@web/stores';

const PID = '11111111-1111-4111-8111-111111111111';
const ARCHIVED = '2026-10-01T00:00:00.000Z';

vi.mock('@web/data/yjs/project-meta', async () => {
  const actual = await vi.importActual<typeof import('@web/data/yjs/project-meta')>('@web/data/yjs/project-meta');
  const meta = {
    spaces: [
      { id: 's1', name: 'Main', type: 'canvas' as const, createdAt: 2 },
      { id: 's2', name: 'Notes', type: 'document' as const, createdAt: 1 },
    ],
    users: new Map(),
    following: new Map(),
    synced: true,
    provider: null,
    status: 'connected' as const,
    authFailedReason: null,
  };
  return { ...actual, useProjectMeta: () => meta };
});
// A Space body dials its own document; the strip and the drawer above it are what these cases open.
vi.mock('@web/pages/project/OpenSpace', () => ({ OpenSpace: (): null => null }));
vi.mock('@web/pages/project/use-record-project-open', () => ({ useRecordProjectOpen: () => undefined }));
vi.mock('@web/pages/project/LeaveProjectGuard', () => ({ LeaveProjectGuard: () => null }));

const getMock = vi.hoisted(() => vi.fn());
vi.mock('@web/data/api', async () => {
  const actual = await vi.importActual<typeof import('@web/data/api')>('@web/data/api');
  return {
    ...actual,
    projectsApi: { ...actual.projectsApi, get: getMock },
    membersApi: { ...actual.membersApi, list: () => Promise.resolve({ members: [] }) },
  };
});

import ProjectPage from '@web/pages/project/ProjectPage';

/**
 * Make the server answer with the Project as it now stands.
 * @param myRole - The user's role.
 * @param archivedAt - When it was archived, or null for a live one.
 */
function serve(myRole: ProjectRole, archivedAt: string | null = null): void {
  getMock.mockResolvedValue({
    id: PID,
    name: 'Demo project',
    description: null,
    thumbnailUrl: null,
    createdAt: '',
    updatedAt: '',
    studioId: 's1',
    createdByUserId: 'u-owner',
    myRole,
    deletedAt: null,
    archivedAt,
    canRestore: false,
  });
}

/**
 * Open the page as an editor.
 * @returns Reads the Project again, as the page does once told it changed, as it now stands or with the right to
 *   edit back.
 */
async function openAsEditor(): Promise<{ readAgain: () => Promise<void>; readAgainAsEditor: () => Promise<void> }> {
  serve('editor');
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <TooltipProvider>
        <MemoryRouter initialEntries={[`/project/demo-${PID}`]}>
          <Routes><Route path='/project/:projectId' element={<ProjectPage />} /></Routes>
        </MemoryRouter>
      </TooltipProvider>
    </QueryClientProvider>,
  );
  // The canvas's left menu makes nodes for whoever may edit.
  await waitFor(() => expect(screen.getByTestId('tool-nodes')).toBeEnabled());
  return {
    readAgain: async () => {
      await act(async () => { await client.invalidateQueries({ queryKey: ['project', PID] }); });
      await waitFor(() => expect(screen.getByTestId('tool-nodes')).toBeDisabled());
    },
    readAgainAsEditor: async () => {
      serve('editor');
      await act(async () => { await client.invalidateQueries({ queryKey: ['project', PID] }); });
      await waitFor(() => expect(screen.getByTestId('tool-nodes')).toBeEnabled());
    },
  };
}

let warning: MockInstance<typeof toast.warning>;
beforeEach(() => {
  vi.restoreAllMocks();
  warning = vi.spyOn(toast, 'warning').mockReturnValue('t');
  useUIStore.setState({ chatPanelCollapsed: true, activeOverlayId: null });
  useCurrentUserStore.setState({
    user: { id: 'u-me', name: 'Me', email: 'me@e.com', personalStudio: { name: 'Me', slug: 'me', avatarUrl: null }, membershipTier: 'base' },
    role: null,
    loading: false,
    bootstrapped: true,
  });
});
const notices = (): unknown[] => [...new Set(warning.mock.calls.map(([message]) => message))];

describe.each([
  ['the role goes down to Commenter', 'commenter', null],
  ['the role goes down to Viewer', 'viewer', null],
  ['the Project is archived', 'editor', ARCHIVED],
] as const)('the Project page when %s (inner#2291)', (_, role, archivedAt) => {
  it('puts away what is open in the Space region, saying why', async () => {
    const user = userEvent.setup();
    const { readAgain } = await openAsEditor();
    await user.click(screen.getByTestId('space-drawer-trigger'));
    await screen.findByTestId('space-drawer');
    serve(role, archivedAt);
    await readAgain();
    expect(screen.queryByTestId('space-drawer')).toBeNull();
    expect(notices()).toEqual([t('project.editRightLost')]);
  });

  it('closes the New Space dialog, whose button goes with the right, saying why, and keeps it closed once the right is back', async () => {
    const user = userEvent.setup();
    const { readAgain, readAgainAsEditor } = await openAsEditor();
    await user.click(screen.getByTestId('new-space-button'));
    await screen.findByTestId('new-space-dialog');
    serve(role, archivedAt);
    await readAgain();
    expect(screen.queryByTestId('new-space-dialog')).toBeNull();
    expect(notices()).toEqual([t('project.editRightLost')]);
    await readAgainAsEditor();
    expect(screen.getByTestId('new-space-button')).toBeInTheDocument();
    expect(screen.queryByTestId('new-space-dialog')).toBeNull();
  });

  it('ends a Space tab rename, showing the name it had', async () => {
    const { readAgain } = await openAsEditor();
    fireEvent.doubleClick(await screen.findByTestId('space-tab-name-s1'));
    fireEvent.change(screen.getByTestId('space-tab-name-input-s1'), { target: { value: 'Ideas' } });
    serve(role, archivedAt);
    await readAgain();
    expect(screen.queryByTestId('space-tab-name-input-s1')).toBeNull();
    expect(screen.getByTestId('space-tab-name-s1')).toHaveTextContent('Main');
  });

  it.each([
    ['theme', 'theme-toggle', 'theme-popover'],
    ['language', 'lang-trigger', 'lang-popover'],
  ])('control: keeps the top bar %s menu', async (__, trigger, menu) => {
    const user = userEvent.setup();
    const { readAgain } = await openAsEditor();
    await user.click(screen.getByTestId(trigger));
    await screen.findByTestId(menu);
    serve(role, archivedAt);
    await readAgain();
    expect(screen.getByTestId(menu)).toBeInTheDocument();
    expect(notices()).toEqual([]);
  });
});

describe('the Project page for who may not edit (inner#2291)', () => {
  it('control: opens the Space drawer and keeps it when the Project is read again', async () => {
    const user = userEvent.setup();
    const { readAgain } = await openAsEditor();
    serve('commenter');
    await readAgain();
    await user.click(screen.getByTestId('space-drawer-trigger'));
    await screen.findByTestId('space-drawer');
    serve('viewer');
    await readAgain();
    expect(screen.getByTestId('space-drawer')).toBeInTheDocument();
    expect(notices()).toEqual([]);
  });
});
