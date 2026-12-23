// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The switch's thumb travels to the end of its track, which is the left end on
 * a page laid out right to left (inner#2466). A `translate` always moves
 * towards a side of the screen, so the way there is written once for each
 * direction.
 */

import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { DirectionRegion } from '@web/components/DirectionRegion';
import { Switch } from '@web/components/ui/switch';

/**
 * Renders a switch that is on.
 * @param dir - The direction of the page around it.
 * @returns Its thumb.
 */
function thumbOfOn(dir: 'ltr' | 'rtl'): Element {
  render(<DirectionRegion dir={dir}><Switch checked aria-label='Snap' /></DirectionRegion>);
  return screen.getByRole('switch', { name: 'Snap' }).firstElementChild!;
}

describe('the thumb of a switch that is on', () => {
  it('moves to the right end of the track left to right', () => {
    expect(thumbOfOn('ltr')).toHaveClass('data-[state=checked]:translate-x-4');
  });

  it('moves the same way to the left end right to left', () => {
    expect(thumbOfOn('rtl')).toHaveClass('rtl:data-[state=checked]:-translate-x-4');
  });

  it('stays where the track starts while it is off, in either direction', () => {
    render(<DirectionRegion dir='rtl'><Switch checked={false} aria-label='Snap' /></DirectionRegion>);
    const thumb = screen.getByRole('switch', { name: 'Snap' }).firstElementChild!;
    expect(thumb).toHaveAttribute('data-state', 'unchecked');
    expect(thumb).toHaveClass('data-[state=unchecked]:translate-x-0');
  });
});
