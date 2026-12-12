// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * inner#2291 design 7.2: in a region whose content the user may edit, losing that right puts away whatever is open of
 * the seven overlay primitives and says so once; what is opened while the user may not edit, and everything outside
 * such a region, is left alone.
 */

import * as React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import { t } from '@breatic/shared';

import { AlertDialog, AlertDialogContent, AlertDialogTitle, AlertDialogTrigger } from '@web/components/ui/alert-dialog';
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuTrigger } from '@web/components/ui/context-menu';
import { Dialog, DialogContent, DialogTitle, DialogTrigger } from '@web/components/ui/dialog';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@web/components/ui/dropdown-menu';
import { Popover, PopoverContent, PopoverTrigger } from '@web/components/ui/popover';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@web/components/ui/select';
import { Sheet, SheetContent, SheetTitle, SheetTrigger } from '@web/components/ui/sheet';
import { Toaster } from '@web/components/ui/sonner';
import { EditRightProvider, useEditRight, useEditRightLost } from '@web/lib/edit-right';
import { toast } from '@web/lib/toast';

/** What the primitive's root takes: nothing when it keeps its own open state. */
interface RootProps {
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
}
type Surface = (props: RootProps) => React.JSX.Element;

const pressable = <button type='button' data-testid='trigger'>Open</button>;

const SURFACES: ReadonlyArray<[string, Surface]> = [
  ['Dialog', (root) => <Dialog {...root}><DialogTrigger asChild>{pressable}</DialogTrigger>
    <DialogContent data-testid='surface' aria-describedby={undefined}><DialogTitle>Title</DialogTitle></DialogContent></Dialog>],
  ['AlertDialog', (root) => <AlertDialog {...root}><AlertDialogTrigger asChild>{pressable}</AlertDialogTrigger>
    <AlertDialogContent data-testid='surface' aria-describedby={undefined}><AlertDialogTitle>Title</AlertDialogTitle></AlertDialogContent></AlertDialog>],
  ['Sheet', (root) => <Sheet {...root} modal><SheetTrigger asChild>{pressable}</SheetTrigger>
    <SheetContent data-testid='surface' aria-describedby={undefined}><SheetTitle>Title</SheetTitle></SheetContent></Sheet>],
  ['Popover', (root) => <Popover {...root}><PopoverTrigger asChild>{pressable}</PopoverTrigger>
    <PopoverContent data-testid='surface'>Inside</PopoverContent></Popover>],
  ['DropdownMenu', (root) => <DropdownMenu {...root}><DropdownMenuTrigger asChild>{pressable}</DropdownMenuTrigger>
    <DropdownMenuContent data-testid='surface'><DropdownMenuItem>Inside</DropdownMenuItem></DropdownMenuContent></DropdownMenu>],
  ['ContextMenu', (root) => <ContextMenu {...root}><ContextMenuTrigger asChild>{pressable}</ContextMenuTrigger>
    <ContextMenuContent data-testid='surface'><ContextMenuItem>Inside</ContextMenuItem></ContextMenuContent></ContextMenu>],
  ['Select', (root) => <Select {...root}><SelectTrigger data-testid='trigger'><SelectValue placeholder='Pick' /></SelectTrigger>
    <SelectContent data-testid='surface'><SelectItem value='a'>Inside</SelectItem></SelectContent></Select>],
];

/** What an owner of an overlay was told, and how to close it from the owner's side. */
interface Held {
  told: boolean[];
  close: () => void;
}

/**
 * An owner that holds an overlay's open state.
 * @param props - The owner.
 * @param props.surface - The overlay.
 * @param props.held - Where it records what it was told.
 * @param props.waiting - Whether it keeps the overlay open when asked to close, as one waiting for the server does.
 * @returns The overlay.
 */
function Owner({ surface: SurfaceOf, held, waiting = false }: { surface: Surface; held: Held; waiting?: boolean }): React.JSX.Element {
  const [open, setOpen] = React.useState(false);
  held.close = () => setOpen(false);
  return <SurfaceOf open={open} onOpenChange={(next) => {
    held.told.push(next);
    if (next || !waiting) setOpen(next);
  }} />;
}

/**
 * Render a tree inside a region.
 * @param children - The tree.
 * @param mayEdit - Whether the user may edit it to begin with.
 * @returns A setter for whether the user may edit it.
 */
function inRegion(children: React.ReactNode, mayEdit = true): (mayEdit: boolean) => void {
  const tree = (value: boolean): React.JSX.Element => <EditRightProvider value={value}>{children}</EditRightProvider>;
  const { rerender } = render(tree(mayEdit));
  return (value) => rerender(tree(value));
}

/** Open the overlay the way the user does. */
async function openByHand(): Promise<void> {
  const trigger = screen.getByTestId('trigger');
  await userEvent.setup().click(trigger);
  // A context menu answers the other button.
  if (screen.queryByTestId('surface') === null) fireEvent.contextMenu(trigger);
  expect(await screen.findByTestId('surface')).toBeInTheDocument();
}

const surface = (): HTMLElement | null => screen.queryByTestId('surface');

let warning: MockInstance<typeof toast.warning>;
beforeEach(() => {
  vi.restoreAllMocks();
  warning = vi.spyOn(toast, 'warning').mockReturnValue('t');
});
/** Every different notice the user was given. */
const notices = (): unknown[] => [...new Set(warning.mock.calls.map(([message]) => message))];

describe.each(SURFACES)('%s in a region whose right to edit is lost', (_, SurfaceOf) => {
  it('closes, tells its owner and says why', async () => {
    const held: Held = { told: [], close: () => undefined };
    const setMayEdit = inRegion(<Owner surface={SurfaceOf} held={held} />);
    await openByHand();
    held.told.length = 0;
    setMayEdit(false);
    expect(surface()).toBeNull();
    expect(held.told).toEqual([false]);
    expect(notices()).toEqual([t('project.editRightLost')]);
  });

  it('closes when it keeps its own open state, and stays closed once the right is back', async () => {
    const setMayEdit = inRegion(<SurfaceOf />);
    await openByHand();
    setMayEdit(false);
    expect(surface()).toBeNull();
    expect(notices()).toEqual([t('project.editRightLost')]);
    setMayEdit(true);
    expect(surface()).toBeNull();
  });

  it('is off the screen while its owner keeps it open, and back on it once the right is', async () => {
    const held: Held = { told: [], close: () => undefined };
    const setMayEdit = inRegion(<Owner surface={SurfaceOf} held={held} waiting />);
    await openByHand();
    setMayEdit(false);
    expect(surface()).toBeNull();
    expect(held.told.at(-1)).toBe(false);
    setMayEdit(true);
    expect(await screen.findByTestId('surface')).toBeInTheDocument();
  });

  it('leaves what was behind it open to the pointer while its owner keeps it open', async () => {
    const pressed = vi.fn();
    const held: Held = { told: [], close: () => undefined };
    const setMayEdit = inRegion(<><Owner surface={SurfaceOf} held={held} waiting /><button type='button' data-testid='behind' onClick={pressed}>Behind</button></>);
    await openByHand();
    setMayEdit(false);
    expect(surface()).toBeNull();
    await userEvent.setup().click(screen.getByTestId('behind'));
    expect(pressed).toHaveBeenCalledTimes(1);
  });

  it('stays closed once the right is back when its owner closed it meanwhile', async () => {
    const held: Held = { told: [], close: () => undefined };
    const setMayEdit = inRegion(<Owner surface={SurfaceOf} held={held} waiting />);
    await openByHand();
    setMayEdit(false);
    expect(surface()).toBeNull();
    act(() => held.close());
    setMayEdit(true);
    expect(surface()).toBeNull();
  });

  it.each([
    ['one its owner holds open', true],
    ['one that keeps its own open state', false],
  ])('opens again afterwards and stays, and closes the next time the right is lost: %s', async (__, owned) => {
    const held: Held = { told: [], close: () => undefined };
    const setMayEdit = inRegion(owned ? <Owner surface={SurfaceOf} held={held} /> : <SurfaceOf />);
    await openByHand();
    setMayEdit(false);
    expect(surface()).toBeNull();
    held.told.length = 0;
    await openByHand();
    setMayEdit(false);
    expect(surface()).toBeInTheDocument();
    expect(held.told).toEqual(owned ? [true] : []);
    setMayEdit(true);
    expect(surface()).toBeInTheDocument();
    setMayEdit(false);
    expect(surface()).toBeNull();
  });

  it('closes when the right was lost while its Space was hidden', async () => {
    const held: Held = { told: [], close: () => undefined };
    const tree = (mayEdit: boolean, mode: 'visible' | 'hidden'): React.JSX.Element => (
      <EditRightProvider value={mayEdit}><React.Activity mode={mode}><Owner surface={SurfaceOf} held={held} /></React.Activity></EditRightProvider>
    );
    const { rerender } = render(tree(true, 'visible'));
    await openByHand();
    rerender(tree(true, 'hidden'));
    rerender(tree(false, 'hidden'));
    rerender(tree(false, 'visible'));
    await waitFor(() => expect(surface()).toBeNull());
  });

  it('closes when the right went and came back while its Space was hidden', async () => {
    const held: Held = { told: [], close: () => undefined };
    const tree = (mayEdit: boolean, mode: 'visible' | 'hidden'): React.JSX.Element => (
      <EditRightProvider value={mayEdit}><React.Activity mode={mode}><Owner surface={SurfaceOf} held={held} /></React.Activity></EditRightProvider>
    );
    const { rerender } = render(tree(true, 'visible'));
    await openByHand();
    held.told.length = 0;
    rerender(tree(true, 'hidden'));
    rerender(tree(false, 'hidden'));
    rerender(tree(true, 'hidden'));
    rerender(tree(true, 'visible'));
    await waitFor(() => expect(surface()).toBeNull());
    expect(held.told.at(-1)).toBe(false);
    expect(notices()).toEqual([t('project.editRightLost')]);
  });

  // Controls: they pass without the behaviour, and keep it from reaching further.
  it('control: opens and stays while the user may not edit', async () => {
    const setMayEdit = inRegion(<SurfaceOf />, false);
    await openByHand();
    setMayEdit(false);
    expect(surface()).toBeInTheDocument();
    expect(warning).not.toHaveBeenCalled();
  });

  it('control: stays outside any region', async () => {
    const held: Held = { told: [], close: () => undefined };
    const tree = (mayEdit: boolean): React.JSX.Element => <><EditRightProvider value={mayEdit}><p>Region</p></EditRightProvider><Owner surface={SurfaceOf} held={held} /></>;
    const { rerender } = render(tree(true));
    await openByHand();
    rerender(tree(false));
    expect(surface()).toBeInTheDocument();
    expect(held.told).toEqual([true]);
    expect(warning).not.toHaveBeenCalled();
  });

  it('control: leaves what it opens from standing', async () => {
    const setMayEdit = inRegion(<SurfaceOf />);
    const trigger = screen.getByTestId('trigger');
    await openByHand();
    setMayEdit(false);
    setMayEdit(true);
    expect(screen.getByTestId('trigger')).toBe(trigger);
  });
});

describe('several overlays open when the right to edit is lost', () => {
  const ui = userEvent.setup();

  it('closes a menu inside a popover inside a dialog, with one notice on the screen', async () => {
    warning.mockRestore();
    render(<Toaster />);
    const setMayEdit = inRegion(
      <Dialog>
        <DialogTrigger asChild><button type='button'>Dialog</button></DialogTrigger>
        <DialogContent data-testid='dialog' aria-describedby={undefined}>
          <DialogTitle>Title</DialogTitle>
          <Popover>
            <PopoverTrigger asChild><button type='button'>Popover</button></PopoverTrigger>
            <PopoverContent data-testid='popover'>
              <DropdownMenu>
                <DropdownMenuTrigger asChild><button type='button'>Menu</button></DropdownMenuTrigger>
                <DropdownMenuContent data-testid='menu'><DropdownMenuItem>Inside</DropdownMenuItem></DropdownMenuContent>
              </DropdownMenu>
            </PopoverContent>
          </Popover>
        </DialogContent>
      </Dialog>,
    );
    await ui.click(screen.getByText('Dialog'));
    await ui.click(await screen.findByText('Popover'));
    await ui.click(await screen.findByText('Menu'));
    await screen.findByTestId('menu');
    setMayEdit(false);
    for (const id of ['menu', 'popover', 'dialog']) expect(screen.queryByTestId(id)).toBeNull();
    await waitFor(() => expect(document.querySelectorAll('[data-sonner-toast]')).toHaveLength(1));
    const shown = document.querySelector('[data-sonner-toast]');
    expect(shown).toHaveAttribute('data-type', 'warning');
    expect(shown).toHaveTextContent('You can no longer edit this Project.');
  });

  // The inner one goes down with the outer one, but its state is its owner's: left open there, it would come up by
  // itself the next time the outer one is opened.
  it('tells the owner of one inside another too', async () => {
    const outer: boolean[] = [];
    const inner: boolean[] = [];
    /** Holds both open states outside what the sheet shows. */
    function Both(): React.JSX.Element {
      const [sheet, setSheet] = React.useState(false);
      const [confirm, setConfirm] = React.useState(false);
      return <Sheet modal open={sheet} onOpenChange={(next) => { outer.push(next); setSheet(next); }}>
        <SheetTrigger asChild><button type='button'>Sheet</button></SheetTrigger>
        <SheetContent data-testid='sheet' aria-describedby={undefined}>
          <SheetTitle>Title</SheetTitle>
          <AlertDialog open={confirm} onOpenChange={(next) => { inner.push(next); setConfirm(next); }}>
            <AlertDialogTrigger asChild><button type='button'>Delete</button></AlertDialogTrigger>
            <AlertDialogContent data-testid='confirm' aria-describedby={undefined}><AlertDialogTitle>Sure?</AlertDialogTitle></AlertDialogContent>
          </AlertDialog>
        </SheetContent>
      </Sheet>;
    }
    const setMayEdit = inRegion(<Both />);
    await ui.click(screen.getByText('Sheet'));
    await ui.click(await screen.findByText('Delete'));
    await screen.findByTestId('confirm');
    setMayEdit(false);
    expect(screen.queryByTestId('confirm')).toBeNull();
    expect(screen.queryByTestId('sheet')).toBeNull();
    expect(outer).toEqual([true, false]);
    expect(inner).toEqual([true, false]);
    await ui.click(screen.getByText('Sheet'));
    await screen.findByTestId('sheet');
    expect(screen.queryByTestId('confirm')).toBeNull();
  });

  it('control: says nothing when nothing is open', () => {
    const setMayEdit = inRegion(<>{SURFACES.map(([name, SurfaceOf]) => <SurfaceOf key={name} />)}</>);
    setMayEdit(false);
    expect(warning).not.toHaveBeenCalled();
  });

  it('says nothing when only what was opened after the loss is open as the right comes back', async () => {
    const setMayEdit = inRegion(<Popover><PopoverTrigger asChild>{pressable}</PopoverTrigger><PopoverContent data-testid='surface'>Inside</PopoverContent></Popover>);
    await openByHand();
    setMayEdit(false);
    expect(notices()).toEqual([t('project.editRightLost')]);
    warning.mockClear();
    await openByHand();
    setMayEdit(true);
    expect(warning).not.toHaveBeenCalled();
  });
});

// inner#2291 design 7.2, "tell first, read-only after": the Project page hands the Space region its read-only flag one
// render after the right to edit (`ProjectPage.tsx`, the `space` state set in a layout effect); what refuses writes
// follows that flag and the live right (`useEditRight`). An owner that commits on close must find the writes already
// refused when it is told, or it writes what the user never confirmed.
describe('the owner of an overlay when the right to edit is lost while writes follow the region one render late', () => {
  /** What refuses writes in the region, as the 3D session, the editors and the canvas do. */
  const guard = { readOnly: false };

  /**
   * Refuses writes once the region or the live right says read-only, switching as early as a layout effect can.
   * @param props - The region.
   * @param props.readOnly - Whether the region is read-only.
   * @returns Nothing.
   */
  function Guard({ readOnly }: { readOnly: boolean }): null {
    const right = useEditRight();
    React.useLayoutEffect(() => {
      guard.readOnly = readOnly || right === false;
    }, [readOnly, right]);
    return null;
  }

  /**
   * The region as the Project page lays it out: the right to edit at once, the read-only flag one render later.
   * @param props - The region.
   * @param props.mayEdit - Whether the user may edit.
   * @param props.children - The overlay's owner, before the guard as a Space body comes before its session's lifetime.
   * @returns The region.
   */
  function Region({ mayEdit, children }: { mayEdit: boolean; children: React.ReactNode }): React.JSX.Element {
    const [shown, setShown] = React.useState(mayEdit);
    React.useLayoutEffect(() => {
      setShown(mayEdit);
    }, [mayEdit]);
    return <EditRightProvider value={mayEdit}>{children}<Guard readOnly={!shown} /></EditRightProvider>;
  }

  it.each(SURFACES)('%s: tells its owner it closed only once writes are refused', async (_, SurfaceOf) => {
    guard.readOnly = false;
    const told: Array<{ open: boolean; refused: boolean }> = [];
    /** Holds the overlay's open state and notes, when told, whether writes are refused. */
    function Committing(): React.JSX.Element {
      const [open, setOpen] = React.useState(false);
      return <SurfaceOf open={open} onOpenChange={(next) => {
        told.push({ open: next, refused: guard.readOnly });
        setOpen(next);
      }} />;
    }
    const { rerender } = render(<Region mayEdit><Committing /></Region>);
    await openByHand();
    told.length = 0;
    rerender(<Region mayEdit={false}><Committing /></Region>);
    expect(surface()).toBeNull();
    expect(guard.readOnly).toBe(true);
    expect(told).toEqual([{ open: false, refused: true }]);
  });

  it.each(SURFACES)('%s: tells a listener of one that keeps its own state only once writes are refused', async (_, SurfaceOf) => {
    guard.readOnly = false;
    const told: Array<{ open: boolean; refused: boolean }> = [];
    /**
     * Note, when told, whether writes are refused.
     * @param next - Whether it is open.
     */
    const listen = (next: boolean): void => {
      told.push({ open: next, refused: guard.readOnly });
    };
    const { rerender } = render(<Region mayEdit><SurfaceOf onOpenChange={listen} /></Region>);
    await openByHand();
    told.length = 0;
    rerender(<Region mayEdit={false}><SurfaceOf onOpenChange={listen} /></Region>);
    await waitFor(() => expect(told).toEqual([{ open: false, refused: true }]));
    expect(surface()).toBeNull();
  });
});

// inner#2291 design 7.2: a loss of the right to edit is an event. A Space hidden at the time hears of it when it shows
// again, even if the right has come back meanwhile; a hidden Space runs no effects, so it cannot notice on its own.
describe('a loss of the right to edit while the Space is hidden', () => {
  /**
   * Answers the loss of the right to edit.
   * @param props - The consumer.
   * @param props.onLost - What it does on a loss.
   * @returns Nothing.
   */
  function Consumer({ onLost }: { onLost: () => boolean }): null {
    useEditRightLost(onLost);
    return null;
  }

  /**
   * Walk the region through each step in turn.
   * @param steps - Whether the user may edit and whether the Space shows, step by step; the first renders it.
   * @returns What the consumer was asked to answer.
   */
  function walk(steps: ReadonlyArray<[boolean, 'visible' | 'hidden']>): MockInstance<() => boolean> {
    const onLost = vi.fn(() => false);
    const tree = ([mayEdit, mode]: [boolean, 'visible' | 'hidden']): React.JSX.Element => (
      <EditRightProvider value={mayEdit}><React.Activity mode={mode}><Consumer onLost={onLost} /></React.Activity></EditRightProvider>
    );
    const [first, ...rest] = steps;
    if (first === undefined) throw new Error('no steps');
    const { rerender } = render(tree(first));
    for (const step of rest) rerender(tree(step));
    return onLost;
  }

  it('answers a loss once on showing again when the right came back while hidden', () => {
    const onLost = walk([[true, 'visible'], [true, 'hidden'], [false, 'hidden'], [true, 'hidden'], [true, 'visible']]);
    expect(onLost).toHaveBeenCalledTimes(1);
  });

  it('control: answers a loss still in force on showing again once', () => {
    const onLost = walk([[true, 'visible'], [true, 'hidden'], [false, 'hidden'], [false, 'visible']]);
    expect(onLost).toHaveBeenCalledTimes(1);
  });

  it('control: answers nothing on showing again with no loss', () => {
    const onLost = walk([[true, 'visible'], [true, 'hidden'], [true, 'visible']]);
    expect(onLost).not.toHaveBeenCalled();
  });
});
