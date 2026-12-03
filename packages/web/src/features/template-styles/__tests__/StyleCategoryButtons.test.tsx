// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The row of category buttons a style set with categories shows on top of
 * its styles, the same in the canvas style list and the Document style picker
 * (inner#2274): All first, then the set's categories in order, the picked one
 * pressed; and the styles a pick leaves.
 */
import { fireEvent, render, screen } from '@testing-library/react';
import { beforeAll, describe, expect, it, vi } from 'vitest';

import { mergeLocaleMessages, setLocaleMessages, type TemplateStyleSet } from '@breatic/shared';
import en from '@locales/en.json';

import { StyleCategoryButtons, stylesInCategory } from '@web/features/template-styles/StyleCategoryButtons';

const SET: TemplateStyleSet = {
  id: 'film-styles',
  categories: ['painting', 'print'],
  styles: [{ id: 'oil', category: 'painting' }, { id: 'woodcut', category: 'print' }, { id: 'fresco', category: 'painting' }],
  parts: ['still'],
  thumbnails: true,
};

beforeAll(() => {
  setLocaleMessages('en', en);
  mergeLocaleMessages('en', {
    canvas: { template: { styleSet: { 'film-styles': { category: { painting: 'Painting', print: 'Print' } } } } },
  });
});

describe('StyleCategoryButtons', () => {
  it('shows All first and then each category, the picked one pressed', () => {
    render(<StyleCategoryButtons set={SET} value='print' onChange={() => {}} testIdPrefix='row' />);
    const buttons = screen.getAllByRole('button');
    expect(buttons.map((button) => button.textContent)).toEqual(['All', 'Painting', 'Print']);
    expect(buttons.map((button) => button.getAttribute('aria-pressed'))).toEqual(['false', 'false', 'true']);
    expect(screen.getByTestId('row-all')).toBe(buttons[0]);
    expect(screen.getByTestId('row-print')).toBe(buttons[2]);
  });

  it('gives the picked button the 1px border the others have, so picking one moves none of them', () => {
    render(<StyleCategoryButtons set={SET} value='print' onChange={() => {}} testIdPrefix='row' />);
    expect(screen.getByTestId('row-print')).toHaveClass('border', 'border-transparent');
    expect(screen.getByTestId('row-all')).toHaveClass('border');
  });

  it('draws every button at one compact size wherever the row is shown', () => {
    render(<StyleCategoryButtons set={SET} value={null} onChange={() => {}} testIdPrefix='row' />);
    for (const button of screen.getAllByRole('button')) expect(button).toHaveClass('shrink-0', 'px-2', 'text-xs');
  });

  it('hands the clicked category up, and null for All', () => {
    const onChange = vi.fn();
    render(<StyleCategoryButtons set={SET} value='print' onChange={onChange} testIdPrefix='row' />);
    fireEvent.click(screen.getByTestId('row-painting'));
    fireEvent.click(screen.getByTestId('row-all'));
    expect(onChange.mock.calls).toEqual([['painting'], [null]]);
  });

  it('names each category by its id until the set\'s words are in', () => {
    render(<StyleCategoryButtons set={SET} value={null} onChange={() => {}} testIdPrefix='row' namesReady={false} />);
    expect(screen.getAllByRole('button').map((button) => button.textContent)).toEqual(['All', 'painting', 'print']);
  });

  it('draws nothing for a set without categories', () => {
    const { container } = render(
      <StyleCategoryButtons set={{ ...SET, categories: undefined }} value={null} onChange={() => {}} testIdPrefix='row' />,
    );
    expect(container).toBeEmptyDOMElement();
  });
});

describe('stylesInCategory', () => {
  it('keeps every style for All and the category\'s own styles, in order, for a category', () => {
    expect(stylesInCategory(SET, null).map((style) => style.id)).toEqual(['oil', 'woodcut', 'fresco']);
    expect(stylesInCategory(SET, 'painting').map((style) => style.id)).toEqual(['oil', 'fresco']);
  });
});
