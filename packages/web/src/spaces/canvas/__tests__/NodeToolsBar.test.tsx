// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import type { NodeMenuTool } from '@web/spaces/canvas/NodeContextMenu';
import { NodeToolsBar, NODE_TOOLS_BAR_INLINE } from '@web/spaces/canvas/NodeToolsBar';

/**
 * A list of tools with distinct ids.
 * @param count - How many.
 * @returns The tools, in menu order.
 */
function tools(count: number): NodeMenuTool[] {
  return Array.from({ length: count }, (_, i) => ({
    id: `tool-${i}`,
    labelKey: `tool.label.${i}`,
    icon: 'Crop',
    model: false,
  }));
}

describe('NodeToolsBar (inner#2253)', () => {
  it('shows the first five tools inline, in menu order, and the rest under More', async () => {
    expect(NODE_TOOLS_BAR_INLINE).toBe(5);
    render(<NodeToolsBar tools={tools(7)} onPick={() => {}} />);
    const inline = [...document.querySelectorAll('[data-testid^="node-tools-bar-tool-"]')].map((el) =>
      el.getAttribute('data-testid'),
    );
    expect(inline).toEqual([0, 1, 2, 3, 4].map((i) => `node-tools-bar-tool-tool-${i}`));
    await userEvent.click(screen.getByTestId('node-tools-bar-more'));
    const rest = [...document.querySelectorAll('[data-testid^="node-tools-bar-more-tool-"]')].map((el) =>
      el.getAttribute('data-testid'),
    );
    expect(rest).toEqual(['node-tools-bar-more-tool-tool-5', 'node-tools-bar-more-tool-tool-6']);
  });

  it('has no More when every tool fits inline', () => {
    render(<NodeToolsBar tools={tools(5)} onPick={() => {}} />);
    expect(screen.getAllByTestId(/^node-tools-bar-tool-/)).toHaveLength(5);
    expect(screen.queryByTestId('node-tools-bar-more')).toBeNull();
  });

  it('runs the picked tool, inline or from More', async () => {
    const onPick = vi.fn();
    render(<NodeToolsBar tools={tools(6)} onPick={onPick} />);
    await userEvent.click(screen.getByTestId('node-tools-bar-tool-tool-2'));
    expect(onPick).toHaveBeenLastCalledWith('tool-2');
    await userEvent.click(screen.getByTestId('node-tools-bar-more'));
    await userEvent.click(screen.getByTestId('node-tools-bar-more-tool-tool-5'));
    expect(onPick).toHaveBeenLastCalledWith('tool-5');
  });

  it('keeps its labels from being selected by a stray drag', () => {
    render(<NodeToolsBar tools={tools(3)} onPick={() => {}} />);
    expect(screen.getByTestId('node-tools-bar')).toHaveClass('select-none');
  });
});
