// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The count on the real image panel (inner#2037, design 2.1): the pill shows
 * the held number, and picking a count from its list writes `data.outputCount` on the node, as a param pick writes
 * `paramsByModel` (`setNodeParams`), and a run sends the node's count as the
 * top-level `output_count` of `POST /canvas/tasks`, beside `task_type` and
 * `node_ids`. A count of 1 sends 1 or nothing.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ReactFlow } from '@xyflow/react';
import type { ModelCatalog, ModelEntry, TaskCreateInput } from '@breatic/shared';
import { Activity, type ReactNode } from 'react';

vi.mock('sonner', () => ({
  toast: { error: vi.fn(), success: vi.fn(), warning: vi.fn(), info: vi.fn() },
}));
vi.mock('@web/components/ui/tooltip', () => ({
  Tooltip: ({ children }: { children?: ReactNode }) => children,
  TooltipTrigger: ({ children }: { children?: ReactNode }) => children,
  TooltipContent: () => null,
  TooltipProvider: ({ children }: { children?: ReactNode }) => children,
}));
vi.mock('@web/data/yjs/use-socket', () => ({
  useSocket: vi.fn(() => ({ provider: null, synced: false, status: 'connecting', authFailedReason: null })),
}));

import { GeneratePanelContainer } from '@web/spaces/canvas/generate/GeneratePanelContainer';
import { buildGenerateTaskPayload } from '@web/spaces/canvas/generate/task-payload';
import { buildVideoTaskPayload } from '@web/spaces/canvas/generate/video-task-payload';
import { CanvasContext, type CanvasContextValue } from '@web/spaces/canvas/canvas-context';
import { canvasApi, modelsApi } from '@web/data/api';
import { addNode, nodeDataMap } from '@web/data/yjs/canvas-space';
import { _resetForTests, docName, getDoc } from '@web/data/yjs/manager';
import { canvasSessions } from '@web/stores/canvas-session';

/** A model that takes no prompt, so a run needs nothing typed. */
const MODEL: ModelEntry = {
  name: 'nano-banana',
  display_name: 'Nano Banana',
  modality: 'image',
  mode: 't2i',
  description: '',
  guide: '',
  tier: 'recommended',
  generation_time: 10,
  takes_prompt: false,
  params: { aspect_ratio: { description: '', values: ['1:1', '16:9'], default: '1:1' } },
  availability: { upstreams: [{ upstream: 'wavespeed', weight: 1, configured: false, envVar: 'WAVESPEED_API_KEY' }] },
  pricing_rules: undefined,
};

const CATALOG: ModelCatalog = { image: [MODEL], video: [], audio: [], tts: [], three_d: [], total: 1, credit_multiplier: 1 };

const CANVAS: CanvasContextValue = { projectId: 'p', spaceId: 's', readOnly: false, myRole: 'editor', caretProvider: null };

/**
 * Seed the target image node and open its panel under a real ReactFlow.
 * @param data - The node's data beyond the required fields.
 */
function mountOn(data: Record<string, unknown>): void {
  addNode('p', 's', {
    id: 'target',
    type: 'image',
    position: { x: 0, y: 0 },
    data: { name: 'I', createdAt: 1000, createdBy: 'u1', locked: false, attachments: [], ...data },
  } as Parameters<typeof addNode>[2]);
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <Activity mode='visible'>
        <ReactFlow nodes={[{ id: 'target', position: { x: 0, y: 0 }, data: {} }]} edges={[]}>
          <CanvasContext.Provider value={CANVAS}>
            <GeneratePanelContainer
              projectId='p'
              spaceId='s'
              // The panel reads the held count from the nodes ReactFlow is given, as the canvas feeds them from the document.
              nodes={[{ id: 'target', type: 'image', data: { handling: false, ...data } }] as never}
              edges={[]}
              getLastWriteWasLocal={() => true}
              placeTemplate={() => ({ nodeIds: [], rects: [] })}
            />
          </CanvasContext.Provider>
        </ReactFlow>
      </Activity>
    </QueryClientProvider>,
  );
  act(() => {
    canvasSessions.of('s').getState().openGeneratePanel('target', 'image');
  });
}

/**
 * Press Run once the model resolves, and return the body sent.
 * @returns The request body.
 */
async function runAndReadBody(): Promise<TaskCreateInput> {
  const createSpy = vi.spyOn(canvasApi, 'createTask').mockResolvedValue({ id: 'task-1' } as Awaited<ReturnType<typeof canvasApi.createTask>>);
  const button = await screen.findByTestId('generate-execute');
  await waitFor(() => expect((button as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(button);
  await waitFor(() => expect(createSpy).toHaveBeenCalledTimes(1));
  return createSpy.mock.calls[0]![0];
}

beforeEach(() => {
  _resetForTests();
  vi.restoreAllMocks();
  vi.spyOn(modelsApi, 'list').mockResolvedValue(CATALOG);
  canvasSessions.of('s').setState({ panelHostId: null, panelKind: null, pickSession: null });
});

describe('the image panel writes the count on the node', () => {
  it('stores the picked count in data.outputCount', async () => {
    mountOn({});
    fireEvent.click(await screen.findByTestId('generate-output-count'));
    fireEvent.click(await screen.findByTestId('generate-output-count-4'));
    expect(nodeDataMap(getDoc(docName.canvasSpace('p', 's')), 'target')?.get('outputCount')).toBe(4);
  });

  it('leaves the node alone when the held count is picked', async () => {
    mountOn({ outputCount: 2 });
    expect(await screen.findByTestId('generate-output-count')).toHaveTextContent(/^2$/);
    fireEvent.click(screen.getByTestId('generate-output-count'));
    const map = nodeDataMap(getDoc(docName.canvasSpace('p', 's')), 'target');
    const writes = vi.fn();
    map?.observe(writes);
    fireEvent.click(await screen.findByTestId('generate-output-count-2'));
    expect(writes).not.toHaveBeenCalled();
    expect(map?.get('outputCount')).toBe(2);
  });
});

describe('a run sends the node count as output_count', () => {
  it('sends output_count 4 from a node holding 4', async () => {
    mountOn({ outputCount: 4 });
    const body = await runAndReadBody();
    expect((body as Record<string, unknown>).output_count).toBe(4);
    expect((body.params as Record<string, unknown>).output_count).toBeUndefined();
  });

  it('sends 1 or nothing from a node holding 1, and still shows the count control', async () => {
    mountOn({ outputCount: 1 });
    expect(await screen.findByTestId('generate-output-count')).toHaveTextContent(/^1$/);
    const body = await runAndReadBody();
    expect([undefined, 1]).toContain((body as Record<string, unknown>).output_count);
  });
});

describe('the payload builders put the count at the top level', () => {
  it('carries output_count on the image and video bodies', () => {
    const image = buildGenerateTaskPayload({
      generation: { mode: 't2i', declared: {} },
      nodeId: 'n', projectId: 'p', spaceId: 's', model: 'nano-banana', params: {}, promptText: 'x', poolParams: {},
      outputCount: 2,
    } as never);
    const video = buildVideoTaskPayload({
      generation: { mode: 't2v', declared: {} },
      nodeId: 'n', projectId: 'p', spaceId: 's', model: 'veo-3.1', params: {}, promptText: 'x',
      slots: [], slotUrls: {}, poolParams: {}, storyboardParams: {},
      outputCount: 4,
    } as never);
    expect(image).toMatchObject({ task_type: 'image', output_count: 2 });
    expect(video).toMatchObject({ task_type: 'video', output_count: 4 });
  });
});
