// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

import { StripNoteTab } from '@web/components/StripNoteTab';
import { TooltipProvider } from '@web/components/ui/tooltip';

/**
 * One tab in a strip, with its tooltip provider.
 * @param props - What differs per case.
 * @param props.selected - Whether its note is selected.
 * @param props.resolved - Whether its note is resolved.
 * @returns The rendered tab's pick handler.
 */
function tab(props: { selected?: boolean; resolved?: boolean } = {}): ReturnType<typeof vi.fn> {
  const onPick = vi.fn();
  render(
    <TooltipProvider delayDuration={0}>
      <div className='relative'>
        <StripNoteTab testId='tab' left='40%' label='1 0:02.00' tip='Fix the logo' resolved={props.resolved ?? false} selected={props.selected} onPick={onPick} />
      </div>
    </TooltipProvider>,
  );
  return onPick;
}

describe('StripNoteTab', () => {
  it('draws a 6x10 mark in the comment colour at the foot of a 24px hit area standing on its row', () => {
    tab();
    const button = screen.getByTestId('tab');
    // A 24x24 target (WCAG 2.2 SC 2.5.8) standing on the row's bottom, the mark at its foot, so it grows up off the strip.
    expect(button).toHaveClass('bottom-0', 'w-6', 'h-6', 'items-end');
    expect(button.style.left).toBe('40%');
    expect(button.querySelector('span')).toHaveClass('h-2.5', 'w-1.5', 'bg-comment-outline');
  });

  it('keeps the note colour when selected and adds the active outline, as a selected pin does', () => {
    tab({ selected: true });
    const mark = screen.getByTestId('tab').querySelector('span');
    expect(mark).toHaveClass('bg-comment-outline', 'outline-active-border');
    // The tab sits on the strip's top edge, which clips: the outline hugs the mark so its top line stays inside.
    expect(mark).toHaveClass('outline-offset-0');
    expect(screen.getByTestId('tab')).toHaveAttribute('aria-pressed', 'true');
  });

  it('mutes a resolved note', () => {
    tab({ resolved: true });
    expect(screen.getByTestId('tab').querySelector('span')).toHaveClass('bg-muted-foreground');
  });

  it('clamps the note\'s words in their own direction (inner#2466)', async () => {
    tab();
    await userEvent.setup().hover(screen.getByTestId('tab'));
    await screen.findByRole('tooltip');
    const clamped = document.querySelector('.line-clamp-3');
    expect(clamped).toHaveTextContent('Fix the logo');
    expect(clamped).toHaveAttribute('dir', 'auto');
  });

  it('names its note on hover and picks it on a press', async () => {
    const user = userEvent.setup();
    const onPick = tab();
    await user.hover(screen.getByTestId('tab'));
    expect(await screen.findByRole('tooltip')).toHaveTextContent('Fix the logo');
    await user.click(screen.getByTestId('tab'));
    expect(onPick).toHaveBeenCalledOnce();
  });
});
