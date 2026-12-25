// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The side an overlay opens on, `side='left'` or `side='right'`, is written for
 * a page that runs left to right. Radix takes it as a side of the screen
 * whatever the direction, so the four overlays that take one swap it where the
 * region around their trigger runs right to left. A region that stays left to
 * right (a canvas, a timeline) keeps the side as written.
 */

import type * as React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';

import { DirectionRegion } from '@web/components/DirectionRegion';
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from '@web/components/ui/dropdown-menu';
import { HoverCard, HoverCardContent, HoverCardTrigger } from '@web/components/ui/hover-card';
import { Popover, PopoverContent, PopoverTrigger } from '@web/components/ui/popover';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@web/components/ui/tooltip';
import { RightToLeftRoot, turnPageRightToLeft } from '@web/test-utils/right-to-left';

vi.mock('@breatic/shared', async (importOriginal) =>
  (await import('@web/test-utils/right-to-left')).withPageDirection(await importOriginal()));

type Side = 'left' | 'right';

/** Each overlay, open. jsdom measures every box at zero, so none is let move away from the window's edge. */
const OVERLAYS: readonly { name: string; open: (side: Side) => React.JSX.Element }[] = [
  { name: 'a tooltip', open: (side) => (
    <TooltipProvider><Tooltip open><TooltipTrigger>target</TooltipTrigger><TooltipContent portal side={side} avoidCollisions={false} data-testid='content'>Undo</TooltipContent></Tooltip></TooltipProvider>
  ) },
  { name: 'a popover', open: (side) => (
    <Popover open><PopoverTrigger>target</PopoverTrigger><PopoverContent side={side} avoidCollisions={false} data-testid='content'>Settings</PopoverContent></Popover>
  ) },
  { name: 'a dropdown menu', open: (side) => (
    <DropdownMenu open><DropdownMenuTrigger>target</DropdownMenuTrigger><DropdownMenuContent side={side} avoidCollisions={false} data-testid='content'>Rows</DropdownMenuContent></DropdownMenu>
  ) },
  { name: 'a hover card', open: (side) => (
    <HoverCard open><HoverCardTrigger>target</HoverCardTrigger><HoverCardContent side={side} avoidCollisions={false} data-testid='content'>Preview</HoverCardContent></HoverCard>
  ) },
];

describe.each(OVERLAYS)('$name on a page laid out right to left', ({ open }) => {
  it.each([
    ['rtl', 'right', 'left'],
    ['rtl', 'left', 'right'],
    ['ltr', 'right', 'right'],
  ] as const)('in an %s region, written %s, opens on the %s', async (dir, written, opened) => {
    turnPageRightToLeft();
    render(<RightToLeftRoot><DirectionRegion dir={dir}>{open(written)}</DirectionRegion></RightToLeftRoot>);
    expect((await screen.findByTestId('content')).getAttribute('data-side')).toBe(opened);
  });
});
