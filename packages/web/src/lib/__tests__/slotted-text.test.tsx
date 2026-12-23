// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';

import { setLocale, t } from '@breatic/shared';
import { cutNames, renderSlottedText, slotMarker } from '@web/lib/slotted-text';
import { expectNamesCut } from '@web/test-utils/__tests__/one-piece';

describe('renderSlottedText', () => {
  it('splits slot markers and drops nodes in at their positions', () => {
    const text = `${slotMarker('actor')} invited you to ${slotMarker('entity')}`;
    render(
      <span data-testid='out'>
        {renderSlottedText(text, {
          actor: <a href='/x'>Alex</a>,
          entity: <a href='/y'>Proj</a>,
        })}
      </span>,
    );
    const out = screen.getByTestId('out');
    expect(out).toHaveTextContent('Alex invited you to Proj');
    expect(out.querySelectorAll('a')).toHaveLength(2);
  });
});

describe('cutNames (inner#2466)', () => {
  it.each(['en', 'zh-CN', 'ru', 'ar'])('gives each name its own end to be cut at and leaves the sentence as it is in %s', (locale) => {
    setLocale(locale);
    const params = { from: 'مسودة', to: 'Final cut' };
    render(<span data-testid='out' className='flex whitespace-pre'>{cutNames(t, 'spaces.document.versions.comparing', params)}</span>);
    const out = screen.getByTestId('out');
    expectNamesCut(out, ['مسودة', 'Final cut']);
    expect(out.textContent).toBe(t('spaces.document.versions.comparing', params));
  });

  it('shares the free room between the names, none taking more than its own words need', () => {
    render(<span data-testid='out' className='flex whitespace-pre'>{cutNames(t, 'spaces.document.versions.comparing', { from: 'مسودة', to: 'Final cut' })}</span>);
    const names = [...screen.getByTestId('out').querySelectorAll('[dir="auto"]')];
    expect(names.map((name) => name.textContent)).toEqual(['مسودة', 'Final cut']);
    for (const name of names) expect.soft(name, name.textContent!).toHaveClass('min-w-0', 'truncate', 'flex-1', 'max-w-max');
  });

  it('counts a number the way the sentence is written', () => {
    render(<span data-testid='out' className='flex whitespace-pre'>{cutNames(t, 'spaces.threeD.peerSelection', { name: 'Anna', count: 2 })}</span>);
    expect(screen.getByTestId('out').textContent).toBe(t('spaces.threeD.peerSelection', { name: 'Anna', count: 2 }));
  });
});
