// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * How many results one run makes (inner#2037, design 1 A1-A2 and 2.1).
 *
 * Every image and video model's panel offers 1, 2 and 4 (`OUTPUT_COUNTS`) as
 * a pill in its bottom row that shows only the held number, like the mode,
 * model and params pills beside it; pressing it lists the numbers, picking one
 * reports it and picking the held one reports nothing. The price beside the run button is the
 * single run's estimate times the count: the count rides in the estimate
 * input, as it rides in the submit.
 */

import { describe, it, expect, vi } from 'vitest';
import { fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import type * as React from 'react';
import { OUTPUT_COUNTS, type ModelEntry } from '@breatic/shared';

vi.mock('@web/i18n/use-translation', () => ({
  useTranslation: () => (key: string) => key,
}));

import { TooltipProvider } from '@web/components/ui/tooltip';
import { GeneratePanel } from '@web/spaces/canvas/generate/GeneratePanel';
import { VideoGeneratePanel } from '@web/spaces/canvas/generate/VideoGeneratePanel';
import { IMAGE_MODE_OPTIONS } from '@web/spaces/canvas/generate/image-mode-selection';
import { VIDEO_MODE_OPTIONS } from '@web/spaces/canvas/generate/video-mode-options';
import { imageEstimateInput } from '@web/spaces/canvas/generate/task-payload';
import { videoEstimateInput } from '@web/spaces/canvas/generate/video-task-payload';
import { useRunAnswer } from '@web/spaces/canvas/generate/use-credit-estimate';

/**
 * A catalog model of the given modality, with or without params of its own.
 * @param name - Its id.
 * @param modality - Image or video.
 * @param params - Its params.
 * @returns The entry.
 */
function model(name: string, modality: 'image' | 'video', params: ModelEntry['params'] = {}): ModelEntry {
  return {
    name,
    display_name: name.toUpperCase(),
    modality,
    mode: modality === 'image' ? 'text-to-image' : 't2v',
    description: '',
    guide: '',
    tier: 'recommended',
    generation_time: 30,
    takes_prompt: true,
    params,
    availability: { upstreams: [{ upstream: 'wavespeed', weight: 1, configured: false, envVar: 'WAVESPEED_API_KEY' }] },
    pricing_rules: undefined,
  };
}

const IMAGE_MODELS = [
  model('nano_banana_pro', 'image', { aspect_ratio: { description: '', values: ['1:1', '16:9'], default: '1:1' } }),
  model('bare-image', 'image'),
];
const VIDEO_MODELS = [
  model('veo-3.1', 'video', { duration: { description: '', values: [4, 8], default: 8 } }),
  model('bare-video', 'video'),
];

/**
 * Render the image panel on one model with a count.
 * @param name - The model id.
 * @param over - Further overrides.
 * @returns The change spy.
 */
function imagePanel(name: string, over: Record<string, unknown> = {}): ReturnType<typeof vi.fn> {
  const onChangeOutputCount = vi.fn();
  const props = {
    models: IMAGE_MODELS,
    model: name,
    mode: 't2i',
    referenceKinds: [],
    promptRequired: true,
    modeOptions: IMAGE_MODE_OPTIONS,
    params: {},
    references: [],
    styleCap: undefined,
    styleImages: [],
    onStylePick: () => {},
    stylePicking: false,
    onRemoveStyle: () => {},
    creditText: '7',
    executeRefusal: null,
    promptSlot: <div />,
    onExit: () => {},
    catalogModels: IMAGE_MODELS,
    onPickTemplate: () => {},
    onInsertReference: () => {},
    onSelectModel: () => {},
    onToggleMode: () => {},
    onChangeParams: () => {},
    onAddReference: () => {},
    referencePicking: false,
    onRemoveReference: () => {},
    onExecute: () => {},
    outputCount: 1,
    onChangeOutputCount,
    ...over,
  } as unknown as React.ComponentProps<typeof GeneratePanel>;
  render(<TooltipProvider><GeneratePanel {...props} /></TooltipProvider>);
  return onChangeOutputCount;
}

/**
 * Render the video panel on one model with a count.
 * @param name - The model id.
 * @param over - Further overrides.
 * @returns The change spy.
 */
function videoPanel(name: string, over: Record<string, unknown> = {}): ReturnType<typeof vi.fn> {
  const onChangeOutputCount = vi.fn();
  const props = {
    models: VIDEO_MODELS,
    model: name,
    params: {},
    creditText: '88',
    mode: 't2v',
    onToggleMode: () => {},
    modeOptions: VIDEO_MODE_OPTIONS,
    promptRequired: true,
    referenceKinds: [],
    references: [],
    onAddReference: () => {},
    referencePicking: false,
    onRemoveReference: () => {},
    onInsertReference: () => {},
    onInsertCameraCommands: () => {},
    slots: [],
    slotUrls: {},
    slotThumbnails: {},
    onPickSlot: () => {},
    onClearSlot: () => {},
    styleCap: undefined,
    styleImages: [],
    onStylePick: () => {},
    stylePicking: false,
    onRemoveStyle: () => {},
    executeRefusal: null,
    promptSlot: <div />,
    onExit: () => {},
    catalogModels: VIDEO_MODELS,
    onPickTemplate: () => {},
    onSelectModel: () => {},
    onChangeParams: () => {},
    onExecute: () => {},
    shots: undefined,
    onSelectShots: () => {},
    outputCount: 1,
    onChangeOutputCount,
    ...over,
  } as unknown as React.ComponentProps<typeof VideoGeneratePanel>;
  render(<TooltipProvider><VideoGeneratePanel {...props} /></TooltipProvider>);
  return onChangeOutputCount;
}

/**
 * Open the count pill and read its rows, in order.
 * @returns Their text.
 */
async function openedCountRows(): Promise<string[]> {
  fireEvent.click(screen.getByTestId('generate-output-count'));
  const rows = await Promise.all(OUTPUT_COUNTS.map((count) => screen.findByTestId(`generate-output-count-${String(count)}`)));
  return rows.map((row) => row.textContent ?? '');
}

describe('the counts on offer', () => {
  it('are 1, 2 and 4', () => {
    expect(OUTPUT_COUNTS).toEqual([1, 2, 4]);
  });
});

describe('the image panel offers the count on every model', () => {
  for (const { name } of IMAGE_MODELS) {
    it(`shows the held number alone and lists 1, 2 and 4 on ${name}`, async () => {
      imagePanel(name);
      expect(screen.getByTestId('generate-output-count')).toHaveTextContent(/^1$/);
      expect(screen.queryByTestId('generate-output-count-1')).toBeNull();
      expect(await openedCountRows()).toEqual(['1', '2', '4']);
    });
  }

  it('shows the count the node holds and reports the one picked', async () => {
    const onChange = imagePanel('nano_banana_pro', { outputCount: 2 });
    expect(screen.getByTestId('generate-output-count')).toHaveTextContent(/^2$/);
    await openedCountRows();
    expect(screen.getByTestId('generate-output-count-2')).toHaveAttribute('aria-pressed', 'true');

    fireEvent.click(screen.getByTestId('generate-output-count-4'));

    expect(onChange).toHaveBeenCalledExactlyOnceWith(4);
  });

  it('reports nothing when the held count is picked', async () => {
    const onChange = imagePanel('nano_banana_pro', { outputCount: 2 });
    await openedCountRows();

    fireEvent.click(screen.getByTestId('generate-output-count-2'));

    expect(onChange).not.toHaveBeenCalled();
  });

  it('opens a list as wide as its pill, which holds a single digit', async () => {
    imagePanel('nano_banana_pro');
    await openedCountRows();
    const list = screen.getByTestId('generate-output-count-1').closest('[data-radix-popper-content-wrapper] > *');

    // jsdom lays nothing out, so the width rule is read off the list; the real width is measured in the browser.
    expect(list).not.toBeNull();
    expect(list).toHaveClass('min-w-[var(--radix-popover-trigger-width)]');
    expect(list).not.toHaveClass('min-w-[10rem]');
  });
});

describe('the video panel offers the count on every model', () => {
  for (const { name } of VIDEO_MODELS) {
    it(`shows the held number alone and lists 1, 2 and 4 on ${name}`, async () => {
      videoPanel(name);
      expect(screen.getByTestId('generate-output-count')).toHaveTextContent(/^1$/);
      expect(await openedCountRows()).toEqual(['1', '2', '4']);
    });
  }

  it('shows the count the node holds and reports the one picked', async () => {
    const onChange = videoPanel('veo-3.1', { outputCount: 4 });
    expect(screen.getByTestId('generate-output-count')).toHaveTextContent(/^4$/);
    await openedCountRows();

    fireEvent.click(screen.getByTestId('generate-output-count-2'));

    expect(onChange).toHaveBeenCalledExactlyOnceWith(2);
  });
});

/** A model priced at 10 credits a run on one upstream. */
const PRICED = {
  name: 'priced',
  takes_prompt: true,
  params: {},
  availability: { upstreams: [{ upstream: 'wavespeed', weight: 1, configured: true, envVar: 'WAVESPEED_API_KEY' }] },
  pricing_rules: {
    model: 'priced',
    upstreams: [{ upstream: 'wavespeed', fields: {}, pricing: { kind: 'formula', base_price: 100_000, formula: '{"total_price": base_price}', discount_rate: 100 }, steps: [] }],
  },
} as unknown as ModelEntry;

describe('the price of a run is the single estimate times the count', () => {
  it('quotes 1, 2 and 4 results at 10, 20 and 40 credits', async () => {
    for (const [count, credits] of [[1, 10], [2, 20], [4, 40]] as const) {
      const { result } = renderHook(() => useRunAnswer(PRICED, { params: {}, outputCount: count } as never, 1).estimate);
      await waitFor(() => expect(result.current).toEqual({ credits, bound: 'exact' }));
    }
  });

  it('carries the count in the image and video estimate inputs', () => {
    const image = imageEstimateInput(
      { params: {}, pool: {}, referenceUrls: { image: [], video: [], audio: [] }, outputCount: 4 } as never,
      'a red bicycle',
    );
    const video = videoEstimateInput(
      { params: {}, slots: [], slotUrls: {}, pool: {}, referenceUrls: { image: [], video: [], audio: [] }, sourceDurations: {}, outputCount: 2 } as never,
      'a drone shot',
    );
    expect(image).toMatchObject({ outputCount: 4 });
    expect(video).toMatchObject({ outputCount: 2 });
  });
});

describe('a model whose one request makes two results (inner#2370)', () => {
  it('runs a node at one request\'s two results unless it holds a count the model offers', async () => {
    const { outputCountOf } = await import('@web/spaces/canvas/generate/output-count');
    expect(outputCountOf(undefined, 2)).toBe(2);
    expect(outputCountOf({ outputCount: 1 }, 2)).toBe(2);
    expect(outputCountOf({ outputCount: 4 }, 2)).toBe(4);
    expect(outputCountOf({ outputCount: 4 })).toBe(4);
  });

  it('lists only the counts the model offers', async () => {
    const { OutputCountControl } = await import('@web/spaces/canvas/generate/OutputCountControl');
    render(<TooltipProvider><OutputCountControl value={2} perRun={2} onChange={() => {}} /></TooltipProvider>);
    fireEvent.click(screen.getByTestId('generate-output-count'));
    expect(await screen.findByTestId('generate-output-count-4')).toBeInTheDocument();
    expect(screen.getByTestId('generate-output-count-2')).toBeInTheDocument();
    expect(screen.queryByTestId('generate-output-count-1')).toBeNull();
  });

  it('quotes two results as one request and four as two', async () => {
    const pair = { ...PRICED, outputs_per_run: 2 } as ModelEntry;
    for (const [count, credits] of [[2, 10], [4, 20]] as const) {
      const { result } = renderHook(() => useRunAnswer(pair, { params: {}, outputCount: count }, 1).estimate);
      await waitFor(() => expect(result.current).toEqual({ credits, bound: 'exact' }));
    }
  });
});
