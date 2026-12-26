// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The panels' side of the unified selection (inner#2263 design §5.1, §5.2, §5.3, §6.1):
 * - the cut and the audio cut pick their span on the one time strip (`PlaybackStrip`) with its Start and End fields,
 *   and show a playhead from the panel's `timeline` prop (`{ presentedTime, liveClock?, onSeek?, rangeStep? }`), which
 *   the container fills from the video presentation or the audio node's player;
 * - the expand result's size is read in the panel (`mini-tool-expand-size`), from the frame and the source: the video
 *   expand's draft frame, the image expand's session frame with `expand.source`; the frame on the node carries no label.
 */
import { cleanup, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { miniToolById, type MiniToolSpec, type VideoToolDraftById } from '@breatic/shared/mini-tools';

vi.mock('@web/spaces/canvas/mini-tool/use-audio-peaks', () => ({ useAudioPeaks: () => ({ kind: 'missing' }) }));

import { TooltipProvider } from '@web/components/ui/tooltip';
import { ExpandSizeRow } from '@web/spaces/canvas/mini-tool/ExpandSizeRow';
import { MiniToolPanel, type MiniToolPanelProps } from '@web/spaces/canvas/mini-tool/MiniToolPanel';
import { VideoToolControls } from '@web/spaces/canvas/mini-tool/video/VideoToolControls';
import { canvasSessions } from '@web/stores/canvas-session';
import { setApart } from '@web/test-utils/own-direction';

afterEach(() => { cleanup(); canvasSessions.clear(); });

/**
 * A registry tool by id.
 * @param id - The tool id.
 * @returns The declaration.
 */
function tool(id: string): MiniToolSpec {
  const spec = miniToolById(id);
  if (!spec) throw new Error(id);
  return spec;
}

/**
 * Render the generic panel with defaults the case overrides.
 * @param over - Props to override.
 * @returns The props used.
 */
function mountPanel(over: Partial<MiniToolPanelProps>): MiniToolPanelProps {
  const props: MiniToolPanelProps = {
    spec: tool('video.cut'), modelControls: undefined, modelEntry: undefined, params: {}, onParams: vi.fn(),
    source: { width: 1280, height: 720, duration: 8 }, sizeTiers: [], slots: {}, slotCaps: {}, pickingSlot: null,
    onPickSlot: vi.fn(), onClearSlot: vi.fn(), prompt: '', onPrompt: vi.fn(), creditText: 'Free', refusal: null,
    onRun: vi.fn(), onClose: vi.fn(), ...over,
  };
  render(<QueryClientProvider client={new QueryClient()}><TooltipProvider><MiniToolPanel {...props} /></TooltipProvider></QueryClientProvider>);
  return props;
}

describe('the cut picks its span on the shared time strip', () => {
  it('draws the video cut on the time strip with Start and End fields', () => {
    mountPanel({ spec: tool('video.cut'), params: { range: { start: 2, end: 6 } }, source: { width: 1280, height: 720, duration: 8, url: 'https://cdn/v.mp4' } });
    expect(screen.getByTestId('video-playback-strip')).toBeInTheDocument();
    expect(screen.getByTestId('video-range-start')).toHaveValue('2');
    expect(screen.getByTestId('video-range-end')).toHaveValue('6');
    expect(screen.queryByTestId('mini-tool-range-band')).toBeNull();
  });

  it('draws the audio cut on the same strip over its waveform', () => {
    mountPanel({ spec: tool('audio.cut'), params: { range: { start: 1, end: 3 } }, source: { duration: 6, url: 'https://cdn/a.m4a', sizeBytes: 1_000 } });
    expect(screen.getByTestId('video-playback-strip')).toBeInTheDocument();
    expect(screen.getByTestId('video-range-start')).toHaveValue('1');
    expect(screen.queryByTestId('mini-tool-range-band')).toBeNull();
  });

  it.each(['video.cut', 'audio.cut'])('shows the playhead the container hands %s', (id) => {
    mountPanel({ spec: tool(id), params: { range: { start: 1, end: 3 } }, source: { width: 1280, height: 720, duration: 6, url: 'https://cdn/m' },
      timeline: { presentedTime: 2, onSeek: vi.fn() } });
    expect(screen.getByTestId('video-playback-head').style.left).toBe(`${(2 / 6) * 100}%`);
  });
});

describe('the expand size is read in the panel', () => {
  const source = { nodeId: '10000000-0000-4000-8000-000000000001', canonicalURL: 'https://media.example.test/source.mp4', mediaInfo: { width: 960, height: 540, duration: 5, mimeType: 'video/mp4' } };
  const expand: VideoToolDraftById['video.expand'] = { version: 1, draftId: '20000000-0000-4000-8000-000000000001', revision: '30000000-0000-4000-8000-000000000001', source, inputs: [],
    presentationRef: { source: { toolInputId: 'd'.repeat(64), planSha256: 'f'.repeat(64) } }, params: { frame: { x: -0.25, y: 0, width: 1.5, height: 1 }, ratio: 'free', prompt: '' } };

  it('reads the video expand result size from its frame and source', () => {
    render(<VideoToolControls toolId='video.expand' draft={expand} analyses={[]} grid={{ fps: { numerator: 25, denominator: 1 }, frameCount: 125 }} presentedTime={0}
      disabled={false} onAnalyse={vi.fn()} analysing={false} onChange={vi.fn()} />);
    expect(screen.getByTestId('mini-tool-expand-size')).toHaveTextContent('1440×540');
  });

  it('sets the size apart from its label (inner#2466)', () => {
    render(<ExpandSizeRow width={1440} height={540} />);
    expect(setApart(screen.getByTestId('mini-tool-expand-size'))).toEqual(['1440×540']);
  });

  // Execution design §10.5 geometry row: a video expansion's size is shared videoExpandLayout's, each side rounded up to even.
  it('reads the even-sided size the video comes out at', () => {
    const square = { ...source, mediaInfo: { ...source.mediaInfo, width: 480, height: 480 } };
    render(<VideoToolControls toolId='video.expand' draft={{ ...expand, source: square, params: { ...expand.params, frame: { x: -373 / 960, y: 0, width: 853 / 480, height: 1 } } }} analyses={[]}
      grid={{ fps: { numerator: 25, denominator: 1 }, frameCount: 125 }} presentedTime={0} disabled={false} onAnalyse={vi.fn()} analysing={false} onChange={vi.fn()} />);
    expect(screen.getByTestId('mini-tool-expand-size')).toHaveTextContent('854×480');
  });

  // The frame dragged on the node is the session's until release; the size follows it, not the committed draft.
  it('reads the video expand size from the frame as it is dragged', () => {
    canvasSessions.of('').getState().openMiniTool('n', 'video.expand', { sourceContent: source.canonicalURL, params: {} });
    canvasSessions.of('').getState().setExpand({ frame: { x: -0.5, y: 0, width: 2, height: 1 }, ratio: 'free' });
    render(<VideoToolControls toolId='video.expand' draft={expand} analyses={[]} grid={{ fps: { numerator: 25, denominator: 1 }, frameCount: 125 }} presentedTime={0}
      disabled={false} onAnalyse={vi.fn()} analysing={false} onChange={vi.fn()} />);
    expect(screen.getByTestId('mini-tool-expand-size')).toHaveTextContent('1920×540');
  });

  it('reads the image expand result size in its panel, laid out from the frame as the export lays it out', () => {
    canvasSessions.of('').getState().openMiniTool('src', 'image.expand', { sourceContent: 'a.png', params: {} });
    canvasSessions.of('').getState().setExpand({ frame: { x: -0.05, y: -0.06, width: 1.1, height: 1.12 }, ratio: 'free' });
    mountPanel({ spec: tool('image.expand'), params: {}, source: { width: 1600, height: 1000 },
      expand: { ratio: 'free', fits: () => true, onRatio: vi.fn(), source: { width: 1600, height: 1000 } } });
    expect(screen.getByTestId('mini-tool-expand-size')).toHaveTextContent('1760×1120');
  });
});
