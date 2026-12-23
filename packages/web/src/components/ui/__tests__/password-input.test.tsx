// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The room a password box keeps for its show button (inner#2466). The button
 * stands at the end of the page's line, while a box with something typed in it
 * runs the way its text does, and a password is mostly Latin letters: the room
 * is on the button's side whatever is typed.
 */

import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { setLocale } from '@breatic/shared';

import { DirectionRegion } from '@web/components/DirectionRegion';
import { PasswordInput } from '@web/components/ui/password-input';

/**
 * Renders the box with a typed password.
 * @param locale - The interface language.
 * @param className - Classes of the caller's own.
 * @returns The input.
 */
function box(locale: 'en' | 'ar', className?: string): HTMLElement {
  setLocale(locale);
  render(<DirectionRegion dir='interface'><PasswordInput aria-label='Password' defaultValue='abcdefgh' className={className} /></DirectionRegion>);
  return screen.getByLabelText('Password');
}

describe('the room for the show button of a password box', () => {
  it('is on the right on a page that runs left to right', () => {
    const input = box('en');
    expect(input).toHaveClass('pr-9');
    expect(input).not.toHaveClass('pl-9');
  });

  it('is on the left on a page that runs right to left', () => {
    const input = box('ar');
    expect(input).toHaveClass('pl-9');
    expect(input).not.toHaveClass('pr-9');
  });

  it.each(['en', 'ar'] as const)('never follows the direction of the typed text (%s)', (locale) => {
    expect(box(locale)).not.toHaveClass('pe-9');
  });

  it('keeps the button at the end of the page’s line', () => {
    box('ar');
    expect(screen.getByRole('button', { name: 'Show password' })).toHaveClass('inset-e-2');
  });

  it('keeps the classes a caller adds', () => {
    expect(box('ar', 'h-12')).toHaveClass('h-12', 'pl-9');
  });
});
