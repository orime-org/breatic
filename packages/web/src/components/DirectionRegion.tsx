// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { DirectionProvider } from '@radix-ui/react-direction';
import { Slot } from '@radix-ui/react-slot';
import * as React from 'react';

import { directionOf, getLocale } from '@breatic/shared';

import { useTranslation } from '@web/i18n/use-translation';

/** The direction a region runs in; `interface` is the interface language's own. */
type RegionDirection = 'ltr' | 'rtl' | 'interface';

interface DirectionRegionProps extends Omit<React.ComponentPropsWithoutRef<'div'>, 'dir'> {
  /** The direction of the region. */
  readonly dir: RegionDirection;
  /** Puts the direction on the only child in place of a div of its own. */
  readonly asChild?: boolean;
}

/**
 * The direction the interface language runs in, following a language switch.
 * @returns The direction.
 */
export function useInterfaceDirection(): 'ltr' | 'rtl' {
  useTranslation();
  return directionOf(getLocale());
}

/**
 * A region with a text direction of its own (inner#2466). What has a left and
 * a right whatever the language (the canvas, a timeline, media controls, a
 * picture's coordinates) is an `ltr` region, and the interface's own panels
 * and menus inside one are `interface` regions. It sets both halves of a
 * direction: the DOM `dir`, which CSS reads, and Radix's provider, which is
 * all Radix reads.
 */
export const DirectionRegion = React.forwardRef<HTMLDivElement, DirectionRegionProps>(
  function DirectionRegion({ dir, asChild = false, ...props }, ref) {
    const interfaceDirection = useInterfaceDirection();
    const direction = dir === 'interface' ? interfaceDirection : dir;
    const Element = asChild ? Slot : 'div';
    return (
      <DirectionProvider dir={direction}>
        <Element ref={ref} dir={direction} {...props} />
      </DirectionProvider>
    );
  },
);
