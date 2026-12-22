// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * `cn` merges every radius the design tokens define: one it does not know
 * keeps both classes, and the CSS source order then picks the winner.
 */

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

import { cn } from '@web/lib/utils';

const css = readFileSync(resolve(import.meta.dirname, '../../theme/tokens.css'), 'utf8');
/** The radii Tailwind defines itself, which tailwind-merge already knows. */
const TAILWIND_RADII = new Set(['sm', 'md', 'lg', 'full']);
const radii = [...new Set([...css.matchAll(/--radius-([a-z0-9-]+[a-z0-9]):/g)].map((match) => match[1]!))].filter(
  (name) => !TAILWIND_RADII.has(name),
);

describe('cn', () => {
  it('reads the token radii', () => {
    expect(radii).toContain('chrome-sm');
  });

  it.each(radii)('lets rounded-%s replace another radius', (name) => {
    expect(cn('rounded-md', `rounded-${name}`)).toBe(`rounded-${name}`);
  });
});

/**
 * A class for both sides of an axis or edge, and the two it covers, written by
 * the side text starts and ends on (inner#2466). `ml-2 mx-4` merges to `mx-4`;
 * the logical classes the interface uses instead do the same.
 */
const BOTH_AND_ONE_SIDE = [
  ['px-4', 'ps-2', 'pe-3'],
  ['mx-4', 'ms-2', 'me-auto'],
  ['inset-x-4', 'inset-s-2', 'inset-e-3'],
  ['border-x-0', 'border-s', 'border-e'],
  ['border-x-border', 'border-s-foreground', 'border-e-active-border'],
  ['rounded-t-md', 'rounded-ss-lg', 'rounded-se-chrome'],
  ['rounded-b-md', 'rounded-es-lg', 'rounded-ee-chrome'],
  ['scroll-mx-4', 'scroll-ms-2', 'scroll-me-3'],
  ['scroll-px-4', 'scroll-ps-2', 'scroll-pe-3'],
] as const;

describe('cn on classes written by start and end', () => {
  it.each(BOTH_AND_ONE_SIDE)('%s replaces an earlier %s and %s', (both, start, end) => {
    // Each side alone, so one that is not replaced cannot hide behind the other.
    expect(cn(start, both)).toBe(both);
    expect(cn(end, both)).toBe(both);
    expect(cn(start, end, both)).toBe(both);
  });

  it.each(BOTH_AND_ONE_SIDE)('%s stays when a later %s or %s refines one side', (both, start, end) => {
    expect(cn(both, start)).toBe(`${both} ${start}`);
    expect(cn(both, end)).toBe(`${both} ${end}`);
  });

  it.each(BOTH_AND_ONE_SIDE)('beside %s, %s and %s are two sides and both stay', (_both, start, end) => {
    expect(cn(start, end)).toBe(`${start} ${end}`);
  });

  it('keeps ps-2 with pe-4, and px-2 with a later ps-4', () => {
    expect(cn('ps-2', 'pe-4')).toBe('ps-2 pe-4');
    expect(cn('px-2', 'ps-4')).toBe('px-2 ps-4');
  });

  it.each([
    // The other axis or edge, the other property, and a class of another state.
    ['ps-2', 'py-4'],
    ['ms-2', 'px-4'],
    ['inset-s-2', 'inset-y-4'],
    ['border-s-2', 'border-x-border'],
    ['border-s-border', 'border-x-2'],
    ['rounded-ss-lg', 'rounded-b-md'],
    ['rounded-es-lg', 'rounded-t-md'],
    ['hover:ps-2', 'px-4'],
  ])('keeps %s with a later %s, which covers something else', (first, second) => {
    expect(cn(first, second)).toBe(`${first} ${second}`);
  });

  it('replaces within one state', () => {
    expect(cn('hover:ps-2', 'hover:px-4')).toBe('hover:px-4');
  });
});
