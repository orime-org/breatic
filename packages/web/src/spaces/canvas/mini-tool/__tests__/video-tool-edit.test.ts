// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { describe, expect, it } from 'vitest';
import { VIDEO_TOOL_IDS, videoToolDraftSchema } from '@breatic/shared/mini-tools';
import { createVideoToolDraft, fitToGrids } from '../video/video-tool-edit';

const source = { nodeId: '10000000-0000-4000-8000-000000000001', canonicalURL: 'https://media.example.test/source.mp4', mediaInfo: { width: 960, height: 540, duration: 5, mimeType: 'video/mp4' } };

describe('approved video tool edit boundaries', () => {
  it.each(VIDEO_TOOL_IDS)('initializes a valid independently identified %s draft', (toolId) => {
    const first = createVideoToolDraft(toolId, source);
    const second = createVideoToolDraft(toolId, source);
    expect(videoToolDraftSchema(toolId).parse(first)).toEqual(first);
    expect(first.source).toEqual(source);
    expect(first.draftId).not.toBe(second.draftId);
    expect(first.revision).not.toBe(second.revision);
  });
  // §97 (frames-split §10.6 removal row): a new frame draft starts on Current with no interval period.
  it('starts a frame draft on Current with no interval period', () => {
    expect(createVideoToolDraft('video.extract-frames', source).params).toEqual({ mode: 'current', frameIndex: 0 });
  });
});

describe('fitToGrids', () => {
  const a = '20000000-0000-4000-8000-00000000000a';
  const b = '20000000-0000-4000-8000-00000000000b';
  const clips = [
    { clipId: '30000000-0000-4000-8000-000000000001', inputId: a, in: 0, out: 300, transition: { kind: 'fade' as const, duration: 0.5 } },
    { clipId: '30000000-0000-4000-8000-000000000002', inputId: b, in: 0, out: 300, transition: { kind: 'cut' as const, duration: 0 } },
  ];
  const grid = { fps: { numerator: 30, denominator: 1 }, frameCount: 300 };
  it('keeps a transition that fits both clips on their grids', () => {
    expect(fitToGrids(clips, new Map([[a, grid], [b, grid]]))).toEqual(clips);
  });
  it('makes every clip a Cut while a clip grid is unknown', () => {
    expect(fitToGrids(clips, new Map([[a, grid]])).map((clip) => clip.transition)).toEqual([{ kind: 'cut', duration: 0 }, { kind: 'cut', duration: 0 }]);
  });
});
