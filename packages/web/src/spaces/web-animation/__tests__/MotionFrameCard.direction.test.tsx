// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * A Motion note's card on the frame (inner#2466): the frame keeps its left and right in every language, the card is the
 * interface's. Its close button stands at the end of the card's first line, so it takes the side the line ends on, or
 * it covers the time the line starts with.
 */

import { render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { setLocale, t } from '@breatic/shared';

import { DirectionRegion } from '@web/components/DirectionRegion';
import { MotionFrameCard } from '@web/spaces/web-animation/MotionFrameCard';
import { directionAt } from '@web/test-utils/right-to-left';

describe('the close button of a Motion card', () => {
  it.each([['ar', 'rtl'], ['en', 'ltr']] as const)('in %s runs %s with the card’s words, on a frame that runs left to right', (locale, dir) => {
    setLocale(locale);
    render(
      <DirectionRegion dir='ltr' data-testid='frame'>
        <MotionFrameCard testId='card' point={null} boundary={null} container={null} onClose={vi.fn()}><p>0:03</p></MotionFrameCard>
      </DirectionRegion>,
    );
    const card = screen.getByTestId('card');
    const close = within(card).getByRole('button', { name: t('spaces.webAnimation.closePanel') });
    expect(directionAt(within(card).getByText('0:03'))).toBe(dir);
    expect(directionAt(close)).toBe(dir);
    expect(directionAt(screen.getByTestId('frame'))).toBe('ltr');
  });
});
