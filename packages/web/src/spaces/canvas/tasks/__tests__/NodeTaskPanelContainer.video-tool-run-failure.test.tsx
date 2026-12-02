// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * inner#2048 execution design §12.2 and §12.3: a failed remove background, erase or expand run is one whole. Its output
 * node's task row names the tool and says one translated sentence for the task-row code the worker wrote, the new
 * `erase_rejected`, `erase_mismatch` and `expand_rejected` carrying the next step, and offers Clear alone. There is no
 * per-step or per-window failure block (`video-model-run-failure`) and no Retry, of the row or of failed items.
 *
 * This replaces the old `NodeTaskPanelContainer.erase-expand-failure.test`, which §12.2 keeps out. The request layer
 * (`apiGet`, `apiPost`) is mocked and answers the task list; translation is real.
 */

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen } from '@testing-library/react';
import { ReactFlow } from '@xyflow/react';
import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setLocale, t, type NodeTaskEntry } from '@breatic/shared';

const http = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn() }));
vi.mock('@web/data/api/request', async (importOriginal) => ({ ...(await importOriginal<Record<string, unknown>>()), apiGet: http.get, apiPost: http.post }));
vi.mock('@web/spaces/canvas/generate/model-catalog-query', () => ({ modelCatalogQuery: () => ({ queryKey: ['fixture-catalog'], queryFn: async () => ({ image: [], video: [], audio: [], tts: [], three_d: [] }) }) }));
vi.mock('@web/lib/toast', () => ({ toast: { error: vi.fn(), warning: vi.fn(), success: vi.fn(), info: vi.fn() } }));
vi.mock('@web/spaces/canvas/tasks/use-ticking-clock', () => ({ useTickingClock: () => 1_793_001_600_000 }));

import { TooltipProvider } from '@web/components/ui/tooltip';
import { CanvasContext } from '@web/spaces/canvas/canvas-context';
import { failureSentence } from '@web/spaces/canvas/failure-sentence';
import { NodeTaskPanelContainer } from '@web/spaces/canvas/tasks/NodeTaskPanelContainer';
import { canvasSessions } from '@web/stores/canvas-session';
import { resetRunOnceForTests, useTaskActionsInFlight } from '@web/stores/task-actions-in-flight';

const PROJECT = '10000000-0000-4000-8000-000000000001';
const SPACE = '20000000-0000-4000-8000-000000000001';
const OUTPUT = '30000000-0000-4000-8000-000000000002';
const RUN = '50000000-0000-4000-8000-000000000001';
type Nodes = React.ComponentProps<typeof NodeTaskPanelContainer>['nodes'];
let client: QueryClient;

/**
 * The output node's failed task row of one planned video run.
 * @param label - The tool id the run was started with.
 * @param errorMessage - The task-row code the worker wrote.
 * @returns The row.
 */
function row(label: string, errorMessage: string): NodeTaskEntry {
  return { id: '40000000-0000-4000-8000-000000000001', taskId: RUN, projectId: PROJECT, spaceId: SPACE, nodeId: OUTPUT, kind: 'generation', action: 'mini_tool', label, status: 'failed', startedByUserId: 'u-1',
    startedAt: '2026-11-27T00:00:00.000Z', settledAt: '2026-11-27T00:00:01.000Z', budgetMs: 7_200_000, errorMessage, nodeHistoryId: null, content: null, coverUrl: null, mediaWidth: null, mediaHeight: null, duration: null, mimeType: null, size: null };
}

/**
 * Answers the output node's task list with one failed row, and mounts its open failed-task list.
 * @param entry - The row.
 */
function mount(entry: NodeTaskEntry): void {
  http.get.mockImplementation(async (path: string): Promise<unknown> => {
    if (path === `/canvas/nodes/${OUTPUT}/tasks`) return { tasks: [entry] };
    throw new Error(`Unexpected GET ${path}`);
  });
  const nodes: Nodes = [{ id: OUTPUT, type: 'video', data: { handling: false, content: '', taskCounts: { running: 0, done: 0, failed: 1, expired: 0 } } }];
  render(<QueryClientProvider client={client}><TooltipProvider><CanvasContext.Provider value={{ projectId: PROJECT, spaceId: SPACE, readOnly: false, myRole: 'editor', caretProvider: null }}><ReactFlow nodes={nodes.map((n) => ({ id: n.id, position: { x: 0, y: 0 }, data: {} }))} edges={[]}>
    <NodeTaskPanelContainer nodes={nodes} projectId={PROJECT} spaceId={SPACE} readOnly={false} onRetry={vi.fn()} />
  </ReactFlow></CanvasContext.Provider></TooltipProvider></QueryClientProvider>);
}

beforeEach(() => {
  setLocale('en');
  vi.clearAllMocks(); useTaskActionsInFlight.setState({ inFlight: new Set() });
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  canvasSessions.of(SPACE).getState().openTaskPanel(OUTPUT, 'failed');
});
afterEach(() => { cleanup(); client.clear(); resetRunOnceForTests(); canvasSessions.of(SPACE).getState().closeActivePanel(); vi.restoreAllMocks(); });

describe('a failed remove background, erase or expand run on its output node (execution design §12.3)', () => {
  it.each([
    ['video.erase', 'erase_rejected'],
    ['video.erase', 'erase_mismatch'],
    ['video.expand', 'expand_rejected'],
    ['video.remove-bg', 'media_refused'],
    ['video.erase', 'internal'],
    ['video.expand', 'tool_failed'],
    ['video.remove-bg', 'over_cap'],
  ] as const)('a %s row written %s names the tool, says one translated sentence and offers Clear alone', async (label, code) => {
    mount(row(label, code));
    const line = await screen.findByTestId('node-task-row');
    const name = t(`canvas.miniTool.${label}.label`);
    expect(name).not.toBe(`canvas.miniTool.${label}.label`);
    expect(screen.getByTestId('task-kind')).toHaveTextContent(name);
    // The sentence the row draws for this code on a video node; a code `readTaskFailure` does not know comes back as stored.
    const sentence = failureSentence(code, t, 'video');
    expect(sentence).not.toBe(code);
    expect(sentence).not.toContain('canvas.task.failure');
    expect(sentence.trim()).not.toBe('');
    expect(line.textContent).toContain(sentence);
    expect(screen.getByRole('button', { name: t('canvas.task.action.clear') })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: t('canvas.task.action.retry') })).toBeNull();
    expect(screen.queryByTestId('video-model-run-failure')).toBeNull();
  });
});
