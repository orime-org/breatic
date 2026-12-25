// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0
import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { EQ_PRESETS, INTERFACE_LOCALE_CODES, eqPresetKey, setLocale, t, type EqPreset } from '@breatic/shared';
import { AudioEqControl } from '@web/spaces/canvas/mini-tool/AudioEqControl';
import { RightToLeftRoot, directionAt, turnPageRightToLeft } from '@web/test-utils/right-to-left';

vi.mock('@breatic/shared', async (importOriginal) =>
  (await import('@web/test-utils/right-to-left')).withPageDirection(await importOriginal()));

/**
 * How many columns the presets stand in.
 * @returns The grid classes on their row.
 */
function columns(): string[] {
  const row = screen.getByTestId('mini-tool-eq-preset-flat').parentElement;
  return (row?.className ?? '').split(' ').filter((c) => c.startsWith('grid-cols-'));
}

/** The equalizer presets stand in equal columns in every locale (inner#2384 visual review). */
describe('the equalizer presets', () => {
  it('sit in four equal columns, so the rows do not change with the length of the names', () => {
    render(<AudioEqControl value={undefined} label='Preset' onChange={vi.fn()} />);
    expect(screen.getByTestId('mini-tool-eq-preset-flat').parentElement?.className).toContain('grid-cols-4');
  });

  it.each([
    { locale: 'en', expected: 'grid-cols-4' },
    { locale: 'zh-CN', expected: 'grid-cols-4' },
    { locale: 'de', expected: 'grid-cols-2' },
  ] as const)('stand in $expected in $locale (inner#2466)', ({ locale, expected }) => {
    setLocale(locale);
    render(<AudioEqControl value={undefined} label='Preset' onChange={vi.fn()} />);
    expect(columns()).toEqual([expected]);
  });

  it.each(INTERFACE_LOCALE_CODES)('leave every name its width in %s (inner#2466)', (locale) => {
    setLocale(locale);
    const names = (Object.keys(EQ_PRESETS) as EqPreset[]).map((preset) => t(eqPresetKey(preset)));
    render(<AudioEqControl value={undefined} label='Preset' onChange={vi.fn()} />);
    for (const name of names) expect(screen.getByRole('button', { name })).toBeInTheDocument();
    expect(columns()).toEqual([names.some((name) => name.length > 12) ? 'grid-cols-2' : 'grid-cols-4']);
  });
});

// An equaliser reads low to high from the left in every language.
describe('the equalizer bands on a right-to-left page', () => {
  it('stay in order from the left', () => {
    turnPageRightToLeft();
    render(<AudioEqControl value={undefined} label='Preset' onChange={vi.fn()} />, { wrapper: RightToLeftRoot });
    const bands = screen.getAllByRole('slider');
    expect(bands).toHaveLength(10);
    expect(new Set(bands.map(directionAt))).toEqual(new Set(['ltr']));
  });
});
