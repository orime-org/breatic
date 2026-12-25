// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * A region of the page with a text direction of its own (inner#2466 design
 * 5.2): the canvas and the media controls stay left to right on a page laid
 * out right to left, and the chrome floating over them takes the interface's
 * direction back.
 *
 * CSS reads the DOM `dir`; Radix reads only its own provider. The Radix half
 * is proved with the real primitives, because each reads the direction through
 * whichever copy of `@radix-ui/react-direction` it was installed with.
 */

import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { setLocale } from '@breatic/shared';
import type * as SharedModule from '@breatic/shared';

import { DirectionRegion } from '@web/components/DirectionRegion';
import { AlertDialog, AlertDialogContent, AlertDialogDescription, AlertDialogTitle } from '@web/components/ui/alert-dialog';
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuTrigger } from '@web/components/ui/context-menu';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@web/components/ui/dialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from '@web/components/ui/dropdown-menu';
import { HoverCard, HoverCardContent, HoverCardTrigger } from '@web/components/ui/hover-card';
import { Popover, PopoverContent, PopoverTrigger } from '@web/components/ui/popover';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@web/components/ui/select';
import { Sheet, SheetContent, SheetDescription, SheetTitle } from '@web/components/ui/sheet';
import { Slider } from '@web/components/ui/slider';
import { Tabs, TabsList, TabsTrigger } from '@web/components/ui/tabs';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@web/components/ui/tooltip';

/** The locales a case has written right to left, whichever the list says are. */
const h = vi.hoisted(() => ({ rightToLeft: new Set<string>() }));

vi.mock('@breatic/shared', async (importOriginal) => ({
  ...(await importOriginal<typeof SharedModule>()),
  directionOf: (locale: string) => (h.rightToLeft.has(locale) ? 'rtl' : 'ltr'),
}));

beforeEach(() => {
  h.rightToLeft.clear();
  h.rightToLeft.add('ja');
});

afterEach(() => {
  document.documentElement.removeAttribute('dir');
});

/**
 * Switch the interface language while components are mounted.
 * @param locale - The language to switch to; only `ja` runs right to left here.
 */
function switchTo(locale: string): void {
  act(() => setLocale(locale));
}

describe('the element DirectionRegion draws', () => {
  it.each(['ltr', 'rtl'] as const)('is a div running %s, with its children inside', (dir) => {
    const { container } = render(<DirectionRegion dir={dir}><p>inside</p></DirectionRegion>);
    expect(container.children).toHaveLength(1);
    const region = container.firstElementChild;
    expect(region?.tagName).toBe('DIV');
    expect(region?.getAttribute('dir')).toBe(dir);
    expect(region?.children).toHaveLength(1);
    expect(region?.firstElementChild).toBe(screen.getByText('inside'));
  });

  it('takes a div’s own attributes, its events and a ref', async () => {
    const onClick = vi.fn();
    const ref = React.createRef<HTMLDivElement>();
    render(
      <DirectionRegion ref={ref} dir='rtl' id='stage' data-testid='region' className='relative flex' style={{ width: 40 }} onClick={onClick}>
        inside
      </DirectionRegion>,
    );
    const region = screen.getByTestId('region');
    expect(region).toHaveAttribute('id', 'stage');
    expect(region).toHaveAttribute('class', 'relative flex');
    expect(region.style.width).toBe('40px');
    expect(ref.current).toBe(region);
    await userEvent.setup().click(region);
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it('asChild puts the direction on its child and draws nothing of its own', () => {
    const ref = React.createRef<HTMLDivElement>();
    const { container } = render(
      <DirectionRegion ref={ref} asChild dir='rtl' className='relative'>
        <section id='stage' className='flex'>inside</section>
      </DirectionRegion>,
    );
    expect(container.children).toHaveLength(1);
    const child = container.firstElementChild;
    expect(child?.tagName).toBe('SECTION');
    expect(child?.getAttribute('dir')).toBe('rtl');
    expect(child).toHaveAttribute('id', 'stage');
    expect(child).toHaveTextContent('inside');
    // As Radix's own `asChild`: what the region is given joins what the child has.
    expect(child).toHaveClass('relative', 'flex');
    expect(ref.current).toBe(child);
  });
});

describe('a region that runs with the interface', () => {
  it.each([
    ['en', 'ltr'],
    ['ja', 'rtl'],
  ] as const)('takes the direction of %s: %s', (locale, dir) => {
    setLocale(locale);
    render(<DirectionRegion dir='interface' data-testid='region' />);
    expect(screen.getByTestId('region')).toHaveAttribute('dir', dir);
  });

  it('turns over with a language switch and back, keeping what is mounted in it', async () => {
    const user = userEvent.setup();
    render(<DirectionRegion dir='interface' data-testid='region'><Slider aria-label='Volume' defaultValue={[50]} /></DirectionRegion>);
    const region = screen.getByTestId('region');
    const thumb = screen.getByRole('slider');
    act(() => thumb.focus());

    switchTo('ja');
    expect(region).toHaveAttribute('dir', 'rtl');
    // Still the focused thumb of before the switch: a remounted one would not hear the key.
    await user.keyboard('{ArrowLeft}');
    expect(thumb).toHaveAttribute('aria-valuenow', '51');

    switchTo('en');
    expect(region).toHaveAttribute('dir', 'ltr');
    await user.keyboard('{ArrowLeft}');
    expect(thumb).toHaveAttribute('aria-valuenow', '50');
    expect(region).toBeInTheDocument();
  });

  it('turns over with asChild too', () => {
    render(<DirectionRegion asChild dir='interface'><section data-testid='region' /></DirectionRegion>);
    switchTo('ja');
    expect(screen.getByTestId('region')).toHaveAttribute('dir', 'rtl');
  });

  it('leaves a region with a direction of its own as it is', () => {
    render(<DirectionRegion dir='ltr' data-testid='region' />);
    switchTo('ja');
    expect(screen.getByTestId('region')).toHaveAttribute('dir', 'ltr');
  });
});

/** A region's direction and the opposite one around it, as media controls sit on an Arabic page. */
const OPPOSED = [
  ['ltr', 'rtl'],
  ['rtl', 'ltr'],
] as const;

/** The key that points forward in each direction, and the one that points back. */
const KEYS = {
  ltr: { forward: '{ArrowRight}', back: '{ArrowLeft}' },
  rtl: { forward: '{ArrowLeft}', back: '{ArrowRight}' },
} as const;

/**
 * Render controls in a region that sits inside a region of another direction.
 * @param inner - The direction of the region around the controls.
 * @param outer - The direction of the region around that one.
 * @param children - The controls.
 */
function renderNested(inner: 'ltr' | 'rtl' | 'interface', outer: 'ltr' | 'rtl', children: React.ReactNode): void {
  render(
    <DirectionRegion dir={outer}>
      <DirectionRegion dir={inner}>{children}</DirectionRegion>
    </DirectionRegion>,
  );
}

/** Three tabs, the middle one open. */
const THREE_TABS = (
  <Tabs defaultValue='two'>
    <TabsList>
      <TabsTrigger value='one'>One</TabsTrigger>
      <TabsTrigger value='two'>Two</TabsTrigger>
      <TabsTrigger value='three'>Three</TabsTrigger>
    </TabsList>
  </Tabs>
);

/** A menu whose first row opens a submenu. */
const MENU_WITH_SUBMENU = (
  <DropdownMenu>
    <DropdownMenuTrigger>open</DropdownMenuTrigger>
    <DropdownMenuContent>
      <DropdownMenuSub>
        <DropdownMenuSubTrigger>More</DropdownMenuSubTrigger>
        <DropdownMenuSubContent>
          <DropdownMenuItem>Nested</DropdownMenuItem>
        </DropdownMenuSubContent>
      </DropdownMenuSub>
    </DropdownMenuContent>
  </DropdownMenu>
);

describe('the arrow keys of Radix controls follow the nearest region', () => {
  it.each(OPPOSED)('a Slider in %s inside %s', async (dir, outer) => {
    const user = userEvent.setup();
    renderNested(dir, outer, <Slider aria-label='Volume' defaultValue={[50]} />);
    const thumb = screen.getByRole('slider');
    act(() => thumb.focus());
    await user.keyboard(KEYS[dir].forward);
    expect(thumb).toHaveAttribute('aria-valuenow', '51');
    await user.keyboard(KEYS[dir].back + KEYS[dir].back);
    expect(thumb).toHaveAttribute('aria-valuenow', '49');
  });

  it.each(OPPOSED)('Tabs in %s inside %s', async (dir, outer) => {
    const user = userEvent.setup();
    renderNested(dir, outer, THREE_TABS);
    act(() => screen.getByRole('tab', { name: 'Two' }).focus());
    await user.keyboard(KEYS[dir].forward);
    expect(screen.getByRole('tab', { selected: true })).toHaveTextContent('Three');
    expect(screen.getByRole('tab', { name: 'Three' })).toHaveFocus();
    await user.keyboard(KEYS[dir].back + KEYS[dir].back);
    expect(screen.getByRole('tab', { selected: true })).toHaveTextContent('One');
  });

  it.each(OPPOSED)('a submenu in %s inside %s', async (dir, outer) => {
    const user = userEvent.setup();
    renderNested(dir, outer, MENU_WITH_SUBMENU);
    act(() => screen.getByRole('button', { name: 'open' }).focus());
    await user.keyboard('{Enter}');
    expect(screen.getByRole('menuitem', { name: 'More' })).toHaveFocus();
    await user.keyboard(KEYS[dir].back);
    expect(screen.queryByRole('menuitem', { name: 'Nested' })).toBeNull();
    await user.keyboard(KEYS[dir].forward);
    expect(screen.getByRole('menuitem', { name: 'Nested' })).toHaveFocus();
    await user.keyboard(KEYS[dir].back);
    expect(screen.queryByRole('menuitem', { name: 'Nested' })).toBeNull();
  });

  it('all three in the interface’s region inside a left-to-right one, as over the canvas', async () => {
    const user = userEvent.setup();
    setLocale('ja');
    renderNested('interface', 'ltr', <><Slider aria-label='Volume' defaultValue={[50]} />{THREE_TABS}{MENU_WITH_SUBMENU}</>);
    act(() => screen.getByRole('slider').focus());
    await user.keyboard('{ArrowLeft}');
    expect(screen.getByRole('slider')).toHaveAttribute('aria-valuenow', '51');
    act(() => screen.getByRole('tab', { name: 'Two' }).focus());
    await user.keyboard('{ArrowLeft}');
    expect(screen.getByRole('tab', { selected: true })).toHaveTextContent('Three');
    act(() => screen.getByRole('button', { name: 'open' }).focus());
    await user.keyboard('{Enter}{ArrowLeft}');
    expect(screen.getByRole('menuitem', { name: 'Nested' })).toBeInTheDocument();
  });

  it('asChild gives Radix the direction as well', async () => {
    const user = userEvent.setup();
    render(<DirectionRegion asChild dir='rtl'><section><Slider aria-label='Volume' defaultValue={[50]} /></section></DirectionRegion>);
    act(() => screen.getByRole('slider').focus());
    await user.keyboard('{ArrowRight}');
    expect(screen.getByRole('slider')).toHaveAttribute('aria-valuenow', '49');
  });
});

/**
 * Render an overlay's trigger in a region on a page of another direction.
 * What the overlay portals to the body leaves the region's element behind.
 * @param dir - The region's direction.
 * @param page - The page's direction, on `<html>`.
 * @param overlay - The overlay.
 */
function renderOnPage(dir: 'ltr' | 'rtl', page: 'ltr' | 'rtl', overlay: React.ReactNode): void {
  document.documentElement.dir = page;
  render(<DirectionRegion dir={dir} data-testid='region'>{overlay}</DirectionRegion>);
}

/**
 * Check that content left the region's element and still runs its way.
 * @param content - The overlay's content element.
 * @param dir - The region's direction.
 */
function expectPortalledRunning(content: HTMLElement, dir: 'ltr' | 'rtl'): void {
  expect(screen.getByTestId('region').contains(content)).toBe(false);
  // The nearest `dir` is the one CSS lays the content out by; with none of its
  // own it is the page's.
  expect(content.closest('[dir]')?.getAttribute('dir')).toBe(dir);
}

describe('content portalled out of a region keeps its direction', () => {
  it.each(OPPOSED)('a dropdown menu and its submenu, %s on an %s page', async (dir, page) => {
    const user = userEvent.setup();
    renderOnPage(dir, page, MENU_WITH_SUBMENU);
    act(() => screen.getByRole('button', { name: 'open' }).focus());
    await user.keyboard(`{Enter}${KEYS[dir].forward}`);
    const menus = screen.getAllByRole('menu');
    expect(menus.map((menu) => menu.getAttribute('dir'))).toEqual([dir, dir]);
    for (const menu of menus) expectPortalledRunning(menu, dir);
  });

  it.each(OPPOSED)('a context menu, %s on an %s page', (dir, page) => {
    renderOnPage(dir, page, (
      <ContextMenu>
        <ContextMenuTrigger>area</ContextMenuTrigger>
        <ContextMenuContent><ContextMenuItem>Rename</ContextMenuItem></ContextMenuContent>
      </ContextMenu>
    ));
    fireEvent.contextMenu(screen.getByText('area'));
    const menu = screen.getByRole('menu');
    expect(menu).toHaveAttribute('dir', dir);
    expectPortalledRunning(menu, dir);
  });

  it.each(OPPOSED)('a select’s list, %s on an %s page', (dir, page) => {
    renderOnPage(dir, page, (
      <Select defaultOpen defaultValue='a'>
        <SelectTrigger><SelectValue /></SelectTrigger>
        <SelectContent><SelectItem value='a'>First</SelectItem></SelectContent>
      </Select>
    ));
    expectPortalledRunning(screen.getByRole('listbox'), dir);
  });

  it.each(OPPOSED)('a tooltip, %s on an %s page', (dir, page) => {
    renderOnPage(dir, page, (
      <TooltipProvider>
        <Tooltip open>
          <TooltipTrigger>target</TooltipTrigger>
          <TooltipContent portal data-testid='content'>Undo</TooltipContent>
        </Tooltip>
      </TooltipProvider>
    ));
    expectPortalledRunning(screen.getByTestId('content'), dir);
  });

  it.each(OPPOSED)('a popover, %s on an %s page', (dir, page) => {
    renderOnPage(dir, page, (
      <Popover open>
        <PopoverTrigger>target</PopoverTrigger>
        <PopoverContent data-testid='content'>Settings</PopoverContent>
      </Popover>
    ));
    expectPortalledRunning(screen.getByTestId('content'), dir);
  });

  it.each(OPPOSED)('a hover card, %s on an %s page', (dir, page) => {
    renderOnPage(dir, page, (
      <HoverCard open>
        <HoverCardTrigger>target</HoverCardTrigger>
        <HoverCardContent data-testid='content'>Preview</HoverCardContent>
      </HoverCard>
    ));
    expectPortalledRunning(screen.getByTestId('content'), dir);
  });

  it('an open menu turns over with the interface', async () => {
    const user = userEvent.setup();
    render(<DirectionRegion dir='interface'>{MENU_WITH_SUBMENU}</DirectionRegion>);
    act(() => screen.getByRole('button', { name: 'open' }).focus());
    await user.keyboard('{Enter}');
    expect(screen.getByRole('menu')).toHaveAttribute('dir', 'ltr');
    switchTo('ja');
    expect(screen.getByRole('menu')).toHaveAttribute('dir', 'rtl');
  });
});

// A dialog covers the page and belongs to it, so it runs with the interface
// whichever region the button that opened it sits in.
describe('a dialog opened inside a region runs with the interface', () => {
  const SLIDER = <Slider aria-label='Volume' defaultValue={[50]} />;
  const DIALOGS: readonly { name: string; dialog: React.ReactNode }[] = [
    { name: 'a dialog', dialog: (
      <Dialog open>
        <DialogContent data-testid='content'><DialogTitle>Title</DialogTitle><DialogDescription>What it does</DialogDescription>{SLIDER}</DialogContent>
      </Dialog>
    ) },
    { name: 'a full-screen dialog', dialog: (
      <Dialog open>
        <DialogContent fullScreen data-testid='content'><DialogTitle>Title</DialogTitle><DialogDescription>What it does</DialogDescription>{SLIDER}</DialogContent>
      </Dialog>
    ) },
    { name: 'an alert dialog', dialog: (
      <AlertDialog open>
        <AlertDialogContent data-testid='content'><AlertDialogTitle>Title</AlertDialogTitle><AlertDialogDescription>What it does</AlertDialogDescription>{SLIDER}</AlertDialogContent>
      </AlertDialog>
    ) },
    { name: 'a sheet', dialog: (
      <Sheet open>
        <SheetContent data-testid='content'><SheetTitle>Title</SheetTitle><SheetDescription>What it does</SheetDescription>{SLIDER}</SheetContent>
      </Sheet>
    ) },
  ];

  describe.each(DIALOGS)('$name', ({ dialog }) => {
    it.each([
      ['ltr', 'ja', 'rtl'],
      ['rtl', 'en', 'ltr'],
    ] as const)('opened in an %s region with the interface in %s runs %s', async (region, locale, dir) => {
      const user = userEvent.setup();
      setLocale(locale);
      render(<DirectionRegion dir={region}>{dialog}</DirectionRegion>);
      expect(screen.getByTestId('content')).toHaveAttribute('dir', dir);
      // The direction Radix gives what is inside it.
      act(() => screen.getByRole('slider').focus());
      await user.keyboard(KEYS[dir].forward);
      expect(screen.getByRole('slider')).toHaveAttribute('aria-valuenow', '51');
    });

    it('turns over with the interface while it is open', () => {
      render(<DirectionRegion dir='ltr'>{dialog}</DirectionRegion>);
      expect(screen.getByTestId('content')).toHaveAttribute('dir', 'ltr');
      switchTo('ja');
      expect(screen.getByTestId('content')).toHaveAttribute('dir', 'rtl');
    });
  });
});
