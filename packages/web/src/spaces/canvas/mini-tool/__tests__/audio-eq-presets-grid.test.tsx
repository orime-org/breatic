// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0
import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { AudioEqControl } from '@web/spaces/canvas/mini-tool/AudioEqControl';

/** The equalizer presets keep one shape in every locale (inner#2384 visual review). */
describe('the equalizer presets', () => {
  it('sit in four equal columns, so the rows do not change with the length of the names', () => {
    render(<AudioEqControl value={undefined} label='Preset' onChange={vi.fn()} />);
    expect(screen.getByTestId('mini-tool-eq-preset-flat').parentElement?.className).toContain('grid-cols-4');
  });
});
