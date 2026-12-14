// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * inner#2291 design 7.2, the Space tabs and drawer: losing the right to edit puts away the question a Space's delete
 * asks together with the drawer behind it, and ends a rename keeping the name the Space had.
 */

import type * as React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { t } from '@breatic/shared';

import { TooltipProvider } from '@web/components/ui/tooltip';
import type { ProjectSpace } from '@web/data/yjs/project-meta';
import { EditRightProvider } from '@web/lib/edit-right';
import { toast } from '@web/lib/toast';
import { SpaceDrawer } from '@web/pages/project/chrome/tab-bar/SpaceDrawer';
import { SpaceTabBar } from '@web/pages/project/chrome/tab-bar/SpaceTabBar';
import { useUIStore } from '@web/stores/ui';

const SPACES: ProjectSpace[] = [
  { id: 's1', name: 'Main', type: 'canvas' },
  { id: 's2', name: 'Notes', type: 'document' },
];

type Region = (mayEdit: boolean, children: React.ReactNode) => React.JSX.Element;
const inside: Region = (mayEdit, children) => <EditRightProvider value={mayEdit}>{children}</EditRightProvider>;
const outside: Region = (mayEdit, children) => <><EditRightProvider value={mayEdit}><p>Region</p></EditRightProvider>{children}</>;

/**
 * Render a tree where the user may edit.
 * @param region - Puts the tree inside or outside a region.
 * @param ui - The tree.
 * @returns A setter for whether the user may edit.
 */
function mount(region: Region, ui: React.ReactElement): (mayEdit: boolean) => void {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const tree = (mayEdit: boolean): React.JSX.Element => (
    <QueryClientProvider client={client}>
      <TooltipProvider>{region(mayEdit, ui)}</TooltipProvider>
    </QueryClientProvider>
  );
  const { rerender } = render(tree(true));
  return (mayEdit) => rerender(tree(mayEdit));
}

beforeEach(() => {
  vi.restoreAllMocks();
  useUIStore.setState({ activeOverlayId: null });
});

describe('a Space tab being renamed when the right to edit is lost (inner#2291)', () => {
  /**
   * Show the tabs and type another name for Main.
   * @param region - Puts the tabs inside or outside a region.
   * @returns The box, what a rename calls, and a setter for the right to edit.
   */
  function startRenaming(region: Region): { box: HTMLElement; onRenameSpace: ReturnType<typeof vi.fn>; setMayEdit: (mayEdit: boolean) => void } {
    const onRenameSpace = vi.fn();
    const setMayEdit = mount(region, (
      <SpaceTabBar spaces={SPACES} allSpaces={SPACES} activeSpaceId='s1' projectId='p1' onActivate={vi.fn()} onCreate={vi.fn()} onClose={vi.fn()} onRenameSpace={onRenameSpace} />
    ));
    fireEvent.doubleClick(screen.getByTestId('space-tab-name-s1'));
    const box = screen.getByTestId('space-tab-name-input-s1');
    fireEvent.change(box, { target: { value: 'Ideas' } });
    return { box, onRenameSpace, setMayEdit };
  }

  it('is not renamed and shows the name it had, whatever is pressed next', () => {
    const { box, onRenameSpace, setMayEdit } = startRenaming(inside);
    setMayEdit(false);
    expect(screen.queryByTestId('space-tab-name-input-s1')).toBeNull();
    expect(screen.getByTestId('space-tab-name-s1')).toHaveTextContent('Main');
    fireEvent.keyDown(box, { key: 'Enter', keyCode: 13 });
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Enter', keyCode: 13 });
    expect(onRenameSpace).not.toHaveBeenCalled();
  });

  it('control: goes on being renamed outside any region', () => {
    const { box, onRenameSpace, setMayEdit } = startRenaming(outside);
    setMayEdit(false);
    expect(screen.getByTestId('space-tab-name-input-s1')).toBe(box);
    fireEvent.keyDown(box, { key: 'Enter', keyCode: 13 });
    expect(onRenameSpace).toHaveBeenCalledWith('s1', 'Ideas');
  });
});

describe('the Space drawer when the right to edit is lost (inner#2291)', () => {
  /**
   * Show the drawer, open it and pick from Main's row menu.
   * @param item - The test id of the menu item.
   * @returns What a delete and a rename call, and a setter for the right to edit.
   */
  async function pick(item: string): Promise<{ onDeleteSpace: ReturnType<typeof vi.fn>; onRenameSpace: ReturnType<typeof vi.fn>; setMayEdit: (mayEdit: boolean) => void }> {
    const user = userEvent.setup();
    const onDeleteSpace = vi.fn();
    const onRenameSpace = vi.fn();
    const setMayEdit = mount(inside, (
      <SpaceDrawer spaces={SPACES} activeSpaceId='s1' projectId='p1' onActivate={vi.fn()} onDeleteSpace={onDeleteSpace} onRenameSpace={onRenameSpace} onSetSpaceLocked={vi.fn()} />
    ));
    await user.click(screen.getByTestId('space-drawer-trigger'));
    await user.click(await screen.findByTestId('space-drawer-menu-s1'));
    await user.click(await screen.findByTestId(item));
    return { onDeleteSpace, onRenameSpace, setMayEdit };
  }

  it('puts away the delete question and the drawer behind it, saying why once', async () => {
    const warning = vi.spyOn(toast, 'warning').mockReturnValue('t');
    const { onDeleteSpace, setMayEdit } = await pick('space-drawer-delete-s1');
    const confirm = await screen.findByTestId('space-drawer-delete-confirm-action-s1');
    setMayEdit(false);
    expect(screen.queryByTestId('space-drawer-delete-confirm-s1')).toBeNull();
    expect(screen.queryByTestId('space-drawer')).toBeNull();
    fireEvent.click(confirm);
    expect(onDeleteSpace).not.toHaveBeenCalled();
    expect([...new Set(warning.mock.calls.map(([message]) => message))]).toEqual([t('project.editRightLost')]);
  });

  it('opens on no delete question the next time', async () => {
    const { setMayEdit } = await pick('space-drawer-delete-s1');
    await screen.findByTestId('space-drawer-delete-confirm-s1');
    setMayEdit(false);
    expect(screen.queryByTestId('space-drawer')).toBeNull();
    await userEvent.setup().click(screen.getByTestId('space-drawer-trigger'));
    expect(await screen.findByTestId('space-drawer')).toBeInTheDocument();
    expect(screen.queryByTestId('space-drawer-delete-confirm-s1')).toBeNull();
  });

  it('ends a rename in it, sending nothing and keeping the name', async () => {
    const { onRenameSpace, setMayEdit } = await pick('space-drawer-rename-s1');
    const box = await screen.findByTestId('space-drawer-rename-input-s1');
    fireEvent.change(box, { target: { value: 'Ideas' } });
    setMayEdit(false);
    expect(screen.queryByTestId('space-drawer-rename-input-s1')).toBeNull();
    fireEvent.keyDown(box, { key: 'Enter', keyCode: 13 });
    expect(onRenameSpace).not.toHaveBeenCalled();
    await userEvent.setup().click(screen.getByTestId('space-drawer-trigger'));
    expect(await screen.findByTestId('space-drawer-name-s1')).toHaveTextContent('Main');
  });
});
