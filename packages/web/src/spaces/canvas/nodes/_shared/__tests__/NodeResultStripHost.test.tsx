// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The result row bound to its canvas (inner#2037): it hides while the node has
 * a run in flight, and a split puts the group it built in front of the user,
 * selected and framed, the way a mini-tool's results are shown
 * (`showMiniToolResults` in `CanvasSpace.tsx`).
 */

import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { NodeResultCell } from '@breatic/shared';

const { splitNodeResults } = vi.hoisted(() => ({ splitNodeResults: vi.fn() }));

vi.mock('@web/spaces/canvas/split-node-results', () => ({ splitNodeResults }));
vi.mock('@web/i18n/use-translation', () => ({
  useTranslation: () => (key: string) => key,
}));

import { TooltipProvider } from '@web/components/ui/tooltip';
import { CanvasActionsContext, type CanvasActions } from '@web/spaces/canvas/canvas-actions';
import { CanvasContext } from '@web/spaces/canvas/canvas-context';
import { NodeResultStripHost } from '@web/spaces/canvas/nodes/_shared/NodeResultStripHost';
import { useCurrentUserStore } from '@web/stores/current-user';

/**
 * A done cell.
 * @param content - Its address.
 * @returns The cell.
 */
function done(content: string): NodeResultCell {
  return { status: 'done', result: { content, coverUrl: null, width: 512, height: 512, duration: null, mimeType: 'image/png', size: 10 } };
}

const TWO: NodeResultCell[] = [done('https://assets.example.test/a.png'), done('https://assets.example.test/b.png')];

/** The group a split built, as `splitNodeResults` hands it back. */
const GROUP = { id: 'group-1', position: { x: 460, y: 200 }, width: 336, height: 520 };

const ACTIONS: CanvasActions = {
  renameNode: () => undefined,
  deleteEdge: () => undefined,
  deleteNode: () => undefined,
  activateNodeUpload: () => undefined,
  commitGroupResize: () => undefined,
  reportGroupResize: () => undefined,
  beginGroupResize: () => undefined,
};

/**
 * Render the host for node `orig` on an editable canvas.
 * @param data - The node's view.
 * @returns The spy the canvas selects and frames a split's group through.
 */
function mount(data: Record<string, unknown>): ReturnType<typeof vi.fn> {
  const showSplitGroup = vi.fn();
  render(
    <TooltipProvider>
      <CanvasContext.Provider value={{ projectId: 'p1', spaceId: 's1', readOnly: false, myRole: 'editor', caretProvider: null }}>
        <CanvasActionsContext.Provider value={{ ...ACTIONS, showSplitGroup } as CanvasActions}>
          <NodeResultStripHost nodeId='orig' medium='image' data={data as never} shown />
        </CanvasActionsContext.Provider>
      </CanvasContext.Provider>
    </TooltipProvider>,
  );
  return showSplitGroup;
}

beforeEach(() => {
  splitNodeResults.mockReset();
  useCurrentUserStore.getState().setUser({ id: 'u-9', name: 'Ada', email: 'ada@example.com', personalStudio: null, membershipTier: 'base' });
});

describe('NodeResultStripHost', () => {
  it('draws no row while the node has a run in flight', () => {
    mount({ results: TWO, selectedResult: 0, taskCounts: { running: 1 } });
    expect(screen.queryByTestId('node-result-strip')).toBeNull();
  });

  it('draws the row once no run is in flight', () => {
    mount({ results: TWO, selectedResult: 0, taskCounts: { running: 0 } });
    expect(screen.getByTestId('node-result-strip')).toBeInTheDocument();
  });

  it('selects and frames the group a split built, next to the node it came from', async () => {
    splitNodeResults.mockReturnValue(GROUP);
    const showSplitGroup = mount({ results: TWO, selectedResult: 0 });

    fireEvent.click(screen.getByTestId('node-result-split'));

    expect(splitNodeResults).toHaveBeenCalledExactlyOnceWith('p1', 's1', 'orig', 'u-9');
    await vi.waitFor(() => expect(showSplitGroup).toHaveBeenCalledExactlyOnceWith('orig', GROUP));
  });

  it('splits again on every press, the button never giving way to a done mark', async () => {
    splitNodeResults.mockReturnValue(GROUP);
    // A node an earlier split left a mark on reads the same as any other.
    const showSplitGroup = mount({ results: TWO, selectedResult: 0, resultsSplit: true });
    const button = screen.getByTestId('node-result-split');

    fireEvent.click(button);
    fireEvent.click(button);

    expect(button).toBeEnabled();
    expect(splitNodeResults).toHaveBeenCalledTimes(2);
    await vi.waitFor(() => expect(showSplitGroup).toHaveBeenCalledTimes(2));
    await userEvent.hover(button);
    expect(await screen.findByRole('tooltip')).toHaveTextContent('canvas.resultStrip.split');
  });

  it('frames nothing when the split built nothing', async () => {
    splitNodeResults.mockReturnValue(undefined);
    const showSplitGroup = mount({ results: TWO, selectedResult: 0 });

    fireEvent.click(screen.getByTestId('node-result-split'));
    await Promise.resolve();

    expect(splitNodeResults).toHaveBeenCalledOnce();
    expect(showSplitGroup).not.toHaveBeenCalled();
  });
});
