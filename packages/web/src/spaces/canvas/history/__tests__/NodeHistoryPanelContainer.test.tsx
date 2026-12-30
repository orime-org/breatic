// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import {
  onlineManager,
  QueryClient,
  QueryClientProvider,
} from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { ReactFlow } from '@xyflow/react';
import * as React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('@web/data/api/canvas', () => ({
  canvasApi: { listNodeHistory: vi.fn(), fetchLimits: vi.fn() },
}));
vi.mock('@web/lib/toast', () => ({
  toast: { error: vi.fn(), warning: vi.fn(), success: vi.fn(), info: vi.fn() },
}));
vi.mock('@web/i18n/use-translation', () => ({
  useTranslation: () => (key: string) => key,
}));

import { TooltipProvider } from '@web/components/ui/tooltip';
import { writePlainTextIntoBody } from '@breatic/shared/canvas/text-body';
import type * as Y from 'yjs';

import { canvasApi, type NodeHistoryEntry } from '@web/data/api/canvas';
import { addNode, getTextBody } from '@web/data/yjs/canvas-space';
import { _resetForTests } from '@web/data/yjs/manager';
import { toast } from '@web/lib/toast';
import { NodeHistoryPanelContainer } from '@web/spaces/canvas/history/NodeHistoryPanelContainer';
import { canvasSessions } from '@web/stores/canvas-session';

const PID = 'p';
const SID = 's';

// Minimal host-node view: the container only reads `type` + `data.content`.
const NODES = [
  { id: 'target', type: 'image', data: { content: 'x.png' } },
] as unknown as React.ComponentProps<
  typeof NodeHistoryPanelContainer
>['nodes'];

/**
 * Mount the container in a REAL ReactFlow (NodeToolbar renders its children only
 * when the host node exists in the flow) + a QueryClientProvider.
 * @param nodes - The canvas's nodes as the container reads them.
 * @param client - The page's query cache.
 * @returns The render result.
 */
function mount(
  nodes = NODES,
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } }),
): ReturnType<typeof render> {
  return render(
    <QueryClientProvider client={client}>
      <TooltipProvider>
        <ReactFlow
          nodes={[{ id: 'target', position: { x: 0, y: 0 }, data: {} }]}
          edges={[]}
        >
          <NodeHistoryPanelContainer
            nodes={nodes}
            projectId='p'
            spaceId='s'
            onRestore={vi.fn()}
          />
        </ReactFlow>
      </TooltipProvider>
    </QueryClientProvider>,
  );
}

/**
 * Builds a success generation entry fixture.
 * @param id - Entry id.
 * @returns A {@link NodeHistoryEntry}.
 */
function entry(id: string): NodeHistoryEntry {
  return {
    id,
    operatorName: null,
    entryType: 'generation',
    status: 'success',
    content: `${id}.png`,
    thumbnailUrl: null,
    errorMessage: null,
    metadata: {},
    mediaWidth: null,
    mediaHeight: null,
    duration: null,
    mimeType: null,
    size: null,
    createdAt: '2026-07-21T00:00:00.000Z',
  };
}

// inner#2467: a node left with one picture of a set needs the way back to the others.
describe('NodeHistoryPanelContainer — the row of a set', () => {
  it.each([
    { holds: 'holds the set', results: true, restores: 0 },
    { holds: 'holds one of its pictures alone', results: false, restores: 1 },
  ])('offers $restores restore(s) while the node $holds', async ({ results, restores }) => {
    const cells = ['a.png', 'b.png'].map((content) => ({
      status: 'done', result: { content, width: 1, height: 1, mimeType: 'image/png', size: 1 },
    }));
    vi.mocked(canvasApi.fetchLimits).mockResolvedValue({ nodeHistoryPageSize: 20 } as never);
    vi.mocked(canvasApi.listNodeHistory).mockResolvedValue({
      entries: [{ ...entry('a'), metadata: { results: cells } }], total: 1,
    } as never);
    canvasSessions.of('').setState({ panelHostId: null, panelKind: null, pickSession: null });
    mount([{ id: 'target', type: 'image', data: { content: 'a.png', ...(results && { results: cells }) } }] as never);
    act(() => {
      canvasSessions.of('').getState().openHistoryPanel('target');
    });

    expect(await screen.findAllByTestId('node-history-row')).toHaveLength(1);
    expect(screen.queryAllByTestId('node-history-restore')).toHaveLength(restores);
  });
});

describe('NodeHistoryPanelContainer loading UX — C hybrid (#1812, user 2026-07-22)', () => {
  beforeEach(() => {
    onlineManager.setOnline(true); // each test starts online (the paused test flips it)
    vi.clearAllMocks(); // reset call history between tests (mocks are module-level)
    vi.mocked(canvasApi.fetchLimits).mockResolvedValue({
      nodeHistoryPageSize: 20,
    } as never);
    vi.mocked(toast.error).mockReturnValue('t');
    canvasSessions.of('').setState({
      panelHostId: null,
      panelKind: null,
      pickSession: null,
    });
  });

  it('stays hidden during the grace window, then shows a skeleton while the first page keeps loading', async () => {
    // A never-resolving fetch keeps the query pending (isPending).
    vi.mocked(canvasApi.listNodeHistory).mockReturnValue(
      new Promise<never>(() => {}),
    );
    mount();
    act(() => {
      canvasSessions.of('').getState().openHistoryPanel('target');
    });
    // Grace window: synchronously after opening (t≈0, well under
    // SKELETON_DELAY_MS) nothing renders — no panel, no skeleton — so a fast
    // load never flashes a skeleton. Asserted with no wall-clock margin so a
    // loaded CI runner can't race the 250ms timer (Gate-2).
    expect(screen.queryByTestId('node-history-loading')).not.toBeInTheDocument();
    expect(screen.queryByTestId('node-history-close')).not.toBeInTheDocument();
    // Still loading past the delay → the panel appears with a skeleton (slow
    // load gets feedback instead of an unresponsive dead click).
    await waitFor(() => {
      expect(screen.getByTestId('node-history-loading')).toBeInTheDocument();
    });
    expect(screen.getByTestId('node-history-close')).toBeInTheDocument();
    // a11y: the skeleton announces a busy/status region (Gate-2).
    expect(screen.getByTestId('node-history-loading')).toHaveAttribute(
      'role',
      'status',
    );
  });

  it('never shows a false empty while the first fetch is PAUSED (offline) — skeleton after the delay, real result once online (Gate-2)', async () => {
    onlineManager.setOnline(false);
    // The mock would resolve, but offline PAUSES the fetch → status='pending'
    // (isPending true, isLoading FALSE), data undefined. The empty state must
    // NEVER show while paused — a paused first fetch shows the skeleton, not a
    // false "No history yet".
    vi.mocked(canvasApi.listNodeHistory).mockResolvedValue({
      entries: [],
      total: 0,
    });
    mount();
    act(() => {
      canvasSessions.of('').getState().openHistoryPanel('target');
    });
    // Past the delay: a paused first fetch shows a skeleton, never the empty.
    await waitFor(() => {
      expect(screen.getByTestId('node-history-loading')).toBeInTheDocument();
    });
    expect(screen.queryByTestId('node-history-empty')).not.toBeInTheDocument();
    // Reconnect → the paused fetch resumes → the real (empty) result renders,
    // proving the pause (not a broken mount) drove the skeleton above.
    act(() => {
      onlineManager.setOnline(true);
    });
    await waitFor(() => {
      expect(screen.getByTestId('node-history-empty')).toBeInTheDocument();
    });
    expect(screen.queryByTestId('node-history-loading')).not.toBeInTheDocument();
  });

  it('shows an in-panel error + retry on a first-page load error — NO toast, NO close (C hybrid)', async () => {
    vi.mocked(canvasApi.listNodeHistory).mockRejectedValue(new Error('boom'));
    mount();
    act(() => {
      canvasSessions.of('').getState().openHistoryPanel('target');
    });
    // The panel opens and shows the error in-panel with a retry button.
    await waitFor(() => {
      expect(screen.getByTestId('node-history-error')).toBeInTheDocument();
    });
    expect(screen.getByTestId('node-history-retry')).toBeInTheDocument();
    // a11y: the error is announced (role=alert), not silent (Gate-2).
    expect(screen.getByTestId('node-history-error')).toHaveAttribute(
      'role',
      'alert',
    );
    // Reverted from the toast+close behaviour: no toast, panel stays open.
    expect(toast.error).not.toHaveBeenCalled();
    expect(screen.getByTestId('node-history-close')).toBeInTheDocument();
    expect(canvasSessions.of('').getState().panelKind).toBe('history');
  });

  it('refetches when the in-panel retry button is clicked', async () => {
    // First call rejects (error state), the retry click triggers a 2nd call
    // that resolves with rows.
    vi.mocked(canvasApi.listNodeHistory)
      .mockRejectedValueOnce(new Error('boom'))
      .mockResolvedValue({ entries: [entry('a')], total: 1 });
    mount();
    act(() => {
      canvasSessions.of('').getState().openHistoryPanel('target');
    });
    await waitFor(() => {
      expect(screen.getByTestId('node-history-retry')).toBeInTheDocument();
    });
    fireEvent.click(screen.getByTestId('node-history-retry'));
    await waitFor(() => {
      expect(canvasApi.listNodeHistory).toHaveBeenCalledTimes(2);
    });
    // The successful retry replaces the error with the rows.
    await waitFor(() => {
      expect(screen.getByTestId('node-history-row')).toBeInTheDocument();
    });
    expect(screen.queryByTestId('node-history-error')).not.toBeInTheDocument();
  });

  it('renders the rows with NO skeleton flash when the first page loads fast', async () => {
    vi.mocked(canvasApi.listNodeHistory).mockResolvedValue({
      entries: [entry('a'), entry('b')],
      total: 2,
    });
    mount();
    act(() => {
      canvasSessions.of('').getState().openHistoryPanel('target');
    });
    await waitFor(() => {
      expect(screen.getByTestId('node-history-close')).toBeInTheDocument();
    });
    expect(screen.getAllByTestId('node-history-row')).toHaveLength(2);
    // A load that beats the delay never shows the skeleton.
    expect(screen.queryByTestId('node-history-loading')).not.toBeInTheDocument();
    expect(screen.queryByTestId('node-history-error')).not.toBeInTheDocument();
    expect(toast.error).not.toHaveBeenCalled();
  });

  it('renders the empty state when the first page resolves with 0 rows', async () => {
    vi.mocked(canvasApi.listNodeHistory).mockResolvedValue({
      entries: [],
      total: 0,
    });
    mount();
    act(() => {
      canvasSessions.of('').getState().openHistoryPanel('target');
    });
    await waitFor(() => {
      expect(screen.getByTestId('node-history-empty')).toBeInTheDocument();
    });
  });

  it('shows a skeleton IMMEDIATELY on a user retry — no grace vanish (#1812 B)', async () => {
    // First fetch errors; the retry's fetch never resolves → the retry stays
    // loading. query-core 5.96 resets a NO-DATA errored query to
    // status='pending' on refetch (query.js reducer: `data === undefined →
    // { error: null, status: 'pending' }`), so the retry re-enters the loading
    // path. `retryRequested` makes it show the skeleton at once (B), instead of
    // the panel vanishing for the 250ms grace window (A).
    vi.mocked(canvasApi.listNodeHistory)
      .mockRejectedValueOnce(new Error('boom'))
      .mockReturnValue(new Promise<never>(() => {}));
    mount();
    act(() => {
      canvasSessions.of('').getState().openHistoryPanel('target');
    });
    await waitFor(() => {
      expect(screen.getByTestId('node-history-retry')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByTestId('node-history-retry'));

    // Flush the refetch's state propagation (isPending → true) via act, with NO
    // wall-clock elapsed — the 250ms grace timer therefore cannot have fired, so
    // a skeleton here is purely from `retryRequested` (B), deterministically
    // (not a timer race — Gate-2 r2). Under the grace-only path (A) the panel
    // would still be null here — this distinguishes B from A without the clock.
    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.getByTestId('node-history-loading')).toBeInTheDocument();
    expect(screen.queryByTestId('node-history-error')).not.toBeInTheDocument();
  });

  it('gives a fresh grace window when the panel switches to another still-loading node (#1812 Gate-2)', async () => {
    // Both nodes never resolve → both stay pending (isPending true throughout).
    vi.mocked(canvasApi.listNodeHistory).mockReturnValue(
      new Promise<never>(() => {}),
    );
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const twoNodes = [
      { id: 'A', type: 'image', data: { content: 'a.png' } },
      { id: 'B', type: 'image', data: { content: 'b.png' } },
    ] as unknown as React.ComponentProps<
      typeof NodeHistoryPanelContainer
    >['nodes'];
    render(
      <QueryClientProvider client={client}>
        <TooltipProvider>
          <ReactFlow
            nodes={[
              { id: 'A', position: { x: 0, y: 0 }, data: {} },
              { id: 'B', position: { x: 0, y: 0 }, data: {} },
            ]}
            edges={[]}
          >
            <NodeHistoryPanelContainer
              nodes={twoNodes}
              projectId='p'
              spaceId='s'
              onRestore={vi.fn()}
            />
          </ReactFlow>
        </TooltipProvider>
      </QueryClientProvider>,
    );
    // Open node A → still loading past the delay → skeleton shows (elapsed=true).
    act(() => {
      canvasSessions.of('').getState().openHistoryPanel('A');
    });
    await waitFor(() => {
      expect(screen.getByTestId('node-history-loading')).toBeInTheDocument();
    });
    // Switch the panel to node B (also still loading). `key={host}` remounts the
    // open panel → a FRESH grace window → the skeleton must NOT persist
    // immediately (B does not inherit A's elapsed skeleton).
    act(() => {
      canvasSessions.of('').getState().openHistoryPanel('B');
    });
    expect(screen.queryByTestId('node-history-loading')).not.toBeInTheDocument();
    // ...and once B's own grace elapses, its skeleton appears.
    await waitFor(() => {
      expect(screen.getByTestId('node-history-loading')).toBeInTheDocument();
    });
  });

  it('keeps the panel open with stale rows when a REFETCH fails after data loaded (Gate-2 invariant)', async () => {
    // First page resolves (panel shows), then a later refetch REJECTS. Because
    // the container gates the error state on isLoadingError (= isError &&
    // !hasData = false once data exists), NOT isError, the panel must STAY.
    vi.mocked(canvasApi.listNodeHistory)
      .mockResolvedValueOnce({ entries: [entry('a')], total: 1 })
      .mockRejectedValue(new Error('refetch boom'));
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const tree = (done: number): React.JSX.Element => (
      <QueryClientProvider client={client}>
        <TooltipProvider>
          <ReactFlow
            nodes={[{ id: 'target', position: { x: 0, y: 0 }, data: {} }]}
            edges={[]}
          >
            <NodeHistoryPanelContainer
              nodes={
                [
                  {
                    id: 'target',
                    type: 'image',
                    data: {
                      content: 'a.png',
                      taskCounts: { running: 0, done, failed: 0, expired: 0 },
                    },
                  },
                ] as unknown as React.ComponentProps<
                  typeof NodeHistoryPanelContainer
                >['nodes']
              }
              projectId='p'
              spaceId='s'
              onRestore={vi.fn()}
            />
          </ReactFlow>
        </TooltipProvider>
      </QueryClientProvider>
    );
    const { rerender } = render(tree(0));
    act(() => {
      canvasSessions.of('').getState().openHistoryPanel('target');
    });
    await waitFor(() =>
      expect(screen.getByTestId('node-history-close')).toBeInTheDocument(),
    );
    // A run on this node reaches its end → the edge-triggered effect
    // invalidates → refetch → the 2nd mock REJECTS.
    rerender(tree(1));
    await waitFor(() =>
      expect(canvasApi.listNodeHistory).toHaveBeenCalledTimes(2),
    );
    // The panel stays open with its stale rows; no error state, no toast.
    expect(screen.getByTestId('node-history-close')).toBeInTheDocument();
    expect(screen.queryByTestId('node-history-error')).not.toBeInTheDocument();
    expect(toast.error).not.toHaveBeenCalled();
    expect(canvasSessions.of('').getState().panelKind).toBe('history');
  });
});

describe('what makes the panel ask the server again (#2175)', () => {
  beforeEach(() => {
    onlineManager.setOnline(true);
    vi.clearAllMocks();
    vi.mocked(canvasApi.fetchLimits).mockResolvedValue({
      nodeHistoryPageSize: 20,
    } as never);
    _resetForTests();
    canvasSessions.of('').setState({
      panelHostId: null,
      panelKind: null,
      pickSession: null,
    });
  });

  // The refetch exists because a finished run lands silently: the content the
  // node shows becomes something no loaded row holds, and that is the only
  // announcement there is. A text node's words are not that — the user
  // types them — so reading a keystroke as a landed result would put a
  // request on the wire for every letter.
  // A run that finishes while the panel is open puts a row at the top of a
  // list already on screen. Nothing else announces it — the rows are one
  // fetch — so the node's settled-task count is what the list watches.
  it('asks again when a run on this node reaches its end', async () => {
    vi.mocked(canvasApi.listNodeHistory).mockResolvedValue({
      entries: [entry('a')],
      total: 1,
    });
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const tree = (done: number): React.JSX.Element => (
      <QueryClientProvider client={client}>
        <TooltipProvider>
          <ReactFlow
            nodes={[{ id: 'target', position: { x: 0, y: 0 }, data: {} }]}
            edges={[]}
          >
            <NodeHistoryPanelContainer
              nodes={
                [
                  {
                    id: 'target',
                    type: 'image',
                    data: {
                      content: 'x.png',
                      taskCounts: { running: 1 - done, done, failed: 0, expired: 0 },
                    },
                  },
                ] as unknown as React.ComponentProps<
                  typeof NodeHistoryPanelContainer
                >['nodes']
              }
              projectId={PID}
              spaceId={SID}
              onRestore={vi.fn()}
            />
          </ReactFlow>
        </TooltipProvider>
      </QueryClientProvider>
    );
    const { rerender } = render(tree(0));
    act(() => {
      canvasSessions.of('').getState().openHistoryPanel('target');
    });
    await waitFor(() =>
      expect(screen.getByTestId('node-history-close')).toBeInTheDocument(),
    );
    const afterOpen = vi.mocked(canvasApi.listNodeHistory).mock.calls.length;

    rerender(tree(1));

    await waitFor(() =>
      expect(
        vi.mocked(canvasApi.listNodeHistory).mock.calls.length,
      ).toBeGreaterThan(afterOpen),
    );
  });

  it('does not ask again because the user typed into a text node', async () => {
    vi.mocked(canvasApi.listNodeHistory).mockResolvedValue({
      entries: [entry('a')],
      total: 1,
    });
    addNode(PID, SID, {
      id: 'target',
      type: 'text',
      position: { x: 0, y: 0 },
      data: {
        name: 'N',
        createdAt: 1000,
        createdBy: 'u1',
        locked: false,
        attachments: [],
      },
    });
    const body = getTextBody(PID, SID, 'target') as Y.XmlFragment;
    writePlainTextIntoBody(body, 'A re');

    render(
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        <TooltipProvider>
          <ReactFlow
            nodes={[{ id: 'target', position: { x: 0, y: 0 }, data: {} }]}
            edges={[]}
          >
            <NodeHistoryPanelContainer
              nodes={
                [
                  { id: 'target', type: 'text', data: {} },
                ] as unknown as React.ComponentProps<
                  typeof NodeHistoryPanelContainer
                >['nodes']
              }
              projectId={PID}
              spaceId={SID}
              onRestore={vi.fn()}
            />
          </ReactFlow>
        </TooltipProvider>
      </QueryClientProvider>,
    );
    act(() => {
      canvasSessions.of('').getState().openHistoryPanel('target');
    });
    await waitFor(() =>
      expect(screen.getByTestId('node-history-close')).toBeInTheDocument(),
    );
    const afterOpen = vi.mocked(canvasApi.listNodeHistory).mock.calls.length;

    // Four more letters, each a separate edit the panel sees live.
    for (const words of ['A red', 'A red ', 'A red b', 'A red bi']) {
      act(() => {
        writePlainTextIntoBody(body, words);
      });
      await waitFor(() =>
        expect(screen.getByTestId('node-history-close')).toBeInTheDocument(),
      );
    }

    expect(vi.mocked(canvasApi.listNodeHistory).mock.calls.length).toBe(
      afterOpen,
    );
  });
});

// inner#888 §7.7: a late result lives only in the node's history, and the
// task row's View opens that history at it. History pages twenty at a time,
// newest first, so the entry may sit on a page that has not loaded.
describe('NodeHistoryPanelContainer focus from a task row’s View', () => {
  beforeEach(() => {
    onlineManager.setOnline(true);
    vi.clearAllMocks();
    vi.mocked(canvasApi.fetchLimits).mockResolvedValue({
      nodeHistoryPageSize: 2,
    } as never);
    canvasSessions.of('').setState({
      panelHostId: null,
      panelKind: null,
      pickSession: null,
    });
  });

  it('loads page after page until the focused entry appears, then marks it', async () => {
    vi.mocked(canvasApi.listNodeHistory)
      .mockResolvedValueOnce({ entries: [entry('a'), entry('b')], total: 5 })
      .mockResolvedValueOnce({ entries: [entry('c'), entry('late')], total: 5 })
      .mockResolvedValueOnce({ entries: [entry('e')], total: 5 });
    mount();
    act(() => {
      canvasSessions.of('').getState().openHistoryPanel('target', 'late');
    });

    await waitFor(() => {
      const focused = screen
        .getAllByTestId('node-history-row')
        .filter((row) => row.dataset.focused === 'true');
      expect(focused).toHaveLength(1);
      expect(focused[0]?.dataset.entryId).toBe('late');
    });
    // Found on the second page; the third is never asked for.
    expect(vi.mocked(canvasApi.listNodeHistory)).toHaveBeenCalledTimes(2);
  });

  it('stops at the last page and marks nothing when the entry is not there', async () => {
    vi.mocked(canvasApi.listNodeHistory)
      .mockResolvedValueOnce({ entries: [entry('a'), entry('b')], total: 3 })
      .mockResolvedValueOnce({ entries: [entry('c')], total: 3 });
    mount();
    act(() => {
      canvasSessions.of('').getState().openHistoryPanel('target', 'gone');
    });

    await waitFor(() => {
      expect(screen.getAllByTestId('node-history-row')).toHaveLength(3);
    });
    expect(
      screen
        .getAllByTestId('node-history-row')
        .some((row) => row.dataset.focused === 'true'),
    ).toBe(false);
    expect(vi.mocked(canvasApi.listNodeHistory)).toHaveBeenCalledTimes(2);
  });

  // inner#1045: the page asked for here used to cancel the re-read a finished run had started.
  it.each([
    { asks: 'the end of the list in view', focus: undefined },
    { asks: 'a focused entry on a later page', focus: 'late' },
  ])('lets a re-read end before $asks loads the next page, so a new entry is not lost', async ({ focus }) => {
    vi.stubGlobal('IntersectionObserver', class {
      constructor(private readonly report: (entries: { isIntersecting: boolean }[]) => void) {}
      observe(): void { queueMicrotask(() => this.report([{ isIntersecting: true }])); }
      disconnect(): void {}
    });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const reads: { offset: number | undefined; answer: (ids: string[], total: number) => void }[] = [];
    // The case above leaves a page it never asked for.
    vi.mocked(canvasApi.listNodeHistory).mockReset().mockImplementation((_node, _project, options) => new Promise((resolve) => {
      reads.push({ offset: options?.offset, answer: (ids, total) => resolve({ entries: ids.map(entry), total } as never) });
    }));
    mount(NODES, client);
    act(() => {
      canvasSessions.of('').getState().openHistoryPanel('target', focus);
    });
    await waitFor(() => expect(reads).toHaveLength(1));
    act(() => reads[0]!.answer(['b', 'c'], 3));
    await waitFor(() => expect(reads).toHaveLength(2));

    act(() => { void client.invalidateQueries({ queryKey: ['node-history'] }); });
    await waitFor(() => expect(reads.length).toBeGreaterThan(2));
    act(() => reads[2]!.answer(['new', 'b'], 4));
    await waitFor(() => expect(reads.length).toBeGreaterThan(3));
    act(() => reads.at(-1)!.answer(['c', 'late'], 4));
    await waitFor(() =>
      expect(screen.getAllByTestId('node-history-row').map((row) => row.dataset.entryId)).toEqual(['new', 'b', 'c', 'late']),
    );
  });

  it.each([
    { asks: 'the end of the list in view', focus: undefined, inView: true },
    { asks: 'a focused entry on a later page', focus: 'late', inView: false },
  ])('asks once for a page that does not arrive with $asks, says so, and asks again on the button', async ({ focus, inView }) => {
    vi.stubGlobal('IntersectionObserver', class {
      constructor(private readonly report: (entries: { isIntersecting: boolean }[]) => void) {}
      observe(): void { queueMicrotask(() => this.report([{ isIntersecting: inView }])); }
      disconnect(): void {}
    });
    vi.mocked(canvasApi.listNodeHistory).mockReset()
      .mockResolvedValueOnce({ entries: [entry('a')], total: 2 } as never)
      // Fails after a while, as a request does: only then does the list see the read begin and end.
      .mockImplementation(() => new Promise((_, reject) => { setTimeout(() => reject(new Error('down')), 5); }));
    mount();
    act(() => {
      canvasSessions.of('').getState().openHistoryPanel('target', focus);
    });
    const failed = await screen.findByTestId('node-history-page-error');
    await act(() => new Promise((resolve) => { setTimeout(resolve, 100); }));
    expect(vi.mocked(canvasApi.listNodeHistory)).toHaveBeenCalledTimes(2);
    vi.mocked(canvasApi.listNodeHistory).mockResolvedValue({ entries: [entry('late')], total: 2 } as never);
    fireEvent.click(within(failed).getByRole('button'));
    await waitFor(() => expect(screen.getAllByTestId('node-history-row')).toHaveLength(2));
    expect(screen.queryByTestId('node-history-page-error')).toBeNull();
  });
});
