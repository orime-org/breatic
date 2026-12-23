// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';

import { setLocale } from '@breatic/shared';

import { DirectionRegion } from '@web/components/DirectionRegion';
import { SecondPanelFrame, useSecondPanelSide } from '@web/spaces/canvas/generate/second-panel';

/**
 * Renders a first panel and reports which side the second one opens on.
 * @param props - The hook's arguments.
 * @param props.openKey - Which second panel is open.
 * @param props.maxWidth - The second panel's widest width.
 * @returns The probe.
 */
function Probe({ openKey, maxWidth }: { openKey: string | null; maxWidth: number }): React.JSX.Element {
  const [ref, onLeft] = useSecondPanelSide(openKey, maxWidth);
  return <div ref={ref} data-testid='first' data-left={String(onLeft)} />;
}

/**
 * Places the first panel and sets the window width.
 * @param left - The first panel's left edge.
 * @param right - Its right edge.
 * @param width - The window width.
 */
function place(left: number, right: number, width: number): void {
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
    left, right, top: 0, bottom: 0, width: right - left, height: 0, x: left, y: 0, toJSON: () => ({}),
  } as DOMRect);
  vi.stubGlobal('innerWidth', width);
}

const AUDIO = 288;

describe('useSecondPanelSide (#2254)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('opens on the right when the right has room', () => {
    place(100, 400, 1400);
    render(<Probe openKey='voice' maxWidth={AUDIO} />);
    expect(screen.getByTestId('first')).toHaveAttribute('data-left', 'false');
  });

  it('opens on the left when only the left has room', () => {
    place(1000, 1300, 1400);
    render(<Probe openKey='voice' maxWidth={AUDIO} />);
    expect(screen.getByTestId('first')).toHaveAttribute('data-left', 'true');
  });

  it('stays on the right when neither side has room', () => {
    place(100, 1300, 1400);
    render(<Probe openKey='voice' maxWidth={AUDIO} />);
    expect(screen.getByTestId('first')).toHaveAttribute('data-left', 'false');
  });

  it('measures again when another panel opens', () => {
    place(100, 400, 1400);
    const { rerender } = render(<Probe openKey='voice' maxWidth={AUDIO} />);
    expect(screen.getByTestId('first')).toHaveAttribute('data-left', 'false');
    place(1000, 1300, 1400);
    rerender(<Probe openKey='items:speakers' maxWidth={AUDIO} />);
    expect(screen.getByTestId('first')).toHaveAttribute('data-left', 'true');
  });

  it('measures a panel capped at 88vw by its capped width', () => {
    // 500px window: a 520px panel narrows to 440, plus the 8px gap. The left
    // edge at 460 has room for that and the right edge has none.
    place(460, 460, 500);
    render(<Probe openKey='camera' maxWidth={520} />);
    expect(screen.getByTestId('first')).toHaveAttribute('data-left', 'true');
  });

  it('does not measure while no second panel is open', () => {
    place(1000, 1300, 1400);
    const spy = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect');
    spy.mockClear();
    render(<Probe openKey={null} maxWidth={AUDIO} />);
    expect(spy).not.toHaveBeenCalled();
    expect(screen.getByTestId('first')).toHaveAttribute('data-left', 'false');
  });
});

describe('the side a second panel opens on, by the way the page reads (inner#2466)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it.each([
    { locale: 'en', room: 'both sides', at: [500, 800], left: false },
    { locale: 'ar', room: 'both sides', at: [500, 800], left: true },
    { locale: 'en', room: 'the right only', at: [100, 400], left: false },
    { locale: 'ar', room: 'the right only', at: [100, 400], left: false },
    { locale: 'en', room: 'the left only', at: [1000, 1300], left: true },
    { locale: 'ar', room: 'the left only', at: [1000, 1300], left: true },
    { locale: 'en', room: 'neither side', at: [100, 1300], left: false },
    { locale: 'ar', room: 'neither side', at: [100, 1300], left: true },
  ] as const)('in $locale, with room on $room', ({ locale, at: [from, to], left }) => {
    setLocale(locale);
    place(from, to, 1400);
    render(<DirectionRegion dir='interface'><Probe openKey='voice' maxWidth={AUDIO} /></DirectionRegion>);
    expect(screen.getByTestId('first')).toHaveAttribute('data-left', String(left));
  });
});

// The side is measured on the window, so it is a side of the screen: the frame stands there on a page laid out either way.
describe.each(['ltr', 'rtl'] as const)('SecondPanelFrame on a page that runs %s (inner#2466)', (dir) => {
  it.each([
    { side: 'left', onLeft: true, place: ['right-full', 'mr-2'], other: ['left-full', 'ml-2'] },
    { side: 'right', onLeft: false, place: ['left-full', 'ml-2'], other: ['right-full', 'mr-2'] },
  ])('stands on the $side it was measured to fit on', ({ side, onLeft, place: classes, other }) => {
    render(<DirectionRegion dir={dir}><SecondPanelFrame onLeft={onLeft} maxWidth={AUDIO} testId='frame'>Voices</SecondPanelFrame></DirectionRegion>);
    const frame = screen.getByTestId('frame');
    expect(frame).toHaveAttribute('data-side', side);
    expect(frame).toHaveClass(...classes);
    for (const name of [...other, 'inset-e-full', 'inset-s-full', 'me-2', 'ms-2']) expect(frame, name).not.toHaveClass(name);
  });
});
