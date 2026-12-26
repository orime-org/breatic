// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * A page laid out right to left, for tests of what runs which way on it. A
 * test file mocks the shared list's lookup with {@link withPageDirection} and
 * a test turns the page over with {@link turnPageRightToLeft}.
 */

import { DirectionProvider } from '@radix-ui/react-direction';
import type * as React from 'react';
import { onTestFinished } from 'vitest';

import type * as SharedModule from '@breatic/shared';

/** Whether the interface language runs right to left for the running test. */
let rightToLeft = false;

/**
 * `@breatic/shared` whose languages all run right to left once a test has
 * turned the page over; every other test keeps the list's own directions.
 * @param actual - The real module.
 * @returns The module to mock it with.
 */
export function withPageDirection(actual: typeof SharedModule): typeof SharedModule {
  return { ...actual, directionOf: (locale) => (rightToLeft ? 'rtl' : actual.directionOf(locale)) };
}

/** Lay the page out right to left, as `activate()` does for such a language, until the test ends. */
export function turnPageRightToLeft(): void {
  rightToLeft = true;
  document.documentElement.dir = 'rtl';
  onTestFinished(() => {
    rightToLeft = false;
    document.documentElement.removeAttribute('dir');
  });
}

/**
 * What the app root wraps every page in: Radix's direction, which is right to
 * left on a page {@link turnPageRightToLeft} turned over.
 * @param props - Component props.
 * @param props.children - The page.
 * @returns The page under the root's provider.
 */
export function RightToLeftRoot({ children }: { children: React.ReactNode }): React.JSX.Element {
  return <DirectionProvider dir='rtl'>{children}</DirectionProvider>;
}

/**
 * The direction CSS lays an element out in: that of the nearest `dir`.
 * @param element - The element on the page.
 * @returns `ltr`, `rtl`, or null when nothing around it says.
 */
export function directionAt(element: Element): string | null {
  return element.closest('[dir]')?.getAttribute('dir') ?? null;
}

/**
 * Which way a horizontal slider runs: the direction it is laid out in, and the
 * edge Radix measures its first thumb from, where the smallest value sits.
 * @param slider - The slider, or anything holding exactly the slider's thumbs.
 * @returns Both.
 */
export function sliderRuns(slider: Element): { dir: string | null; from: 'left' | 'right' | null } {
  const thumb = slider.matches('[role="slider"]') ? slider : slider.querySelector('[role="slider"]');
  const place = thumb?.parentElement?.style;
  return { dir: directionAt(slider), from: place?.left ? 'left' : place?.right ? 'right' : null };
}
