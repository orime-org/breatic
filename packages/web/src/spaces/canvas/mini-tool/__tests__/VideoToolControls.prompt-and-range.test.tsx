// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The erase and expand prompt fields and the erase range fields:
 *
 * - typing a prompt is one edit: the typed text stays in the field and is written to the draft once, when the field is
 *   left, as `VideoNumericInput` settles a typed number (`onSettle`), so the canvas undo takes the whole prompt back in
 *   one step; a draft changed elsewhere still shows in the field;
 * - the erase Start and End fields show their seconds rounded to the millisecond, as the split cut rows do
 *   (`cutRowSeconds`), and an End at the grid's end is not marked invalid for its rounding.
 */

import * as React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { t } from '@breatic/shared';
import type { VideoToolDraftById } from '@breatic/shared/mini-tools';
import { VideoToolControls } from '../video/VideoToolControls';

const source = { nodeId: '10000000-0000-4000-8000-000000000001', canonicalURL: 'https://media.example.test/source.mp4', mediaInfo: { width: 960, height: 540, duration: 5, mimeType: 'video/mp4' } };
const common = { version: 1 as const, draftId: '20000000-0000-4000-8000-000000000001', revision: '30000000-0000-4000-8000-000000000001', source, inputs: [],
  presentationRef: { source: { toolInputId: 'd'.repeat(64), planSha256: 'f'.repeat(64) } } };
const erase: VideoToolDraftById['video.erase'] = { ...common,
  params: { range: { start: 25, end: 75 }, anchor: { frameIndex: 25 }, region: { box: { x: 0.1, y: 0.1, width: 0.3, height: 0.3 }, points: [] }, trackingPrompt: '' } };
const expand: VideoToolDraftById['video.expand'] = { ...common, params: { frame: { x: -0.25, y: 0, width: 1.5, height: 1 }, ratio: 'free', prompt: '' } };
const grid = { fps: { numerator: 25, denominator: 1 }, frameCount: 125 };

/**
 * Renders the controls of one tool.
 * @param props - The tool, its draft and any other props.
 * @returns The render result.
 */
function mount(props: Pick<React.ComponentProps<typeof VideoToolControls>, 'toolId' | 'draft'> & Partial<React.ComponentProps<typeof VideoToolControls>>): ReturnType<typeof render> {
  return render(<VideoToolControls analyses={[]} grid={grid} presentedTime={2} disabled={false} onAnalyse={vi.fn()} analysing={false} onChange={vi.fn()} {...props} />);
}

const prompts = [
  { tool: 'erase', toolId: 'video.erase' as const, draft: erase, placeholder: 'canvas.miniTool.videoUI.trackingPrompt',
    read: (draft: unknown): string => (draft as VideoToolDraftById['video.erase']).params.trackingPrompt,
    withText: (text: string): VideoToolDraftById['video.erase'] => ({ ...erase, params: { ...erase.params, trackingPrompt: text } }) },
  { tool: 'expand', toolId: 'video.expand' as const, draft: expand, placeholder: 'canvas.miniTool.videoUI.expandPrompt',
    read: (draft: unknown): string => (draft as VideoToolDraftById['video.expand']).params.prompt,
    withText: (text: string): VideoToolDraftById['video.expand'] => ({ ...expand, params: { ...expand.params, prompt: text } }) },
];

describe('a typed prompt is one edit', () => {
  it.each(prompts)('the $tool prompt writes nothing while typing and the whole text once on blur', ({ toolId, draft, placeholder, read }) => {
    const onChange = vi.fn();
    mount({ toolId, draft, onChange });
    const field = screen.getByPlaceholderText(t(placeholder));
    for (const text of ['t', 'th', 'the', 'the dog']) fireEvent.change(field, { target: { value: text } });
    expect(onChange).not.toHaveBeenCalled();
    expect(field).toHaveValue('the dog');
    fireEvent.blur(field);
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(read(onChange.mock.calls[0][0])).toBe('the dog');
  });

  it.each(prompts)('the $tool prompt shows a draft changed elsewhere', ({ toolId, draft, placeholder, withText }) => {
    const view = mount({ toolId, draft });
    view.rerender(<VideoToolControls toolId={toolId} draft={withText('from another tab')} analyses={[]} grid={grid} presentedTime={2} disabled={false}
      onAnalyse={vi.fn()} analysing={false} onChange={vi.fn()} />);
    expect(screen.getByPlaceholderText(t(placeholder))).toHaveValue('from another tab');
  });
});

describe('the erase range fields show milliseconds', () => {
  it('shows an End at the end of a 31-frame 6 fps grid as 5.167, not marked invalid', () => {
    const sixFps = { fps: { numerator: 6, denominator: 1 }, frameCount: 31 };
    const draft = { ...erase, params: { ...erase.params, range: { start: 6, end: 31 }, anchor: { frameIndex: 6 } } };
    mount({ toolId: 'video.erase', draft, grid: sixFps });
    const end = screen.getByTestId('video-range-end');
    expect(end).toHaveValue('5.167');
    expect(end).not.toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByTestId('video-range-start')).toHaveValue('1');
  });
});
