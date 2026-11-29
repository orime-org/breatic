// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { GroupSelectionToolbar } from '@web/spaces/canvas/GroupSelectionToolbar';

const baseProps = {
  onGroup: () => {},
  onUngroup: () => {},
  bgOpen: false,
  onBgOpenChange: () => {},
  bgValue: undefined,
  onPickBg: () => {},
  actions: false,
  onArrange: () => {},
  onDownload: () => {},
  downloading: false,
  documents: [],
  onInsert: () => {},
};

describe('GroupSelectionToolbar', () => {
  it('offer=group: shows the Group button, not Ungroup', () => {
    render(<GroupSelectionToolbar {...baseProps} offer='group' />);
    expect(screen.getByTestId('group-toolbar-group')).toBeInTheDocument();
    expect(screen.queryByTestId('group-toolbar-ungroup')).toBeNull();
  });

  it('offer=ungroup: shows the Ungroup button', () => {
    render(<GroupSelectionToolbar {...baseProps} offer='ungroup' />);
    expect(screen.getByTestId('group-toolbar-ungroup')).toBeInTheDocument();
    expect(screen.queryByTestId('group-toolbar-group')).toBeNull();
  });

  it('clicking Group / Ungroup calls the handler', () => {
    const onGroup = vi.fn();
    const { unmount } = render(
      <GroupSelectionToolbar {...baseProps} offer='group' onGroup={onGroup} />,
    );
    fireEvent.click(screen.getByTestId('group-toolbar-group'));
    expect(onGroup).toHaveBeenCalledTimes(1);
    unmount();
    const onUngroup = vi.fn();
    render(
      <GroupSelectionToolbar
        {...baseProps}
        offer='ungroup'
        onUngroup={onUngroup}
      />,
    );
    fireEvent.click(screen.getByTestId('group-toolbar-ungroup'));
    expect(onUngroup).toHaveBeenCalledTimes(1);
  });

  // #1450: the toolbar is portaled by ReactFlow's NodeToolbar OUTSIDE the canvas
  // node, escaping its user-select:none — so its chrome must carry `select-none`,
  // or a stray marquee/drag selects the button label text (reads as "selected").
  it('carries select-none so its label text cannot be drag-selected', () => {
    render(<GroupSelectionToolbar {...baseProps} offer='ungroup' />);
    expect(screen.getByTestId('group-selection-toolbar').className).toContain(
      'select-none',
    );
  });

  describe('arrange, download and insert (inner#2226)', () => {
    it('shows none of them when the selection offers no actions', () => {
      render(<GroupSelectionToolbar {...baseProps} offer='group' />);
      expect(screen.queryByTestId('group-toolbar-arrange')).toBeNull();
      expect(screen.queryByTestId('group-toolbar-download')).toBeNull();
      expect(screen.queryByTestId('group-toolbar-insert')).toBeNull();
    });

    it('arranges in the layout picked from the menu', async () => {
      const onArrange = vi.fn();
      const user = userEvent.setup();
      render(<GroupSelectionToolbar {...baseProps} offer='none' actions onArrange={onArrange} />);

      await user.click(screen.getByTestId('group-toolbar-arrange'));
      expect(await screen.findByTestId('group-toolbar-arrange-grid')).toBeDefined();
      expect(screen.getByTestId('group-toolbar-arrange-row')).toBeDefined();
      await user.click(screen.getByTestId('group-toolbar-arrange-column'));

      expect(onArrange).toHaveBeenCalledWith('column');
    });

    it('downloads on press, and holds still while a download is being built', () => {
      const onDownload = vi.fn();
      const { rerender } = render(<GroupSelectionToolbar {...baseProps} offer='none' actions onDownload={onDownload} />);

      fireEvent.click(screen.getByTestId('group-toolbar-download'));
      expect(onDownload).toHaveBeenCalledTimes(1);

      rerender(<GroupSelectionToolbar {...baseProps} offer='none' actions onDownload={onDownload} downloading />);
      fireEvent.click(screen.getByTestId('group-toolbar-download'));
      expect(onDownload).toHaveBeenCalledTimes(1);
      expect(screen.getByTestId('group-toolbar-download')).toHaveAttribute('aria-busy', 'true');
    });

    it('lists the Project\'s documents and inserts into the one picked', async () => {
      const onInsert = vi.fn();
      const user = userEvent.setup();
      const documents = [{ id: 'd1', name: 'Script' }, { id: 'd2', name: 'Notes' }];
      render(<GroupSelectionToolbar {...baseProps} offer='none' actions documents={documents} onInsert={onInsert} />);

      await user.click(screen.getByTestId('group-toolbar-insert'));
      await user.click(await screen.findByText('Notes'));

      expect(onInsert).toHaveBeenCalledWith('d2');
    });

    it('says the Project has no document yet when there is none', async () => {
      const user = userEvent.setup();
      render(<GroupSelectionToolbar {...baseProps} offer='none' actions />);

      await user.click(screen.getByTestId('group-toolbar-insert'));

      expect(await screen.findByText('This Project has no Document yet')).toBeDefined();
    });
  });
});
