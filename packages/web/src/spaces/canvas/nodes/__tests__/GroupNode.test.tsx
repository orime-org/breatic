// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';

import { GroupNode } from '@web/spaces/canvas/nodes/GroupNode';
import { ownDirection } from '@web/test-utils/own-direction';

describe('GroupNode', () => {
  it('renders the group container', () => {
    render(<GroupNode data={{ }} />);
    expect(screen.getByTestId('group-node')).toBeInTheDocument();
  });

  it('draws no larger than its stored size, so what stands beside a small one is not covered (inner#1858)', () => {
    render(<GroupNode data={{ }} />);
    expect(screen.getByTestId('group-node').className).not.toMatch(/\bmin-[wh]-/);
  });

  it('reads its name in the direction of its own words (inner#2466)', () => {
    render(<GroupNode data={{ name: 'لقطات اليوم' }} />);
    expect(ownDirection(screen.getByTestId('group-node'), 'لقطات اليوم')).toEqual({ dir: 'auto', from: 'لقطات اليوم' });
  });

  it('the rename box carries an empty placeholder, so CSS can tell when it is empty (inner#2466)', () => {
    render(<GroupNode data={{ name: 'Day one' }} onRename={vi.fn()} />);
    fireEvent.doubleClick(screen.getByTestId('group-name'));
    expect(screen.getByTestId('group-name-input').getAttribute('placeholder')).toBe('');
  });

  it('shows a lock right after the name when the group is locked, clear of its members', () => {
    render(
      <GroupNode data={{ locked: true }} />,
    );
    expect(screen.getByTestId('group-lock-indicator').previousElementSibling).toBe(screen.getByTestId('group-name'));
  });

  it('shows no lock indicator when the group is unlocked', () => {
    render(<GroupNode data={{ }} />);
    expect(
      screen.queryByTestId('group-lock-indicator'),
    ).not.toBeInTheDocument();
  });

  it('applies the backgroundColor tint via var(), normalizing legacy stored tokens (#1549)', () => {
    render(
      <GroupNode
        data={{ backgroundColor: '--color-status-info-bg' }}
      />,
    );
    expect(screen.getByTestId('group-node')).toHaveStyle({
      backgroundColor: 'var(--color-palette-blue-bg)',
    });
  });

  it('gives a tinted group the matching 40% palette border (#1549 dark-mode anchor)', () => {
    render(
      <GroupNode
        data={{ backgroundColor: '--color-palette-teal-bg' }}
      />,
    );
    const node = screen.getByTestId('group-node');
    // Color travels via a local CSS variable + a static class (an inline
    // border-color shorthand with var() is dropped by jsdom's cssstyle).
    expect(node.style.getPropertyValue('--group-tint-border')).toBe(
      'var(--color-palette-teal-border)',
    );
    expect(node).toHaveClass('border-[color:var(--group-tint-border)]');
  });

  it('keeps the neutral dashed border for untinted groups', () => {
    render(<GroupNode data={{ }} />);
    const node = screen.getByTestId('group-node');
    expect(node).toHaveClass('border-border');
    expect(node.style.getPropertyValue('--group-tint-border')).toBe('');
  });

  it('lets the selected class win: no tint border override while selected', () => {
    render(
      <GroupNode
        data={{ backgroundColor: '--color-palette-teal-bg' }}
        selected
      />,
    );
    const node = screen.getByTestId('group-node');
    expect(node).toHaveClass('border-status-selected');
    expect(node.className).not.toContain('--group-tint-border');
  });

  it('uses the node-shell border treatment — dashed line, 6px radius, fills the wrapper, 3-state colors', () => {
    const { rerender } = render(
      <GroupNode data={{ }} />,
    );
    const node = screen.getByTestId('group-node');
    // Node radius (6px) + fills the ReactFlow wrapper + keeps the dashed line.
    expect(node).toHaveClass('rounded-sm', 'size-full', 'border-dashed');
    expect(node).not.toHaveClass('rounded-lg');
    // Idle uses the node's border colour + hover, exactly like NodeShell.
    expect(node).toHaveClass(
      'border-border',
      'hover:border-foreground-disabled',
    );
    // Selected uses the node's selected colour.
    rerender(<GroupNode data={{ }} selected />);
    expect(screen.getByTestId('group-node')).toHaveClass(
      'border-status-selected',
    );
  });

  it('renders no content-node lock badge — the group shows its own group-lock-indicator', () => {
    render(<GroupNode data={{ }} locked />);
    expect(screen.queryByTestId('node-lock-indicator')).toBeNull();
  });

  it('renders the group name header, defaulting to "Group"', () => {
    render(<GroupNode data={{ }} />);
    expect(screen.getByTestId('group-name')).toHaveTextContent('Group');
  });

  it('shows a custom group name in the header', () => {
    render(
      <GroupNode data={{ name: 'My Group' }} />,
    );
    expect(screen.getByTestId('group-name')).toHaveTextContent('My Group');
  });

  it('enters edit mode when the name is double-clicked', () => {
    render(
      <GroupNode data={{ }} onRename={vi.fn()} />,
    );
    fireEvent.doubleClick(screen.getByTestId('group-name'));
    expect(screen.getByTestId('group-name-input')).toBeInTheDocument();
  });

  it('rename input aligns with the node-name box: -mx-1 pairs px-1 (no shift) + a min-width edit target (#1770)', () => {
    // `px-1` (fill breathing room) without a compensating `-mx-1` jumps the name
    // 4px sideways on entering edit; `min-w-[3rem]` keeps a usable edit target for a
    // very short / empty name. NodeHeader (the node-name rename) has both — the
    // group must match. Guards against dropping either alignment.
    render(<GroupNode data={{ }} onRename={vi.fn()} />);
    fireEvent.doubleClick(screen.getByTestId('group-name'));
    const input = screen.getByTestId('group-name-input');
    expect(input.className).toContain('px-1');
    expect(input.className).toContain('-mx-1');
    expect(input.className).toContain('min-w-[3rem]');
  });

  it('does NOT enter edit mode when a locked group name is double-clicked', () => {
    render(
      <GroupNode
        data={{ locked: true }}
        onRename={vi.fn()}
      />,
    );
    // Group lock now gates rename (decision 2026-06-20): a locked group's name
    // is frozen like its structure — double-click must NOT open the editor.
    fireEvent.doubleClick(screen.getByTestId('group-name'));
    expect(screen.queryByTestId('group-name-input')).toBeNull();
  });

  it('commits the new name on Enter', () => {
    const onRename = vi.fn();
    render(
      <GroupNode
        data={{ name: 'Group' }}
        onRename={onRename}
      />,
    );
    fireEvent.doubleClick(screen.getByTestId('group-name'));
    const input = screen.getByTestId('group-name-input');
    fireEvent.change(input, { target: { value: 'Scenes' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onRename).toHaveBeenCalledExactlyOnceWith('Scenes');
  });

  it('cancels on Escape without renaming', () => {
    const onRename = vi.fn();
    render(
      <GroupNode
        data={{ name: 'Group' }}
        onRename={onRename}
      />,
    );
    fireEvent.doubleClick(screen.getByTestId('group-name'));
    const input = screen.getByTestId('group-name-input');
    fireEvent.change(input, { target: { value: 'Scenes' } });
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(onRename).not.toHaveBeenCalled();
    expect(screen.queryByTestId('group-name-input')).toBeNull();
  });

  it('Escape marks the event consumed so window-level Esc handlers yield (round-12)', () => {
    render(
      <GroupNode data={{ name: 'Group' }} onRename={vi.fn()} />,
    );
    fireEvent.doubleClick(screen.getByTestId('group-name'));
    const input = screen.getByTestId('group-name-input');
    // Same protocol as the node header (round-12): window-level Esc
    // consumers yield on `defaultPrevented`, so canceling a group rename
    // must never also tear down an active focus session.
    const seen: boolean[] = [];
    const onWindowKeyDown = (e: KeyboardEvent): void => {
      seen.push(e.defaultPrevented);
    };
    window.addEventListener('keydown', onWindowKeyDown);
    try {
      const evt = new KeyboardEvent('keydown', {
        key: 'Escape',
        bubbles: true,
        cancelable: true,
      });
      // A raw dispatch (not fireEvent) so the NATIVE event's
      // defaultPrevented is observable at the window — wrapped in act()
      // to flush the cancel's state update.
      act(() => {
        input.dispatchEvent(evt);
      });
      expect(evt.defaultPrevented).toBe(true);
      expect(seen).toEqual([true]);
    } finally {
      window.removeEventListener('keydown', onWindowKeyDown);
    }
    expect(screen.queryByTestId('group-name-input')).toBeNull();
  });

  // #1449: the group name deepens/brightens with selection — the same rule as
  // node names — so the active group reads at a glance beside the
  // others. Selected → text-foreground; unselected →
  // text-muted-foreground.
  it('unselected: the group name uses the muted foreground colour', () => {
    render(<GroupNode data={{ }} />);
    const name = screen.getByTestId('group-name').parentElement;
    expect(name).toHaveClass('text-muted-foreground');
    expect(name).not.toHaveClass('text-foreground');
  });

  it('selected: the group name uses the strong foreground colour', () => {
    render(<GroupNode data={{ }} selected />);
    const name = screen.getByTestId('group-name').parentElement;
    expect(name).toHaveClass('text-foreground');
    expect(name).not.toHaveClass('text-muted-foreground');
  });
});
