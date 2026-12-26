// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The plus beside a multi-selection or a group (inner#2216 design 4.3): its
 * menu offers the four creatable types, greys out the ones no selected node
 * connects into, and ends with Add to Agent after a separator.
 */

import type * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ReactFlowProvider } from '@xyflow/react';

import { SelectionAddButton } from '@web/spaces/canvas/SelectionAddButton';
import { RightToLeftRoot, turnPageRightToLeft } from '@web/test-utils/right-to-left';

vi.mock('@breatic/shared', async (importOriginal) =>
  (await import('@web/test-utils/right-to-left')).withPageDirection(await importOriginal()));

const TYPES = ['text', 'image', 'audio', 'video'] as const;

/**
 * Renders the plus with defaults the test can override.
 * @param overrides - Props to override.
 * @param root - What the page is wrapped in.
 * @returns The callbacks handed in.
 */
function setup(overrides: Partial<React.ComponentProps<typeof SelectionAddButton>> = {}, root?: typeof RightToLeftRoot): {
  onPick: ReturnType<typeof vi.fn>;
  onAddToAgent: ReturnType<typeof vi.fn>;
  onOpenChange: ReturnType<typeof vi.fn>;
} {
  const onPick = vi.fn();
  const onAddToAgent = vi.fn();
  const onOpenChange = vi.fn();
  render(
    <ReactFlowProvider>
      <SelectionAddButton
        sourceKinds={['image']}
        open
        onOpenChange={onOpenChange}
        onPick={onPick}
        onAddToAgent={onAddToAgent}
        addToAgentDisabled={false}
        {...overrides}
      />
    </ReactFlowProvider>,
    { wrapper: root },
  );
  return { onPick, onAddToAgent, onOpenChange };
}

afterEach(() => vi.restoreAllMocks());

describe('SelectionAddButton', () => {
  it('shows the plus and no menu while closed, and asks to open on a press', async () => {
    const user = userEvent.setup();
    const { onOpenChange } = setup({ open: false });
    expect(screen.queryByTestId('create-node-text')).toBeNull();
    await user.click(screen.getByTestId('selection-add-button'));
    expect(onOpenChange).toHaveBeenCalledWith(true);
  });

  // inner#2216: the plus is the same round chip as the canvas scissors
  // (edges/ScissorsEdge.tsx): raised with a shadow, its glyph muted at rest
  // and full strength on hover.
  it('looks like the scissors chip: shadow, muted glyph that strengthens on hover, popover fill', () => {
    setup({ open: false });
    const plus = screen.getByTestId('selection-add-button');
    for (const name of [
      'shadow',
      'text-muted-foreground',
      'hover-enabled:text-foreground',
      'bg-popover',
      'hover-enabled:bg-accent',
      'border',
      'border-border',
      'rounded-full',
      'size-6',
    ]) {
      expect(plus.classList.contains(name), name).toBe(true);
    }
    expect(plus.classList.contains('text-foreground'), 'no full-strength glyph at rest').toBe(false);
  });

  it('lists the four types, a separator, then Add to Agent', () => {
    setup();
    const rows = Array.from(document.querySelectorAll('[role="menuitem"], [role="separator"]')).map((el) =>
      el.getAttribute('role') === 'separator' ? '---' : el.getAttribute('data-testid'),
    );
    expect([...rows.slice(0, 4)].sort()).toEqual(TYPES.map((t) => `create-node-${t}`).sort());
    expect(rows.slice(4)).toEqual(['---', 'selection-add-to-agent']);
    expect(screen.getByTestId('selection-add-to-agent')).toHaveTextContent('Add to Agent');
  });

  it('greys out only the types no selected node connects into', () => {
    // audio and video feed text, audio and video, but never an image node.
    setup({ sourceKinds: ['audio', 'video'] });
    expect(screen.getByTestId('create-node-image')).toHaveAttribute('data-disabled');
    expect(screen.getByTestId('create-node-image')).toHaveAttribute('aria-disabled', 'true');
    for (const type of ['text', 'audio', 'video']) {
      expect(screen.getByTestId(`create-node-${type}`)).not.toHaveAttribute('data-disabled');
    }
  });

  it('keeps a type available when any one selected node connects into it', () => {
    setup({ sourceKinds: ['audio', 'image'] });
    for (const type of TYPES) {
      expect(screen.getByTestId(`create-node-${type}`)).not.toHaveAttribute('data-disabled');
    }
  });

  it('greys out every type when no selected node connects into any', () => {
    setup({ sourceKinds: ['3d', 'web'] });
    for (const type of TYPES) {
      expect(screen.getByTestId(`create-node-${type}`)).toHaveAttribute('data-disabled');
    }
  });

  it('hands the picked type over', () => {
    const { onPick } = setup({ sourceKinds: ['audio'] });
    fireEvent.click(screen.getByTestId('create-node-video'));
    expect(onPick).toHaveBeenCalledTimes(1);
    expect(onPick).toHaveBeenCalledWith('video');
  });

  it('does nothing when a greyed-out type is clicked', () => {
    const { onPick } = setup({ sourceKinds: ['audio'] });
    fireEvent.click(screen.getByTestId('create-node-image'));
    expect(onPick).not.toHaveBeenCalled();
  });

  it('hands the selection to the Agent', () => {
    const { onAddToAgent } = setup();
    fireEvent.click(screen.getByTestId('selection-add-to-agent'));
    expect(onAddToAgent).toHaveBeenCalledTimes(1);
  });

  it('holds Add to Agent back while the chat is changing conversation', () => {
    const { onAddToAgent } = setup({ addToAgentDisabled: true });
    expect(screen.getByTestId('selection-add-to-agent')).toHaveAttribute('data-disabled');
    fireEvent.click(screen.getByTestId('selection-add-to-agent'));
    expect(onAddToAgent).not.toHaveBeenCalled();
  });

  // The canvas does not mirror: the plus stands right of the selection
  // whatever the page's direction, so a menu on its left would cover it.
  it('opens the menu away from the selection on a page laid out right to left', async () => {
    turnPageRightToLeft();
    // Room on every side: jsdom measures the window at zero, and an overlay
    // with no room where it was asked for flips to the other side.
    vi.spyOn(document.documentElement, 'clientWidth', 'get').mockReturnValue(1000);
    vi.spyOn(document.documentElement, 'clientHeight', 'get').mockReturnValue(800);
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      return this.dataset.testid === 'selection-add-button' ? new DOMRect(500, 400, 24, 24) : new DOMRect();
    });
    setup({}, RightToLeftRoot);
    await waitFor(() => expect(screen.getByRole('menu')).toHaveAttribute('data-side', 'right'));
  });
});
