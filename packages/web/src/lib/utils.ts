// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { type ClassValue, clsx } from 'clsx';
import { extendTailwindMerge } from 'tailwind-merge';

/**
 * Register custom design-token radius keys with `tailwind-merge` so it
 * recognises them as part of the `borderRadius` group. Without this,
 * `cn('rounded-md', 'rounded-chrome')` would emit BOTH classes; the CSS
 * source order then decides which wins (here `.rounded-md` is generated
 * after `.rounded-chrome`, silently overriding the 6px chrome radius
 * with 12px — every chrome icon button visible regression).
 */
const customTwMerge = extendTailwindMerge({
  extend: {
    // The library lets a both-sides class override left and right only; ours
    // are written as start and end (inner#2466), and are overridden the same.
    conflictingClassGroups: {
      px: ['ps', 'pe'],
      mx: ['ms', 'me'],
      'inset-x': ['start', 'end'],
      'border-w-x': ['border-w-s', 'border-w-e'],
      'border-color-x': ['border-color-s', 'border-color-e'],
      'rounded-t': ['rounded-ss', 'rounded-se'],
      'rounded-b': ['rounded-es', 'rounded-ee'],
      'scroll-mx': ['scroll-ms', 'scroll-me'],
      'scroll-px': ['scroll-ps', 'scroll-pe'],
    },
    theme: {
      // Every `--radius-*` in tokens.css past Tailwind's own; a test reads
      // tokens.css and fails on one left out.
      radius: [
        'chrome',
        'chrome-sm',
        'content-xs',
        'content-sm',
        'content-md',
        'content-lg',
        'content-xl',
        // Floating overlay family — Sheet / Dialog / Popover. See
        // `--radius-overlay` in tokens.css (#385 + #387).
        'overlay',
      ],
      color: [
        // Active-state border color used by NewSpaceDialog selected
        // card + the ChatComposer box while its text has focus. See
        // `--color-active-border` in tokens.css (#388).
        'active-border',
        // Colour swatch outline, `--color-swatch-border` in tokens.css (#1536).
        'swatch-border',
      ],
    },
  },
});

/**
 * Combine class names with Tailwind conflict resolution.
 *
 * Wraps `clsx` (conditional class merging) + `tailwind-merge` (de-dup
 * conflicting Tailwind utilities, e.g. `px-2 px-4` → `px-4`). Used by every
 * shadcn primitive in `src/components/ui/`.
 * @param inputs - Class values (strings / arrays / objects / falsy).
 * @returns Merged class name string with Tailwind conflicts resolved.
 */
export function cn(...inputs: ClassValue[]): string {
  return customTwMerge(clsx(inputs));
}
