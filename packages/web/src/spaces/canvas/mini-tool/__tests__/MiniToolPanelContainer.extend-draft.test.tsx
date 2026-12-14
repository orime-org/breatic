// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The draft switch of the Extend tool (inner#2410, acceptance 12, design 5.4).
 *
 * `video.extend` runs Seedance 2.5 extend; its panel shows the model's `draft` switch under the same rule as the
 * generation panel (a run on our gateway, the payer's key not running the model), holds the resolution at 480p while
 * it is on (the model's `draft_480p` force) and asks the estimate for 480p.
 */

import * as React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ReactFlow } from '@xyflow/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as CreditEstimateModule from '@web/spaces/canvas/generate/use-credit-estimate';

vi.mock('@web/lib/toast', () => ({
  toast: { error: vi.fn(), warning: vi.fn(), success: vi.fn(), info: vi.fn() },
}));

// Every estimate the panel asks for: the model it asks about and the input; the real hook still runs.
const estimated = vi.hoisted(() => [] as { model: string | undefined; params: Record<string, unknown> }[]);
vi.mock('@web/spaces/canvas/generate/use-credit-estimate', async (importOriginal) => {
  const real = await importOriginal<typeof CreditEstimateModule>();
  return {
    ...real,
    useRunCheck: (...args: Parameters<typeof real.useRunCheck>) => {
      estimated.push({ model: args[0]?.name, params: (args[1] as { params: Record<string, unknown> }).params });
      return real.useRunCheck(...args);
    },
  };
});

import type { ModelCatalog, ModelEntry } from '@breatic/shared';

import { TooltipProvider } from '@web/components/ui/tooltip';
import { modelsApi } from '@web/data/api';
import { byokApi, type KeyPlan } from '@web/data/api/byok';
import type { CanvasNodeView } from '@web/data/yjs/canvas-space';
import { modelCatalogQuery } from '@web/data/model-catalog-query';
import { CanvasContext } from '@web/spaces/canvas/canvas-context';
import { MiniToolPanelContainer } from '@web/spaces/canvas/mini-tool/MiniToolPanelContainer';
import { canvasSessions } from '@web/stores/canvas-session';

const GATEWAY = { upstreams: [{ upstream: 'orime', weight: 0, configured: true, envVar: 'ORIME_API_KEY' }], exclusive: 'orime' };
const DIRECT = { upstreams: [{ upstream: 'wavespeed', weight: 1, configured: true, envVar: 'WAVESPEED_API_KEY' }] };
const SOURCE = 'https://assets.example.test/source.mp4';

/** Seedance 2.5 extend as the catalog serves it with the draft switch (design 5.2). */
const EXTEND = {
  name: 'seedance-2.5-video-extend',
  display_name: 'Seedance 2.5 Extend',
  modality: 'video',
  mode: ['extend'],
  description: '',
  guide: '',
  tier: 'internal',
  generation_time: 600,
  takes_prompt: true,
  params: {
    video: { description: '', default: null, accepts: 'video', fill: 'tool' },
    resolution: { description: '', values: ['480p', '720p', '1080p', '4k'], default: '720p', value_labels: { '4k': '4K' }, fill: 'tool' },
    duration: { description: '', values: [4, 8], default: 8, fill: 'tool' },
    generate_audio: { description: '', values: [true, false], default: true, fill: 'tool' },
    draft: { description: '', label: 'Draft', values: [true, false], default: false, fill: 'tool' },
  },
  forces: [{ id: 'draft_480p', when: { flag_on: 'draft' }, set: { resolution: '480p' }, lock: true }],
  availability: GATEWAY,
  pricing_rules: undefined,
} as unknown as ModelEntry;

/**
 * A key plan.
 * @param over - What it says besides.
 * @returns It.
 */
function plan(over: Partial<KeyPlan> = {}): KeyPlan {
  return { payer: 'self', payerUserId: 'u1', llm: { usesAccountKey: false }, relaxedModeration: false, models: {}, upstreamNames: {}, ...over };
}

const NODES: CanvasNodeView[] = [
  { id: 'src', type: 'video', position: { x: 0, y: 0 }, data: { handling: false, content: SOURCE, width: 1280, height: 720, duration: 5 } } as unknown as CanvasNodeView,
];

/**
 * Opens the Extend panel on the source with these params, under this catalog entry and key plan.
 * @param params - The tool's draft params.
 * @param entry - The extend model as served.
 * @param keyPlan - The Project's key plan.
 * @param onRun - The run handler.
 */
async function openExtend(params: Record<string, unknown>, entry: ModelEntry = EXTEND, keyPlan: KeyPlan = plan(), onRun = vi.fn((..._args: unknown[]) => Promise.resolve())): Promise<void> {
  const served = { image: [], video: [entry], audio: [], tts: [], three_d: [], total: 1, credit_multiplier: 1, draft_valid_days: 14 } as unknown as ModelCatalog;
  vi.spyOn(modelsApi, 'list').mockResolvedValue(served);
  const asked = vi.spyOn(byokApi, 'keyPlan').mockResolvedValue(keyPlan);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(modelCatalogQuery().queryKey, served);
  canvasSessions.of('s').getState().openMiniTool('src', 'video.extend', { sourceContent: SOURCE, params });
  render(
    <QueryClientProvider client={client}>
      <TooltipProvider>
        <CanvasContext.Provider value={{ projectId: 'p', spaceId: 's', readOnly: false, myRole: 'editor', caretProvider: null }}>
          <ReactFlow nodes={[{ id: 'src', position: { x: 0, y: 0 }, data: {} }]} edges={[]}>
            <MiniToolPanelContainer nodes={NODES} getLastWriteWasLocal={() => false} onRun={onRun} />
          </ReactFlow>
        </CanvasContext.Provider>
      </TooltipProvider>
    </QueryClientProvider>,
  );
  await screen.findByTestId('mini-tool-run');
  await waitFor(() => expect(asked).toHaveBeenCalled());
}

beforeEach(() => {
  vi.clearAllMocks();
  estimated.length = 0;
  canvasSessions.of('s').getState().closeActivePanel();
});
afterEach(() => {
  canvasSessions.of('s').getState().closeActivePanel();
  vi.restoreAllMocks();
});

describe('the Extend tool\'s draft switch', () => {
  it('shows for a run on our gateway, saying it is 480p', async () => {
    await openExtend({});
    expect(await screen.findByTestId('generate-param-draft-toggle')).toBeInTheDocument();
    expect(screen.getByTestId('generate-param-draft-toggle-hint').textContent).toContain('480p');
  });

  it.each([
    ['on a deployment without our gateway', { ...EXTEND, availability: DIRECT }, plan()],
    ['when the payer\'s own key runs the model', EXTEND, plan({ models: { [EXTEND.name]: { upstream: 'wavespeed', availability: DIRECT } } })],
  ])('is absent %s, and a run sends the draft off whatever the tool held', async (_name, entry, keyPlan) => {
    const onRun = vi.fn((..._args: unknown[]) => Promise.resolve());
    await openExtend({ draft: true, resolution: '1080p' }, entry, keyPlan, onRun);
    canvasSessions.of('s').getState().setMiniToolPrompt('the boat sails on');
    await screen.findByTestId('generate-param-resolution-option-1080p');
    expect(screen.queryByTestId('generate-param-draft-toggle')).toBeNull();
    fireEvent.click(screen.getByTestId('mini-tool-run'));
    await waitFor(() => expect(onRun).toHaveBeenCalledTimes(1));
    expect((onRun.mock.calls[0]?.[2] as { params: Record<string, unknown> }).params).toMatchObject({ draft: false, resolution: '1080p' });
  });

  it('holds the resolution at 480p while it is on, and takes no other', async () => {
    await openExtend({ draft: true, resolution: '1080p' });
    expect(await screen.findByTestId('generate-param-resolution-option-480p')).toHaveAttribute('aria-current', 'true');
    for (const other of ['720p', '1080p', '4k']) {
      const option = screen.getByTestId(`generate-param-resolution-option-${other}`);
      expect(option.hasAttribute('disabled') || option.getAttribute('aria-disabled') === 'true', other).toBe(true);
      fireEvent.click(option);
    }
    expect(canvasSessions.of('s').getState().miniTool?.params.resolution).not.toBe('4k');
    expect(screen.getByTestId('generate-param-resolution-option-480p')).toHaveAttribute('aria-current', 'true');
  });

  it('asks the estimate for 480p while it is on', async () => {
    await openExtend({ draft: true, resolution: '1080p' });
    await waitFor(() => expect(estimated.filter((e) => e.model === EXTEND.name).at(-1)?.params).toMatchObject({ draft: true, resolution: '480p' }));
  });

  it('puts the draft switch before the resolution', async () => {
    await openExtend({ resolution: '720p' });
    const toggle = await screen.findByTestId('generate-param-draft-toggle');
    const resolution = screen.getByTestId('generate-param-resolution-option-720p');
    expect(toggle.compareDocumentPosition(resolution) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('turns on from the switch, and the resolution follows to 480p', async () => {
    await openExtend({ resolution: '1080p' });
    fireEvent.click(await screen.findByTestId('generate-param-draft-toggle'));
    await waitFor(() => expect(screen.getByTestId('generate-param-resolution-option-480p')).toHaveAttribute('aria-current', 'true'));
    expect(canvasSessions.of('s').getState().miniTool?.params.draft).toBe(true);
  });
});
