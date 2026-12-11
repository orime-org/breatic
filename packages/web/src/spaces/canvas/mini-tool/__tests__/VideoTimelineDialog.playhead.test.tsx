// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * inner#2047 the transitions Dialog's playhead after an edit makes the timeline shorter: it moves to the new last frame
 * through the preview's own seek, so the preview shows a picture and the playhead stays on the tracks; an edit that leaves
 * the playhead inside the timeline moves nothing. The preview is replaced and its props read.
 */

import * as React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, render } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { VideoPlanGrid, VideoToolDraftById } from '@breatic/shared/mini-tools';

interface PreviewProps { frame: number; onFrame: (frame: number) => void; seekRef: React.MutableRefObject<((frame: number) => void) | null> }
const preview = vi.hoisted(() => ({ props: null as unknown, seek: vi.fn() }));
vi.mock('@web/spaces/canvas/mini-tool/video/VideoTimelinePreview', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  VideoTimelinePreview: (props: PreviewProps): null => {
    preview.props = props;
    // Read as the preview sets it: its seek reports the frame it lands on.
    React.useEffect(() => { props.seekRef.current = (frame) => { preview.seek(frame); props.onFrame(frame); }; });
    return null;
  },
}));

import { TooltipProvider } from '@web/components/ui/tooltip';
import { VideoTimelineDialog } from '../video/VideoTimelineDialog';

const A = '60000000-0000-4000-8000-000000000001'; const B = '60000000-0000-4000-8000-000000000002';
const HOST = '10000000-0000-4000-8000-000000000001';
const mediaInfo = { width: 960, height: 540, duration: 5, mimeType: 'video/mp4' };
const source = { nodeId: HOST, canonicalURL: 'https://media.example.test/a.mp4', mediaInfo };
const grid: VideoPlanGrid = { fps: { numerator: 30, denominator: 1 }, frameCount: 150 };
const GRIDS = new Map([[A, grid], [B, grid]]);
const NAMES = new Map([[A, 'Current'], [B, 'Picked']]);

/**
 * Two clips cut together: the first runs 90 frames, the second `out`.
 * @param out - The second clip's out frame.
 * @returns The draft.
 */
function draftTo(out: number): VideoToolDraftById['video.transitions'] {
  return {
    version: 1, draftId: '20000000-0000-4000-8000-000000000001', revision: '30000000-0000-4000-8000-000000000001', source,
    inputs: [{ inputId: A, url: source.canonicalURL, mediaInfo, sourceNodeId: HOST }, { inputId: B, url: 'https://media.example.test/b.mp4', mediaInfo }],
    params: { clips: [
      { clipId: '50000000-0000-4000-8000-000000000001', inputId: A, in: 0, out: 90, transition: { kind: 'cut', duration: 0 } },
      { clipId: '50000000-0000-4000-8000-000000000002', inputId: B, in: 0, out, transition: { kind: 'cut', duration: 0 } },
    ] },
  };
}

/**
 * The Dialog on a draft.
 * @param out - The second clip's out frame.
 * @returns The element.
 */
function dialog(out: number): React.JSX.Element {
  return <QueryClientProvider client={new QueryClient()}><TooltipProvider><VideoTimelineDialog open onOpenChange={vi.fn()} draft={draftTo(out)} onChange={vi.fn()}
    inputNames={NAMES} disabled={false} onRun={vi.fn()} inputGrids={GRIDS} projectId='70000000-0000-4000-8000-000000000001' /></TooltipProvider></QueryClientProvider>;
}

const shown = (): PreviewProps => preview.props as PreviewProps;

beforeEach(() => { vi.clearAllMocks(); });

describe('the playhead after the timeline gets shorter', () => {
  it('moves to the new last frame when it would lie past the end', () => {
    const view = render(dialog(90));
    act(() => shown().onFrame(179));
    view.rerender(dialog(30));
    expect(preview.seek).toHaveBeenLastCalledWith(119);
    expect(shown().frame).toBe(119);
  });

  it('stays where it is while it is inside the timeline', () => {
    const view = render(dialog(90));
    act(() => shown().onFrame(100));
    view.rerender(dialog(30));
    expect(preview.seek).not.toHaveBeenCalled();
    expect(shown().frame).toBe(100);
  });
});
