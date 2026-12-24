// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';

import { setLocale, t } from '@breatic/shared';
import { cutNames, renderSlottedText, slotMarker, withNames } from '@web/lib/slotted-text';
import { expectNamesCut, expectPartsApart } from '@web/test-utils/__tests__/one-piece';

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

describe('the placeholders a user or a contract fills (inner#2466)', () => {
  const SENTENCES: Array<[string, string, Record<string, string>]> = [
    ['a contract', 'credits.contractReference', { contract: '2024-عقد-7' }],
    ['an address before and after', 'studio.container.settings.slugChangeBody', { oldSlug: '7-north', newSlug: 'south.' }],
    ['a request', 'spaces.webAnimation.titleModifiedFrom', { base: 'Act 1.', request: 'أبطأ 2' }],
  ];

  it.each(SENTENCES)('stand each in a bdi: %s', (_what, key, params) => {
    setLocale('ar');
    const { container } = render(<p>{withNames(t, key, params)}</p>);
    expectPartsApart(container, t(key, params), Object.values(params));
  });

  it.each(SENTENCES)('are each cut at their own end: %s', (_what, key, params) => {
    setLocale('ar');
    const { container } = render(<p className='flex whitespace-pre'>{cutNames(t, key, params)}</p>);
    // The sentence may name them in another order than its parameters.
    expectNamesCut(container, Object.values(params).sort((a, b) => t(key, params).indexOf(a) - t(key, params).indexOf(b)));
  });

  it.each([['withNames', withNames], ['cutNames', cutNames]])('leave a message that branches on what a model said its branches: %s', (_what, write) => {
    for (const said of ['none', 'Too dark.']) {
      const { container, unmount } = render(<p>{write(t, 'canvas.task.failure.content_blocked', { said })}</p>);
      expect.soft(container.textContent, said).toBe(t('canvas.task.failure.content_blocked', { said }));
      unmount();
    }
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
