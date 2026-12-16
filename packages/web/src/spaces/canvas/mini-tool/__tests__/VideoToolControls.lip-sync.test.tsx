// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * inner#2047 lip-sync bottom row: the duration mode offers the five modes by their English names; a run failure is one
 * task row sentence on the result node.
 *
 * inner#2403: lip-sync runs on the one configured model, so the row has no model picker and the
 * panel never writes the draft's `params.modelId`, which old drafts may still hold.
 */

import * as React from 'react';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { t } from '@breatic/shared';
import { beforeEach, describe, expect, it, vi } from 'vitest';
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

const lipSync = { model: { minSeconds: 1, maxSeconds: 300 }, tracking: { minSeconds: 0.5, maxSeconds: null }, maxPeople: 2, maxDialogues: 8 };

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

describe('lip-sync has no model choice (inner#2403)', () => {
  it('renders no model picker', () => {
    mount();
    expect(screen.queryByTestId('generate-model-trigger')).toBeNull();
  });

  it('never writes the draft\'s modelId when the duration mode changes', () => {
    const onChange = vi.fn();
    mount({}, onChange);
    fireEvent.click(screen.getByTestId('video-sync-mode'));
    fireEvent.click(screen.getByTestId('video-sync-loop'));
    expect(onChange).toHaveBeenCalledOnce();
    const params = (onChange.mock.calls[0]![0] as VideoToolDraftById['video.lip-sync']).params;
    expect(params.syncMode).toBe('loop');
    expect(params).not.toHaveProperty('modelId');
  });
});

describe('lip-sync bottom row (restore DD web rows 12, 26, 27)', () => {
  it('offers the five duration modes by their English names from the mode pill', () => {
    mount();
    const row = screen.getByTestId('video-lipsync-bottom-row');
    const mode = within(row).getByTestId('video-sync-mode');
    expect(mode).toHaveTextContent('Cut off');
    fireEvent.click(mode);
    expect(['cut_off', 'silence', 'loop', 'bounce', 'remap'].map((value) => screen.getByTestId(`video-sync-${value}`).textContent)).toEqual(['Cut off', 'Silence', 'Loop', 'Bounce', 'Remap']);
  });

  it('titles the mode pill with what it decides, above the pill', () => {
    mount();
    const row = screen.getByTestId('video-lipsync-bottom-row');
    const title = within(row).getByText(t('canvas.miniTool.videoUI.syncModeLabel'));
    const mode = within(row).getByTestId('video-sync-mode');
    expect(title.compareDocumentPosition(mode) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('locks the mode while the panel is disabled', () => {
    mount({ disabled: true });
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

