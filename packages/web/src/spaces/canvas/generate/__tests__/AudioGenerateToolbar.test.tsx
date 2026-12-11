// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';

import { TooltipProvider } from '@web/components/ui/tooltip';
import { AudioGenerateToolbar } from '@web/spaces/canvas/generate/AudioGenerateToolbar';

/**
 * Renders the toolbar with no-op defaults, overridable per test. Wrapped in the
 * app-level TooltipProvider (App.tsx mounts the real one) — the toolbar
 * deliberately has no provider of its own, so bare Radix Tooltips throw.
 * @param overrides - Props overriding the defaults.
 * @returns The render result.
 */
function setup(
  overrides: Partial<React.ComponentProps<typeof AudioGenerateToolbar>> = {},
): ReturnType<typeof render> {
  return render(
    <TooltipProvider delayDuration={100}>
      <AudioGenerateToolbar
        onReference={() => {}}
        slots={[]}
        slotUrls={{}}
        slotThumbnails={{}}
        onPickSlot={() => {}}
        onClearSlot={() => {}}
        {...overrides}
      />
    </TooltipProvider>,
  );
}

describe('AudioGenerateToolbar — Reference, then the mode\'s slots', () => {
  it('renders the Reference tool', () => {
    setup();
    expect(screen.getByTestId('generate-audio-tool-reference')).toBeInTheDocument();
  });

  it('carries no Style — an audio node refuses image input', () => {
    // Style holds a picked image; an image is the one kind an audio node
    // refuses, so the entry would collect something this panel can never use.
    setup();
    expect(screen.queryByTestId('generate-audio-tool-style')).toBeNull();
  });

  it('renders one control per slot the mode collects, and none otherwise', () => {
    // The row IS its slots: whether the reference-audio control exists at all
    // is the whole of what voice cloning changes about this row, and nothing
    // else in the suite would notice it disappearing.
    setup();
    expect(screen.queryByTestId('generate-audio-tool-ref-audio')).toBeNull();

    setup({ slots: ['refAudio'] });
    expect(screen.getByTestId('generate-audio-tool-ref-audio')).toBeInTheDocument();
  });

  it('divides Reference from the slots, and only when there are slots', () => {
    // Reference and a slot are two different things wearing the same button:
    // what Reference collects lands in the rail below the row, what a slot
    // collects lands on the slot. Four evenly spaced buttons say otherwise.
    setup();
    expect(screen.queryByTestId('generate-audio-tool-sep')).toBeNull();

    setup({ slots: ['musicSong', 'musicMelody', 'musicVocal'] });
    expect(screen.getByTestId('generate-audio-tool-sep')).toBeInTheDocument();
  });

  it('shows a filled slot with its clear badge, and an empty one without', () => {
    // An audio pick paints no thumbnail — an audio node carries no poster — so
    // the badge and the lit border are what say the slot is holding something.
    setup({ slots: ['refAudio'] });
    expect(screen.queryByTestId('generate-audio-ref-audio-clear')).toBeNull();

    setup({ slots: ['refAudio'], slotUrls: { refAudio: 'https://cdn/ref.m4a' } });
    expect(screen.getByTestId('generate-audio-ref-audio-clear')).toBeInTheDocument();
  });

  it('fires onPickSlot for the slot clicked, and onClearSlot for its badge', () => {
    const onPickSlot = vi.fn();
    const onClearSlot = vi.fn();
    setup({
      slots: ['refAudio'],
      slotUrls: { refAudio: 'https://cdn/ref.m4a' },
      onPickSlot,
      onClearSlot,
    });
    fireEvent.click(screen.getByTestId('generate-audio-tool-ref-audio'));
    expect(onPickSlot).toHaveBeenCalledWith('refAudio');
    fireEvent.click(screen.getByTestId('generate-audio-ref-audio-clear'));
    expect(onClearSlot).toHaveBeenCalledWith('refAudio');
  });

  // inner#2082: the Reference tip names exactly the kinds the model's pool takes.
  it.each([
    [[], 'Pick text from the canvas as reference'],
    [['image', 'audio'], 'Pick text, pictures or sounds from the canvas as references'],
    [['audio'], 'Pick text or sounds from the canvas as references'],
  ] as const)('tips Reference by what the model takes (pool: %j)', async (referenceKinds, tip) => {
    setup({ referenceKinds });
    fireEvent.pointerMove(screen.getByTestId('generate-audio-tool-reference'), { pointerType: 'mouse' });
    expect((await screen.findAllByText(tip)).length).toBeGreaterThan(0);
  });

  it('fires onReference when Reference is clicked', () => {
    const onReference = vi.fn();
    setup({ onReference });
    fireEvent.click(screen.getByTestId('generate-audio-tool-reference'));
    expect(onReference).toHaveBeenCalledTimes(1);
  });

  it('renders the active Reference in the minimap white-fill style', () => {
    setup({ referenceActive: true });
    const btn = screen.getByTestId('generate-audio-tool-reference');
    expect(btn.className).toContain('bg-foreground');
    expect(btn.className).toContain('text-background');
    expect(btn).toHaveAttribute('aria-pressed', 'true');
  });

  it('renders the inactive Reference without the fill', () => {
    setup();
    const btn = screen.getByTestId('generate-audio-tool-reference');
    expect(btn.className).not.toContain('bg-foreground');
    expect(btn).toHaveAttribute('aria-pressed', 'false');
  });

  it('never disables Reference — the refusal belongs on the row it produces', () => {
    // Same decision as the other two rows (#1986): a toggle only COLLECTS, and
    // a row this panel cannot use is refused in the rail, where the refusal can
    // say why. A disabled button dispatches no click and can say nothing.
    setup();
    expect(screen.getByTestId('generate-audio-tool-reference')).not.toBeDisabled();
  });

  it('suppresses the focus-opened tooltip on the tool trigger', () => {
    // Radix Tooltip opens INSTANTLY on trigger focus, bypassing delayDuration.
    // The canvas hands focus back to a pick trigger when a pick ends, so
    // without the suppression the tip sits over the canvas and eats the user's
    // first Escape (smoke 2026-07-17).
    setup();
    fireEvent.focus(screen.getByTestId('generate-audio-tool-reference'));
    expect(screen.queryByRole('tooltip')).toBeNull();
    expect(document.querySelector('[data-slot="tooltip-content"]')).toBeNull();
  });

  it('sends the user after text, the one kind this pick can mention here', async () => {
    // The image and video toolbars share a tip naming images. No audio model
    // declares a reference pool, so `insertRefusal` turns away every media row
    // on this panel and a text row is the only one that becomes a mention --
    // which an audio node's input takes, alongside audio.
    setup();
    fireEvent.pointerMove(screen.getByTestId('generate-audio-tool-reference'), {
      pointerType: 'mouse',
    });
    const tip = await screen.findByRole('tooltip');
    expect(tip.textContent?.toLowerCase()).toContain('text');
    expect(tip.textContent?.toLowerCase()).not.toContain('image');
  });
});
