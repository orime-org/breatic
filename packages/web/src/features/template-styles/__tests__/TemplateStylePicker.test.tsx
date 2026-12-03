// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The Document's big list of film styles (inner#2142): pressing a category
 * shows it from its first style (inner#2274).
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

});
