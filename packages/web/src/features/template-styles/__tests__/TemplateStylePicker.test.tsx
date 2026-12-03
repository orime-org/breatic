// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The Document's big list of film styles (inner#2142): pressing a category
 * shows it from its first style, and a card's subject text ends on its third
 * line with nothing of a fourth showing below (inner#2274).
 */
import { fireEvent, render, screen } from '@testing-library/react';
import { beforeAll, describe, expect, it, vi } from 'vitest';

import { setLocaleMessages } from '@breatic/shared';
import en from '@locales/en.json';

import { TemplateStylePicker } from '@web/features/template-styles/TemplateStylePicker';

beforeAll(() => {
  setLocaleMessages('en', en);
});

/**
 * Opens the picker with the words in.
 * @returns Nothing.
 */
function open(): void {
  render(
    <TemplateStylePicker open onOpenChange={() => {}} words='ready' added={new Set()} pending={new Set()} onPick={() => {}} onWriteOwn={null} />,
  );
}

describe('TemplateStylePicker', () => {
  it('scrolls the list back to its top when a category is pressed', () => {
    open();
    const viewport = screen.getByTestId('picker-style-impasto-oil').closest('[data-radix-scroll-area-viewport]') as HTMLElement;
    const scrollTo = vi.fn();
    Object.defineProperty(viewport, 'scrollTo', { configurable: true, value: scrollTo });
    fireEvent.click(screen.getByTestId('picker-category-print'));
    expect(scrollTo).toHaveBeenCalledWith({ top: 0 });
  });

  it('clamps a card\'s subject inside the box that keeps the space below it', () => {
    open();
    const clamped = screen.getByTestId('picker-style-impasto-oil').querySelector('.line-clamp-3');
    expect(clamped).not.toHaveClass('pb-2');
    expect(clamped?.parentElement).toHaveClass('pb-2');
  });
});
