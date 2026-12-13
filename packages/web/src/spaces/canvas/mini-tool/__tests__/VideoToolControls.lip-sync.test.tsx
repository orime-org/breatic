// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * inner#2047 lip-sync bottom row (execution design §13.3 release row, §13.4; restore DD web rows 12, 22, 26, 27, 73;
 * tools design §2 item 3): a `ModelPicker` lists the lip-sync models `/canvas/limits` serves, in order, the first
 * (`sync-lipsync-3` by default) chosen when the draft names none; a pick is stored as the draft's `params.modelId`. The
 * duration mode offers the five modes by their English names. Restored from `614229d2a6^`; its failure-line cases are not
 * restored (§13.2: the run failure is one task row sentence on the result node).
 *
 * The model entries carry `minSeconds` and a `maxSeconds` that is null where the provider binding has no maximum reject
 * (restore DD web row 7, §11.5).
 */

import * as React from 'react';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ModelEntry } from '@breatic/shared';
import type { VideoToolDraftById } from '@breatic/shared/mini-tools';

vi.mock('@web/spaces/canvas/mini-tool/FilmStrip', () => ({ FilmStrip: () => null }));

import { TooltipProvider } from '@web/components/ui/tooltip';
import { VideoToolControls } from '../video/VideoToolControls';
import { panCanvasViewport } from '@web/spaces/canvas/generate/__tests__/canvas-viewport-test-utils';

const source = { nodeId: '10000000-0000-4000-8000-000000000001', canonicalURL: 'https://media.example.test/source.mp4', mediaInfo: { width: 960, height: 540, duration: 5, mimeType: 'video/mp4' } };
const draft: VideoToolDraftById['video.lip-sync'] = {
  version: 1, draftId: '20000000-0000-4000-8000-000000000001', revision: '30000000-0000-4000-8000-000000000001', source, inputs: [],
  presentationRef: { source: { toolInputId: 'd'.repeat(64), planSha256: 'f'.repeat(64) } },
  params: { anchor: { frameIndex: 0 }, dialogues: [{ dialogueId: '40000000-0000-4000-8000-000000000001', personId: null, analysisRunId: null, audioInputId: null, startTime: 0 }], syncMode: 'cut_off' },
};
const grid = { fps: { numerator: 25, denominator: 1 }, frameCount: 125 };
const base = { toolId: 'video.lip-sync' as const, draft, analyses: [], grid, presentedTime: 0, pickingSlot: null, inputNames: new Map<string, string>(), onPick: vi.fn(), onAnalyse: vi.fn(), analysing: false };

/**
 * A lip-sync model as the catalog lists it, with the seconds range its provider binding rejects outside of.
 * @param name - The catalog name.
 * @param displayName - The name shown.
 * @param maxSeconds - The maximum, null where the binding has none.
 * @returns The model.
 */
function model(name: string, displayName: string, maxSeconds: number | null): ModelEntry & { minSeconds: number; maxSeconds: number | null } {
  return { name, display_name: displayName, modality: 'video', mode: 'talking_head', description: '', guide: '', tier: 'optional', generation_time: 600, params: {}, availability: { upstreams: [] }, minSeconds: 1, maxSeconds } as unknown as ModelEntry & { minSeconds: number; maxSeconds: number | null };
}
const lipSync = { models: [model('sync-lipsync-3', 'Sync Lipsync 3', 300), model('veed-lipsync', 'Veed Lipsync', null)], tracking: { minSeconds: 0.5, maxSeconds: null }, maxPeople: 2, maxDialogues: 8 };

/**
 * Mounts the lip-sync controls.
 * @param over - Props replacing the defaults.
 * @param onChange - Receives every committed edit.
 * @returns Nothing.
 */
function mount(over: Record<string, unknown> = {}, onChange: (next: VideoToolDraftById['video.lip-sync']) => void = vi.fn()): void {
  const props: object = { ...base, disabled: false, lipSync, onChange, ...over };
  render(<TooltipProvider><VideoToolControls {...(props as React.ComponentProps<typeof VideoToolControls>)} /></TooltipProvider>);
}

beforeEach(() => { vi.clearAllMocks(); });

describe('lip-sync model picker (§13.3; canvas design §4 lip-sync row)', () => {
  it('lists the served models in order with the first chosen by default', () => {
    mount();
    const controls = screen.getByTestId('video-lip-sync-controls');
    const trigger = within(controls).getByTestId('generate-model-trigger');
    expect(trigger).toHaveTextContent('Sync Lipsync 3');
    fireEvent.click(trigger);
    expect(screen.getAllByTestId(/^generate-model-option-/).map((option) => option.getAttribute('data-testid'))).toEqual(['generate-model-option-sync-lipsync-3', 'generate-model-option-veed-lipsync']);
  });

  it('stores a picked model in the draft by its catalog name', () => {
    const onChange = vi.fn();
    mount({}, onChange);
    fireEvent.click(screen.getByTestId('generate-model-trigger'));
    fireEvent.click(screen.getByTestId('generate-model-option-veed-lipsync'));
    expect(onChange).toHaveBeenCalledOnce();
    expect((onChange.mock.calls[0]![0] as VideoToolDraftById['video.lip-sync']).params).toMatchObject({ modelId: 'veed-lipsync' });
  });

  it('shows the draft\'s own model when it names one', () => {
    mount({ draft: { ...draft, params: { ...draft.params, modelId: 'veed-lipsync' } } });
    expect(screen.getByTestId('generate-model-trigger')).toHaveTextContent('Veed Lipsync');
  });
});

describe('lip-sync bottom row (restore DD web rows 12, 26, 27)', () => {
  it('offers the five duration modes by their English names from the mode pill beside the model', () => {
    mount();
    const row = screen.getByTestId('video-lipsync-bottom-row');
    const mode = within(row).getByTestId('video-sync-mode');
    expect(row.contains(screen.getByTestId('generate-model-trigger'))).toBe(true);
    expect(mode).toHaveTextContent('Cut off');
    fireEvent.click(mode);
    expect(['cut_off', 'silence', 'loop', 'bounce', 'remap'].map((value) => screen.getByTestId(`video-sync-${value}`).textContent)).toEqual(['Cut off', 'Silence', 'Loop', 'Bounce', 'Remap']);
  });

  it('locks the model and the mode while the panel is disabled', () => {
    mount({ disabled: true });
    expect(screen.getByTestId('generate-model-trigger')).toBeDisabled();
    expect(screen.getByTestId('video-sync-mode')).toBeDisabled();
  });
});

describe('the duration-mode menu on the canvas (inner#2384)', () => {
  it('follows the canvas while it is open, as every canvas picker does', async () => {
    const viewport = document.createElement('div');
    viewport.className = 'react-flow__viewport';
    viewport.style.transform = 'translate(0px, 0px) scale(1)';
    document.body.appendChild(viewport);
    const onResize = vi.fn();
    window.addEventListener('resize', onResize);
    try {
      mount();
      fireEvent.click(screen.getByTestId('video-sync-mode'));
      await panCanvasViewport(viewport, 'translate(-40px, -20px) scale(1)');
      expect(onResize).toHaveBeenCalled();
    } finally {
      window.removeEventListener('resize', onResize);
      viewport.remove();
    }
  });
});

