// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import * as React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, render, screen, within } from '@testing-library/react';
import { MemoryRouter, Routes, Route, useOutletContext } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

import StudioLayout, { type StudioLayoutContext } from '@web/pages/studio/shell/StudioLayout';
import { TooltipProvider } from '@web/components/ui/tooltip';

vi.mock('@web/data/api/studios', () => ({
  studiosApi: { listUserStudios: vi.fn() },
}));
// The top bar's shared BellMenu fetches the inbox on mount — stub it so the
// layout structure tests stay deterministic (no real network, no late state
// settle after the assertion).
vi.mock('@web/data/api/notifications', () => ({
  notificationsApi: { list: vi.fn() },
  EMPTY_RESOLVED: { users: {}, studios: {}, projects: {} },
}));
const withTierRoom = vi.hoisted(() => vi.fn<(question: unknown, open: () => void) => void>());
const withTierLimits = vi.hoisted(() => vi.fn<(question: unknown, next: (full: unknown[]) => void) => void>());
vi.mock('@web/data/tier-limit/tier-room', () => ({ withTierRoom, withTierLimits }));
import userEvent from '@testing-library/user-event';
import { studiosApi } from '@web/data/api/studios';
import { notificationsApi , EMPTY_RESOLVED } from '@web/data/api/notifications';

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(studiosApi.listUserStudios).mockResolvedValue([]);
  vi.mocked(notificationsApi.list).mockResolvedValue({ items: [], resolved: EMPTY_RESOLVED });
});

/** A routed page with the create entry the layout hands down. */
function Child(): React.JSX.Element {
  const { onCreateProject } = useOutletContext<StudioLayoutContext>();
  return <div data-testid='outlet-child'><button type='button' onClick={onCreateProject}>New project</button></div>;
}

function setup() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <TooltipProvider>
        <MemoryRouter initialEntries={['/studio']}>
          <Routes>
            <Route path='/studio' element={<StudioLayout />}>
              <Route
                index
                element={<Child />}
              />
            </Route>
          </Routes>
        </MemoryRouter>
      </TooltipProvider>
    </QueryClientProvider>,
  );
}

describe('StudioLayout — shell structure (top bar full-width on top, rail below)', () => {
  it('stacks the full-width top bar above the rail+content row (flex-col), not the rail beside the bar', async () => {
    const { container } = setup();
    // Flush the rail + BellMenu inbox queries so their state updates settle
    // inside act() before the structure assertions.
    await screen.findByTestId('outlet-child');
    const root = container.firstElementChild as HTMLElement;

    // GitHub/Linear layout per the dir3-neutral mock (.topbar is full-width
    // and sits ABOVE everything): the screen container is a VERTICAL stack
    // (flex-col), not a horizontal flex with the rail as the first
    // full-height column squeezing the top bar into the right.
    expect(root.className).toContain('flex-col');

    const banner = screen.getByRole('banner');
    const nav = screen.getByRole('navigation');

    // The top bar (banner) is a DIRECT child of the screen container, so it
    // spans the full width; the rail (nav) lives in the row BELOW it (not a
    // direct child of the root).
    expect(banner.parentElement).toBe(root);
    expect(nav.parentElement).not.toBe(root);

    // Document order: top bar first, rail after it.
    expect(
      banner.compareDocumentPosition(nav) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it('renders the routed child in the content area next to the rail', async () => {
    setup();
    expect(await screen.findByTestId('outlet-child')).toBeInTheDocument();
    expect(screen.getByRole('navigation')).toBeInTheDocument();
  });
});

describe('StudioLayout: New Project (inner#1040 L1)', () => {
  it.each(['rail', 'drawer', 'page'])('opens its form from the %s only once the full Studios are known', async (from) => {
    const user = userEvent.setup();
    setup();
    await screen.findByTestId('outlet-child');
    if (from === 'drawer') await user.click(screen.getByRole('button', { name: 'Open navigation' }));
    const scope = within(from === 'rail' ? screen.getByRole('navigation') : await screen.findByTestId(from === 'drawer' ? 'studio-rail-drawer' : 'outlet-child'));
    await user.click(scope.getByRole('button', { name: 'New project' }));
    expect(withTierLimits).toHaveBeenCalledExactlyOnceWith({ limit: 'projects' }, expect.any(Function));
    expect(screen.queryByRole('dialog', { name: 'New project' })).not.toBeInTheDocument();
    act(() => withTierLimits.mock.calls[0]![1]([]));
    expect(await screen.findByRole('dialog', { name: 'New project' })).toBeInTheDocument();
  });
});

describe('StudioLayout: New Studio (inner#1040 L1)', () => {
  it('opens its form only once there is room for another team Studio', async () => {
    setup();
    await userEvent.setup().click(await screen.findByRole('button', { name: 'New Studio' }));
    expect(withTierRoom).toHaveBeenCalledExactlyOnceWith({ limit: 'team_studios' }, expect.any(Function));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    act(() => withTierRoom.mock.calls[0]![1]());
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
  });
});
