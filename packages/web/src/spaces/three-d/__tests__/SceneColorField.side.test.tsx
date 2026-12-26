// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Where a light's colour picker opens (inner#2466): beside the right panel, so the fields it belongs to stay readable,
 * or next to its swatch when there is no room there. The panel stands at the left in Arabic, and the picker opens at
 * its right.
 */

import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { setLocale } from '@breatic/shared';

import type * as PopoverModule from '@web/components/ui/popover';
import { DirectionRegion } from '@web/components/DirectionRegion';
import { SceneColorField } from '@web/spaces/three-d/SceneDirectorFields';

const placed = vi.hoisted(() => ({ sideOffset: undefined as number | undefined }));

// The real popover, with the distance it is handed read on the way.
vi.mock('@web/components/ui/popover', async (importOriginal) => {
  const actual = await importOriginal<typeof PopoverModule>();
  const PopoverContent = (props: React.ComponentProps<typeof actual.PopoverContent>): React.JSX.Element => {
    placed.sideOffset = props.sideOffset;
    return <actual.PopoverContent {...props} />;
  };
  return { ...actual, PopoverContent };
});

/** The left and right edge of a box on screen. */
type Edges = readonly [left: number, right: number];

/**
 * Opens the picker with the Space, the panel and the swatch at given places.
 * @param locale - The interface language.
 * @param at - Where each stands.
 * @param at.outlet - The Space.
 * @param at.panel - The right panel.
 * @param at.swatch - The swatch.
 * @returns How far from the swatch the picker is asked to open, and the side of the screen it opens on.
 */
function open(locale: 'en' | 'ar', at: { outlet: Edges; panel: Edges; swatch: Edges }): { sideOffset: number | undefined; side: string | null } {
  setLocale(locale);
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    const [left, right] = this.matches('[data-space-outlet]') ? at.outlet
      : this.matches('[data-testid="scene-right-panel"]') ? at.panel
        : this.matches('button') ? at.swatch : [0, 0];
    return DOMRect.fromRect({ x: left, y: 0, width: right - left, height: 24 });
  });
  const nothing = (): void => undefined;
  render(
    <DirectionRegion dir='interface' data-space-outlet='s1'>
      <section data-testid='scene-right-panel'>
        <span id='colour'>Colour</span>
        <SceneColorField value='#ffffff' disabled={false} labelId='colour' spaceId='s1' onPressStart={() => 1} onPreview={() => true}
          onCommit={nothing} onCancel={nothing} onWrite={nothing} />
      </section>
    </DirectionRegion>,
  );
  fireEvent.click(screen.getByRole('button', { name: 'Colour' }));
  return { sideOffset: placed.sideOffset, side: screen.getByRole('dialog').getAttribute('data-side') };
}

afterEach(() => {
  placed.sideOffset = undefined;
  vi.restoreAllMocks();
});

describe('the light colour picker', () => {
  it('opens 8px past the left edge of the panel in English', () => {
    // The swatch is 283px in from that edge.
    expect(open('en', { outlet: [0, 1440], panel: [1110, 1430], swatch: [1393, 1417] })).toEqual({ sideOffset: 283 + 8, side: 'left' });
  });

  it('opens 8px past the right edge of the panel in Arabic', () => {
    expect(open('ar', { outlet: [0, 1440], panel: [10, 330], swatch: [23, 47] })).toEqual({ sideOffset: 283 + 8, side: 'right' });
  });

  it('opens next to the swatch in English when the left of the panel has no room', () => {
    expect(open('en', { outlet: [900, 1440], panel: [1110, 1430], swatch: [1393, 1417] }).sideOffset).toBe(8);
  });

  it('opens next to the swatch in Arabic when the right of the panel has no room, whatever its left has', () => {
    expect(open('ar', { outlet: [0, 640], panel: [310, 630], swatch: [323, 347] }).sideOffset).toBe(8);
  });
});
