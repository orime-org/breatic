// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The transitions panel names each clip by its node (inner#2466): the box that cuts the name takes the name's direction,
 * so in Arabic a Latin one is cut at its end and not its beginning.
 */

import * as React from 'react';
import { render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import type { VideoToolDraftById } from '@breatic/shared/mini-tools';

import { VideoToolControls } from '@web/spaces/canvas/mini-tool/video/VideoToolControls';

const INPUT = '60000000-0000-4000-8000-000000000001';
const source = { nodeId: '10000000-0000-4000-8000-000000000001', canonicalURL: 'https://media.example.test/a.mp4', mediaInfo: { width: 960, height: 540, duration: 6, mimeType: 'video/mp4' } };
const draft: VideoToolDraftById['video.transitions'] = {
  version: 1, draftId: '20000000-0000-4000-8000-000000000001', revision: '30000000-0000-4000-8000-000000000001', source,
  inputs: [{ inputId: INPUT, url: source.canonicalURL, mediaInfo: source.mediaInfo, sourceNodeId: source.nodeId }],
  params: { clips: [{ clipId: '50000000-0000-4000-8000-000000000001', inputId: INPUT, in: 0, out: 180, transition: { kind: 'cut', duration: 0 } }] },
};

it('cuts a clip’s name in its own direction, its number holding no letter that would decide it', () => {
  const props: object = { toolId: 'video.transitions', draft, analyses: [], grid: null, presentedTime: 0, disabled: false, pickingSlot: null,
    inputNames: new Map([[INPUT, 'interview-morning-take-02']]), onPick: vi.fn(), onAnalyse: vi.fn(), analysing: false, onChange: vi.fn() };
  render(<VideoToolControls {...(props as React.ComponentProps<typeof VideoToolControls>)} />);
  const cut = screen.getByText(/interview-morning-take-02/).closest('.truncate');
  expect(cut).toHaveAttribute('dir', 'auto');
  expect(cut!.textContent!.split('interview-morning-take-02')[0]).not.toMatch(/\p{L}/u);
});
