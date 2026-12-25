// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/** The frame size is set apart wherever the ratio control shows it, so a right-to-left line keeps its order (inner#2466). */

import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { TIMELINE_FRAME_PRESETS, TIMELINE_FRAME_PRESET_KEYS, t } from '@breatic/shared';

import { TooltipProvider } from '@web/components/ui/tooltip';
import { TimelineFrameRatio } from '@web/spaces/timeline/TimelineFrameRatio';
import { setApart } from '@web/test-utils/own-direction';

/**
 * Draws the control.
 * @param width - Frame width.
 * @param height - Frame height.
 * @param form - How the control shows the frame.
 * @returns The trigger.
 */
function draw(width: number, height: number, form?: 'icon'): HTMLElement {
  render(<TooltipProvider><TimelineFrameRatio width={width} height={height} readOnly={false} form={form} onChoose={vi.fn()} /></TooltipProvider>);
  return screen.getByTestId('timeline-frame-ratio');
}

describe('TimelineFrameRatio sets the size apart', () => {
  it('on the trigger', () => {
    const trigger = draw(1080, 1920);
    expect(trigger.textContent).toBe('9:16 · 1080×1920');
    expect(setApart(trigger)).toEqual(['1080×1920']);
  });

  it('in every option, whose name stays the same', async () => {
    await userEvent.click(draw(1080, 1920));
    expect(await screen.findByRole('option', { name: '9:16 · 1080×1920' })).toBeInTheDocument();
    const sizes = TIMELINE_FRAME_PRESET_KEYS.map((key) => [`${TIMELINE_FRAME_PRESETS[key].width}×${TIMELINE_FRAME_PRESETS[key].height}`]);
    expect(screen.getAllByRole('option').map(setApart)).toEqual(sizes);
  });

  it('on the trigger for a size outside the presets', () => {
    const trigger = draw(1280, 720);
    expect(trigger.textContent).toBe('1280×720');
    expect(setApart(trigger)).toEqual(['1280×720']);
  });

  it('in the icon form\'s tooltip for a size outside the presets, whose name stays the same', async () => {
    const trigger = draw(1280, 720, 'icon');
    const name = `${t('timeline.frameRatio')} · 1280×720`;
    expect(trigger).toHaveAccessibleName(name);
    await userEvent.hover(trigger);
    const tooltip = await screen.findByRole('tooltip');
    expect(tooltip.textContent).toBe(name);
    expect(setApart(tooltip)).toEqual(['1280×720']);
  });
});
