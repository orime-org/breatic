// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { afterEach, describe, it, expect, vi, beforeEach } from 'vitest';
import {
  act,
  fireEvent,
  render as rtlRender,
  screen,
  waitFor,
  type RenderOptions,
} from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import * as React from 'react';

import { DirectionRegion } from '@web/components/DirectionRegion';
import { TooltipProvider } from '@web/components/ui/tooltip';
import { writeAgentPanelOpen } from '@web/lib/project-tabs-storage';
import { useCurrentUserStore, useUIStore } from '@web/stores';
import { setLocale, type ProjectRole } from '@breatic/shared';
import { PAGE_MIN_WIDTH } from '@web/pages/project/agent-column-width';
import { directionAt, RightToLeftRoot, turnPageRightToLeft } from '@web/test-utils/right-to-left';

const PID = '11111111-1111-4111-8111-111111111111';

vi.mock('@breatic/shared', async (importOriginal) =>
  (await import('@web/test-utils/right-to-left')).withPageDirection(await importOriginal()));

vi.mock('@web/data/yjs/project-meta', async () => {
  const actual = await vi.importActual<
    typeof import('@web/data/yjs/project-meta')
      >('@web/data/yjs/project-meta');
  return {
    ...actual,
    useProjectMeta: () => ({
      spaces: [],
      users: new Map(),
      following: new Map(),
      synced: true,
      provider: null,
      status: 'connected' as const,
      authFailedReason: null,
    }),
  };
});

vi.mock('@web/pages/project/use-record-project-open', () => ({
  useRecordProjectOpen: () => undefined,
}));

vi.mock('@web/pages/project/LeaveProjectGuard', () => ({
  LeaveProjectGuard: () => null,
}));

const getMock = vi.fn();
const membersListMock = vi.fn();
vi.mock('@web/data/api', async () => {
  const actual = await vi.importActual<typeof import('@web/data/api')>(
    '@web/data/api',
  );
  return {
    ...actual,
    projectsApi: { ...actual.projectsApi, get: (...a: unknown[]) => getMock(...a) },
    membersApi: {
      ...actual.membersApi,
      list: (...a: unknown[]) => membersListMock(...a),
    },
  };
});

import ProjectPage from '@web/pages/project/ProjectPage';

function AllProviders({ children }: { children: React.ReactNode }) {
  const qc = new QueryClient({
    defaultOptions: {
      queries: { retry: false, gcTime: 0 },
      mutations: { retry: false },
    },
  });
  return (
    <QueryClientProvider client={qc}>
      <TooltipProvider>{children}</TooltipProvider>
    </QueryClientProvider>
  );
}

const render = (ui: React.ReactElement, options?: RenderOptions) =>
  rtlRender(ui, { wrapper: AllProviders, ...options });

function setup(role: ProjectRole, root: React.JSXElementConstructor<{ children: React.ReactNode }> = React.Fragment): void {
  getMock.mockResolvedValue({
    id: PID,
    name: 'Demo project',
    description: null,
    thumbnailUrl: null,
    createdAt: '',
    updatedAt: '',
    studioId: 's1',
    createdByUserId: 'u-me',
    myRole: role,
    deletedAt: null,
    archivedAt: null,
    canRestore: false,
  });
  membersListMock.mockResolvedValue({ members: [] });
  const Root = root;
  render(
    <Root><MemoryRouter initialEntries={[`/project/demo-${PID}`]}>
      <Routes>
        <Route path='/project/:projectId' element={<ProjectPage />} />
      </Routes>
    </MemoryRouter></Root>,
  );
}

describe('ProjectPage — the two columns and the handle between them', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useUIStore.setState({ chatPanelCollapsed: false });
    useCurrentUserStore.setState({
      user: {
        id: 'u-me',
        name: 'Me',
        email: 'me@e.com',
        personalStudio: { name: 'Me', slug: 'me', avatarUrl: null },
        membershipTier: 'base',
      },
      role: null,
      loading: false,
      bootstrapped: true,
    });
  });

  it('renders a drag handle beside the Agent column', async () => {
    setup('owner');
    await screen.findByTestId('agent-column');
    expect(screen.getByRole('separator')).toBeInTheDocument();
  });

  it('takes the handle away with the column when it is collapsed', async () => {
    writeAgentPanelOpen('u-me', PID, false);
    setup('owner');
    await screen.findByTestId('top-bar');

    expect(screen.queryByTestId('agent-column')).toBeNull();
    expect(screen.queryByRole('separator')).toBeNull();
    // The Agent icon rail folds away with the column (inner#2250).
    expect(screen.queryByTestId('agent-rail')).toBeNull();
  });

  it('brings the Agent icon rail back with the column (inner#2250)', async () => {
    setup('owner');
    const column = await screen.findByTestId('agent-column');
    expect(column).toContainElement(await screen.findByTestId('agent-rail'));
  });

  it('takes the handle away with the column for a viewer', async () => {
    setup('viewer');
    await screen.findByTestId('top-bar');
    await waitFor(() => {
      expect(
        screen.getByRole('button', { name: /request editor access/i }),
      ).toBeInTheDocument();
    });

    expect(screen.queryByTestId('agent-column')).toBeNull();
    expect(screen.queryByRole('separator')).toBeNull();
  });

  it('holds the page at its floor so neither side is squeezed past its minimum', async () => {
    setup('owner');
    const page = await screen.findByTestId('project-page');
    expect(page.style.minWidth).toBe(`${PAGE_MIN_WIDTH}px`);
  });

  it('keeps that floor when the column is collapsed', async () => {
    writeAgentPanelOpen('u-me', PID, false);
    setup('owner');
    const page = await screen.findByTestId('project-page');
    expect(page.style.minWidth).toBe(`${PAGE_MIN_WIDTH}px`);
  });

  it('scrolls sideways inside our own scroller, not the document', async () => {
    setup('owner');
    const page = await screen.findByTestId('project-page');

    // Left to the document, the bar down the bottom of the window is the one
    // the browser draws, and every engine draws it differently.
    const scroller = page.closest('[data-scrollbars]');
    expect(scroller).not.toBeNull();
    expect(scroller?.getAttribute('data-scrollbars')).toBe('horizontal');
    expect(scroller?.querySelector('[data-radix-scroll-area-viewport]')).toContainElement(page);
  });
});

/**
 * A root that follows a language switch, as the app's does.
 * @param props - Component props.
 * @param props.children - The page.
 * @returns The page, running with the interface.
 */
function InterfaceRoot({ children }: { children: React.ReactNode }): React.JSX.Element {
  return <DirectionRegion dir='interface'>{children}</DirectionRegion>;
}

/** The window the two columns share, in pixels. */
const GROUP_WIDTH = 1200;

/**
 * Lays the group out as a browser does, off what the page and the panel
 * library put in the DOM: the handle 1px wide, the panels sharing the rest by
 * their `flex-grow`, from the start of the group's own direction.
 * @param element - An element of the page.
 * @returns Its left edge and width; zero for anything outside the group.
 */
function boxOf(element: Element): { left: number; width: number } {
  if (element.hasAttribute('data-group')) return { left: 0, width: GROUP_WIDTH };
  const item = element.closest('[data-group] > *');
  if (!item?.parentElement) return { left: 0, width: 0 };
  const items = [...item.parentElement.children] as HTMLElement[];
  const grow = (one: HTMLElement): number => (one.hasAttribute('data-separator') ? 0 : Number(one.style.flexGrow || 1));
  const total = items.reduce((sum, one) => sum + grow(one), 0);
  const widths = items.map((one) => (one.hasAttribute('data-separator') ? 1 : ((GROUP_WIDTH - 1) * grow(one)) / total));
  const at = items.indexOf(item as HTMLElement);
  const before = widths.slice(0, at).reduce((sum, width) => sum + width, 0);
  const width = widths[at]!;
  return { left: directionAt(item.parentElement) === 'rtl' ? GROUP_WIDTH - before - width : before, width };
}

describe('ProjectPage — the two columns on a page laid out right to left', () => {
  beforeEach(() => {
    vi.spyOn(HTMLElement.prototype, 'offsetLeft', 'get').mockImplementation(function (this: HTMLElement) { return boxOf(this).left; });
    vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(function (this: HTMLElement) { return boxOf(this).width; });
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(function (this: HTMLElement) { return boxOf(this).width; });
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      const { left, width } = boxOf(this);
      return new DOMRect(left, 0, width, 600);
    });
    writeAgentPanelOpen('u-me', PID, true);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  /**
   * Where the two columns are.
   * @returns The left edge and width of each, in whole pixels.
   */
  function columns(): { agent: { left: number; width: number }; space: { left: number; width: number } } {
    const box = (element: Element): { left: number; width: number } => {
      const { left, width } = boxOf(element);
      return { left: Math.round(left) + 0, width: Math.round(width) };
    };
    return { agent: box(screen.getByTestId('agent-column')), space: box(document.querySelector('[data-region="space"]')!) };
  }

  /**
   * Drags the handle between the columns.
   * @param by - How far, in pixels; negative is towards the left.
   */
  function dragHandle(by: number): void {
    const handle = screen.getByRole('separator');
    const from = boxOf(handle).left;
    fireEvent.pointerDown(handle, { pointerId: 1, button: 0, buttons: 1, clientX: from, clientY: 100 });
    fireEvent.pointerMove(handle, { pointerId: 1, buttons: 1, clientX: from + by, clientY: 100 });
    fireEvent.pointerUp(handle, { pointerId: 1, clientX: from + by, clientY: 100 });
  }

  it('puts the Agent column on the right, and dragging the handle away from it widens it', async () => {
    turnPageRightToLeft();
    setup('owner', RightToLeftRoot);
    await screen.findByTestId('agent-column');
    expect(columns()).toEqual({ agent: { left: 880, width: 320 }, space: { left: 0, width: 879 } });

    dragHandle(-100);
    expect(columns()).toEqual({ agent: { left: 780, width: 420 }, space: { left: 0, width: 779 } });

    dragHandle(50);
    expect(columns()).toEqual({ agent: { left: 830, width: 370 }, space: { left: 0, width: 829 } });
  });

  it('runs what is in each column right to left', async () => {
    turnPageRightToLeft();
    setup('owner', RightToLeftRoot);
    const column = await screen.findByTestId('agent-column');
    expect(directionAt(column)).toBe('rtl');
    expect(directionAt(screen.getByTestId('space-tab-bar'))).toBe('rtl');
  });

  it('does the same after the language is switched on the page', async () => {
    setup('owner', InterfaceRoot);
    await screen.findByTestId('agent-column');
    act(() => {
      turnPageRightToLeft();
      setLocale('ja');
    });
    expect(columns().agent).toEqual({ left: 880, width: 320 });

    dragHandle(-100);
    expect(columns().agent).toEqual({ left: 780, width: 420 });
  });
});
