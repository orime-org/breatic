// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The Project page splits the role into two signals (inner#2291 design 7): may this person change content
 * (`canEditContent`), and may they annotate (`canComment`). A Commenter gets read-only content in every Space body,
 * with their role carried beside it so the body can open its annotation entries; no Agent column, as for a Viewer; and
 * on a canvas a left menu whose Nodes and Upload are disabled while the comment tool stays usable.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render as rtlRender, screen, waitFor, type RenderOptions } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type * as React from 'react';

import type { ProjectRole } from '@breatic/shared';

import { TooltipProvider } from '@web/components/ui/tooltip';
import { useCanvasStore } from '@web/stores/canvas';
import { useCurrentUserStore, useUIStore } from '@web/stores';

const PID = '11111111-1111-4111-8111-111111111111';
const SPACE = '22222222-2222-4222-8222-222222222222';

/** A provider object the page only holds and passes on. */
const fakeProvider = { on: (): void => {}, off: (): void => {} } as never;

vi.mock('@web/data/yjs/project-meta', async () => {
  const actual = await vi.importActual<typeof import('@web/data/yjs/project-meta')>('@web/data/yjs/project-meta');
  return {
    ...actual,
    useProjectMeta: () => ({
      spaces: [{ id: '22222222-2222-4222-8222-222222222222', name: 'Board', type: 'canvas' as const, createdAt: 1 }],
      users: new Map(),
      following: new Map(),
      synced: true,
      provider: fakeProvider,
      status: 'connected' as const,
      authFailedReason: null,
    }),
  };
});

vi.mock('@web/pages/project/use-record-project-open', () => ({ useRecordProjectOpen: () => undefined }));
vi.mock('@web/pages/project/LeaveProjectGuard', () => ({ LeaveProjectGuard: () => null }));
// The role tag's Commenter label is pinned in its own test (RoleTag.test.tsx); stood in here so these cases read the
// page's own signals and not the tag's.
vi.mock('@web/pages/project/chrome/top-bar/RoleTag', () => ({ RoleTag: (): null => null }));

/** What each open Space body was last handed: the role signals, and apart from them the archive. */
const bodies = vi.hoisted(() => ({ props: new Map<string, { readOnly?: boolean; myRole?: string }>(), archived: new Map<string, unknown>() }));
// The body itself is not under test: what the page hands it is.
vi.mock('@web/pages/project/OpenSpace', () => ({
  OpenSpace: (props: { spaceId: string; readOnly?: boolean; myRole?: string; archived?: boolean }): null => {
    bodies.props.set(props.spaceId, { readOnly: props.readOnly, myRole: props.myRole });
    bodies.archived.set(props.spaceId, props.archived);
    return null;
  },
}));

const getMock = vi.fn();
const membersListMock = vi.fn();
vi.mock('@web/data/api', async () => {
  const actual = await vi.importActual<typeof import('@web/data/api')>('@web/data/api');
  return {
    ...actual,
    projectsApi: { ...actual.projectsApi, get: (...a: unknown[]) => getMock(...a) },
    membersApi: { ...actual.membersApi, list: (...a: unknown[]) => membersListMock(...a) },
  };
});

import ProjectPage from '@web/pages/project/ProjectPage';
import { canvasSessions } from '@web/stores/canvas-session';

/**
 * The providers the page expects around it.
 * @param root0 - Wrapper props.
 * @param root0.children - The tree under test.
 * @returns The wrapped tree.
 */
function AllProviders({ children }: { children: React.ReactNode }): React.JSX.Element {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 }, mutations: { retry: false } } });
  return (
    <QueryClientProvider client={qc}>
      <TooltipProvider>{children}</TooltipProvider>
    </QueryClientProvider>
  );
}

const render = (ui: React.ReactElement, options?: RenderOptions): ReturnType<typeof rtlRender> =>
  rtlRender(ui, { wrapper: AllProviders, ...options });

/**
 * Mount the page for a role, and wait until the Space body has been handed the role the page reads (a viewer's in an
 * archived Project).
 * @param role - The role on the project.
 * @param archivedAt - When the Project was archived, or null for a live one.
 */
async function setup(role: ProjectRole, archivedAt: string | null = null): Promise<void> {
  getMock.mockResolvedValue({
    id: PID,
    name: 'Demo project',
    description: null,
    thumbnailUrl: null,
    createdAt: '',
    updatedAt: '',
    studioId: 's1',
    createdByUserId: 'u-owner',
    myRole: role,
    deletedAt: null,
    archivedAt,
    canRestore: false,
  });
  membersListMock.mockResolvedValue({ members: [] });
  render(
    <MemoryRouter initialEntries={[`/project/demo-${PID}`]}>
      <Routes>
        <Route path='/project/:projectId' element={<ProjectPage />} />
      </Routes>
    </MemoryRouter>,
  );
  await waitFor(() => expect(bodies.props.get(SPACE)?.myRole).toBe(archivedAt === null ? role : 'viewer'));
  await screen.findByTestId('tool-comment');
}

beforeEach(() => {
  vi.clearAllMocks();
  bodies.props.clear();
  bodies.archived.clear();
  useCanvasStore.getState().reset();
  canvasSessions.clear();
  useUIStore.setState({ chatPanelCollapsed: false });
  useCurrentUserStore.setState({
    user: { id: 'u-me', name: 'Me', email: 'me@e.com', personalStudio: { name: 'Me', slug: 'me', avatarUrl: null }, membershipTier: 'base' },
    role: null,
    loading: false,
    bootstrapped: true,
  });
});

/**
 * Open the Space drawer and the board's row menu, and read what it offers.
 * @param user - The user-event instance.
 * @returns The menu items' words.
 */
async function drawerRowMenu(user: ReturnType<typeof userEvent.setup>): Promise<Array<string | null>> {
  await user.click(screen.getByTestId('space-drawer-trigger'));
  await user.click(await screen.findByTestId(`space-drawer-menu-${SPACE}`));
  await screen.findByRole('menu');
  return screen.getAllByRole('menuitem').map((item) => item.textContent);
}

describe('ProjectPage for a Commenter (inner#2291 design 7)', () => {
  it('hands every Space body read-only content, with the Commenter role beside it', async () => {
    await setup('commenter');
    expect(bodies.props.get(SPACE)).toEqual({ readOnly: true, myRole: 'commenter' });
  });

  it('hides the Agent column, as for a Viewer', async () => {
    await setup('commenter');
    expect(screen.queryByTestId('agent-column')).toBeNull();
    expect(screen.queryByTestId('agent-rail')).toBeNull();
  });

  it('disables Nodes and Upload on the canvas left menu and keeps the comment tool usable', async () => {
    await setup('commenter');
    expect(screen.getByTestId('tool-nodes')).toBeDisabled();
    expect(screen.getByTestId('tool-upload')).toBeDisabled();
    expect(screen.getByTestId('tool-comment')).toBeEnabled();
  });

  // Content stays read-only: a Commenter changes no Space, so the drawer row offers neither Lock nor Delete.
  it('offers only View in the Space drawer row menu', async () => {
    const user = userEvent.setup();
    await setup('commenter');
    expect(await drawerRowMenu(user)).toEqual(['View']);
  });

  it('arms the annotation tool from the comment button', async () => {
    const user = userEvent.setup();
    await setup('commenter');
    await user.click(screen.getByTestId('tool-comment'));
    expect(canvasSessions.of(SPACE).getState().placingAnnotation).toBe(true);
  });
});

describe('ProjectPage for the other roles, unchanged', () => {
  it('gives a Viewer read-only content and a fully disabled left menu', async () => {
    await setup('viewer');
    expect(bodies.props.get(SPACE)).toEqual({ readOnly: true, myRole: 'viewer' });
    expect(screen.getByTestId('tool-nodes')).toBeDisabled();
    expect(screen.getByTestId('tool-upload')).toBeDisabled();
    expect(screen.getByTestId('tool-comment')).toBeDisabled();
  });

  it('offers a Viewer only View in the Space drawer row menu', async () => {
    const user = userEvent.setup();
    await setup('viewer');
    expect(await drawerRowMenu(user)).toEqual(['View']);
  });

  it('offers an Editor Rename, Lock and Delete in the Space drawer row menu', async () => {
    const user = userEvent.setup();
    await setup('editor');
    const items = await drawerRowMenu(user);
    expect(items[0]).toBe('View');
    expect(items.some((item) => item?.startsWith('Rename'))).toBe(true);
    expect(items).toContain('Lock');
    expect(items.some((item) => item?.startsWith('Delete'))).toBe(true);
  });

  it('tells the Space body a live project is not archived', async () => {
    await setup('editor');
    expect(bodies.archived.get(SPACE)).toBe(false);
  });

  it('gives an Editor writable content, the Agent column and every tool', async () => {
    await setup('editor');
    expect(bodies.props.get(SPACE)).toEqual({ readOnly: false, myRole: 'editor' });
    expect(screen.getByTestId('agent-column')).toBeInTheDocument();
    expect(screen.getByTestId('tool-nodes')).toBeEnabled();
    expect(screen.getByTestId('tool-upload')).toBeEnabled();
    expect(screen.getByTestId('tool-comment')).toBeEnabled();
  });
});

// An archived Project is read-only for every member whatever their role: the body reads a viewer, which keeps the
// size notice from everyone, and every disabled left-menu tool names the archive, not a role (inner#2291).
describe('ProjectPage for a Commenter in an archived Project', () => {
  const ARCHIVED = '2026-10-01T00:00:00.000Z';

  it('hands the Space body read-only content as a viewer', async () => {
    await setup('commenter', ARCHIVED);
    expect(bodies.props.get(SPACE)).toEqual({ readOnly: true, myRole: 'viewer' });
  });

  // The role reads as viewer, so only this flag lets a body say the archive, not a role, is why it is read-only.
  it('tells the Space body the project is archived', async () => {
    await setup('commenter', ARCHIVED);
    expect(bodies.archived.get(SPACE)).toBe(true);
  });

  it.each(['tool-comment', 'tool-upload', 'tool-nodes'])('says the project is archived on the disabled %s', async (testId) => {
    const user = userEvent.setup();
    await setup('commenter', ARCHIVED);
    expect(screen.getByTestId(testId)).toBeDisabled();
    await user.hover(screen.getByTestId(testId));
    const tooltip = await screen.findByRole('tooltip');
    expect(tooltip).toHaveTextContent('This project is archived and can only be viewed');
    expect(tooltip).not.toHaveTextContent('Requires');
  });
});
