// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AlertDialog, AlertDialogContent, AlertDialogTitle } from '@web/components/ui/alert-dialog';
import { Dialog, DialogContent, DialogTitle } from '@web/components/ui/dialog';
import { Popover, PopoverContent, PopoverTrigger } from '@web/components/ui/popover';
import { Sheet, SheetContent, SheetTitle } from '@web/components/ui/sheet';

/** Radix arms its outside-press listener on a timeout, after each change of what is open. */
const armed = (): Promise<void> => act(() => new Promise<void>((resolve) => setTimeout(resolve, 0)));

const UNDER = {
  Dialog: (onOpenChange: (open: boolean) => void) => (
    <Dialog open onOpenChange={onOpenChange}><DialogContent aria-describedby={undefined}><DialogTitle>Under</DialogTitle></DialogContent></Dialog>
  ),
  Sheet: (onOpenChange: (open: boolean) => void) => (
    <Sheet open modal onOpenChange={onOpenChange}><SheetContent withOverlay aria-describedby={undefined}><SheetTitle>Under</SheetTitle></SheetContent></Sheet>
  ),
  Popover: (onOpenChange: (open: boolean) => void) => (
    <Popover open onOpenChange={onOpenChange}><PopoverTrigger>Open</PopoverTrigger><PopoverContent>Under</PopoverContent></Popover>
  ),
};

const OVER = {
  Dialog: (open: boolean) => (
    <Dialog open={open}><DialogContent aria-describedby={undefined} data-testid='over'><DialogTitle>Over</DialogTitle></DialogContent></Dialog>
  ),
  AlertDialog: (open: boolean) => (
    <AlertDialog open={open}><AlertDialogContent aria-describedby={undefined} data-testid='over'><AlertDialogTitle>Over</AlertDialogTitle></AlertDialogContent></AlertDialog>
  ),
};

// Radix keeps what is closing on the page for as long as its exit animation runs, which jsdom does not.
beforeEach(() => {
  const real = window.getComputedStyle.bind(window);
  vi.spyOn(window, 'getComputedStyle').mockImplementation((element, pseudo) => {
    const style = real(element, pseudo);
    // Radix reads this one object again on every change, as the live styles of a browser.
    return new Proxy(style, { get: (target, key) => {
      const state = element.getAttribute('data-state');
      if (key === 'animationName' && state !== null) return state === 'closed' ? 'exit' : 'enter';
      const value = Reflect.get(target, key) as unknown;
      return typeof value === 'function' ? value.bind(target) as unknown : value;
    } });
  });
});
afterEach(() => vi.restoreAllMocks());

describe.each(Object.keys(UNDER) as (keyof typeof UNDER)[])('a %s under a dialog that is fading out', (under) => {
  it.each(Object.keys(OVER) as (keyof typeof OVER)[])('stays open on a second press on that %s or its backdrop, and closes on a press on the page', async (over) => {
    const onOpenChange = vi.fn();
    const draw = (open: boolean): React.JSX.Element => <><p>page</p>{UNDER[under](onOpenChange)}{OVER[over](open)}</>;
    const view = render(draw(true));
    await armed();
    view.rerender(draw(false));
    await armed();
    onOpenChange.mockClear();
    const fading = screen.getByTestId('over');
    expect(fading).toHaveAttribute('data-state', 'closed');
    const backdrop = [...document.body.children].find((element) => element.contains(fading))!;

    fireEvent.pointerDown(fading);
    fireEvent.pointerDown(backdrop);
    expect(onOpenChange).not.toHaveBeenCalled();
    fireEvent.pointerDown(screen.getByText('page'));
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });
});
