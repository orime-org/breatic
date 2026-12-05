// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';

import { ElementVolumeControl } from '@web/spaces/canvas/nodes/_shared/MediaVolumeControl';

describe('ElementVolumeControl', () => {
  it('shows the volume of the element it is given and follows changes made elsewhere', async () => {
    const user = userEvent.setup();
    const el = document.createElement('audio');
    el.volume = 0.4;
    render(<ElementVolumeControl element={el} />);
    await user.click(screen.getByTestId('volume-button'));
    expect(screen.getByTestId('volume-pct')).toHaveTextContent('40');
    act(() => { el.muted = true; el.dispatchEvent(new Event('volumechange')); });
    expect(screen.getByTestId('volume-pct')).toHaveTextContent('0');
    expect(screen.getByTestId('volume-button')).toHaveAttribute('aria-label', 'Unmute');
  });

  it('sets the volume on the element', async () => {
    const user = userEvent.setup();
    const el = document.createElement('video');
    render(<ElementVolumeControl element={el} />);
    await user.click(screen.getByTestId('volume-button'));
    screen.getByRole('slider').focus();
    await user.keyboard('{ArrowDown}');
    expect(el.volume).toBeCloseTo(0.99, 5);
  });

  it('is unavailable while there is no element', () => {
    render(<ElementVolumeControl element={null} />);
    expect(screen.getByTestId('volume-button')).toBeDisabled();
  });
});
