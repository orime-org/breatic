import type { ComponentProps, ReactNode, Ref } from 'react';
import * as DropdownMenuPrimitive from '@radix-ui/react-dropdown-menu';
import { Check, ChevronRight, Circle } from 'lucide-react';

import { ScrollArea } from '@web/components/ui/scroll-area';
import { closesWithEditRight } from '@web/lib/edit-right';
import { useKeepMovedFocus } from '@web/lib/overlay-focus';
import { useReadingSide } from '@web/lib/reading-direction';
import { cn } from '@web/lib/utils';

export const DropdownMenu = closesWithEditRight(DropdownMenuPrimitive.Root);
export const DropdownMenuTrigger = DropdownMenuPrimitive.Trigger;
export const DropdownMenuGroup = DropdownMenuPrimitive.Group;
export const DropdownMenuPortal = DropdownMenuPrimitive.Portal;
export const DropdownMenuSub = DropdownMenuPrimitive.Sub;
export const DropdownMenuRadioGroup = DropdownMenuPrimitive.RadioGroup;

/**
 * The look of a menu surface: layer, frame, colours and the grid that lets its
 * rows scroll. Exported so a menu drawn outside Radix (the document body's
 * slash menu) is the same surface; each caller adds its own height cap and
 * minimum width.
 */
export const menuSurface =
  'z-[var(--z-popover)] grid grid-rows-[minmax(0,1fr)] overflow-hidden rounded-overlay border border-border bg-popover text-popover-foreground shadow-md';

/** What every menu surface in this file and in `context-menu.tsx` shares. */
export interface MenuSurfaceProps {
  /** Classes for the element that holds the rows (how they stack and the gap between them). */
  rowsClassName?: string;
  /** The element that scrolls the rows, for a caller that moves them. */
  viewportRef?: Ref<HTMLDivElement>;
}

/**
 * The rows of a menu surface, inside a vertical scroller. The surface caps its
 * height at the room Radix measured on its side of the trigger, so a menu
 * taller than that room keeps every row reachable (#2243).
 * @param props - The rows and their classes.
 * @param props.rowsClassName - Classes for the element that holds the rows.
 * @param props.viewportRef - The element that scrolls the rows.
 * @param props.children - The rows.
 * @returns The scroller around the rows.
 */
export function MenuRows({
  rowsClassName,
  viewportRef,
  children,
}: MenuSurfaceProps & { children?: ReactNode }): ReactNode {
  return (
    <ScrollArea scrollbars='vertical' className='min-h-0' viewportRef={viewportRef}>
      <div data-menu-rows='' className={cn('p-1', rowsClassName)}>
        {children}
      </div>
    </ScrollArea>
  );
}

/**
 * Dropdown menu surface — `bg-popover` + border + `shadow-md` at `z-popover`,
 * 4px inner padding around the rows. Items use the neutral hover fill
 * (`bg-muted`) on focus, matching the ghost-button hover.
 * @param props - Radix Content props (`sideOffset`, …) plus `rowsClassName`.
 * @returns The dropdown menu panel.
 */
export function DropdownMenuContent({
  className,
  rowsClassName,
  viewportRef,
  children,
  side,
  sideOffset = 6,
  collisionPadding = 8,
  onCloseAutoFocus,
  ...props
}: ComponentProps<typeof DropdownMenuPrimitive.Content> & MenuSurfaceProps): ReactNode {
  const keepMovedFocus = useKeepMovedFocus(onCloseAutoFocus);
  const readingSide = useReadingSide(side);
  return (
    <DropdownMenuPrimitive.Portal>
      <DropdownMenuPrimitive.Content
        side={readingSide}
        sideOffset={sideOffset}
        collisionPadding={collisionPadding}
        className={cn(
          menuSurface,
          'max-h-[var(--radix-dropdown-menu-content-available-height)] min-w-[10rem]',
          'data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-95',
          'data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=closed]:zoom-out-95',
          className,
        )}
        {...props}
        onCloseAutoFocus={keepMovedFocus}
      >
        <MenuRows rowsClassName={rowsClassName} viewportRef={viewportRef}>{children}</MenuRows>
      </DropdownMenuPrimitive.Content>
    </DropdownMenuPrimitive.Portal>
  );
}

/**
 * The look of a menu row. Exported so a menu drawn outside Radix (the
 * document body's slash menu) draws the same rows.
 */
export const menuItemBase =
  'relative flex cursor-default select-none items-center gap-2 rounded-chrome px-2 py-1.5 text-sm outline-none transition-colors focus:bg-accent data-[disabled]:pointer-events-none data-[disabled]:opacity-50 [&_svg]:size-4 [&_svg]:shrink-0';

/**
 * Standard menu item.
 * @param props - Radix Item props.
 * @returns A dropdown menu item.
 */
export function DropdownMenuItem({
  className,
  ...props
}: ComponentProps<typeof DropdownMenuPrimitive.Item>): ReactNode {
  return (
    <DropdownMenuPrimitive.Item className={cn(menuItemBase, className)} {...props} />
  );
}

/**
 * Checkbox menu item — check mark at the start when selected.
 * @param props - Radix CheckboxItem props (`checked`, …).
 * @returns A checkable dropdown menu item.
 */
export function DropdownMenuCheckboxItem({
  className,
  children,
  checked,
  ...props
}: ComponentProps<typeof DropdownMenuPrimitive.CheckboxItem>): ReactNode {
  return (
    <DropdownMenuPrimitive.CheckboxItem
      className={cn(menuItemBase, 'ps-8', className)}
      checked={checked}
      {...props}
    >
      <span className='absolute inset-s-2 flex size-4 items-center justify-center'>
        <DropdownMenuPrimitive.ItemIndicator>
          <Check className='size-4' strokeWidth={3} />
        </DropdownMenuPrimitive.ItemIndicator>
      </span>
      {children}
    </DropdownMenuPrimitive.CheckboxItem>
  );
}

/**
 * Radio menu item — dot at the start when selected.
 * @param props - Radix RadioItem props (`value`, …).
 * @returns A radio dropdown menu item.
 */
export function DropdownMenuRadioItem({
  className,
  children,
  ...props
}: ComponentProps<typeof DropdownMenuPrimitive.RadioItem>): ReactNode {
  return (
    <DropdownMenuPrimitive.RadioItem
      className={cn(menuItemBase, 'ps-8', className)}
      {...props}
    >
      <span className='absolute inset-s-2 flex size-4 items-center justify-center'>
        <DropdownMenuPrimitive.ItemIndicator>
          <Circle className='size-2 fill-current' />
        </DropdownMenuPrimitive.ItemIndicator>
      </span>
      {children}
    </DropdownMenuPrimitive.RadioItem>
  );
}

/**
 * Section label — muted, small.
 * @param props - Radix Label props.
 * @returns A dropdown section label.
 */
export function DropdownMenuLabel({
  className,
  ...props
}: ComponentProps<typeof DropdownMenuPrimitive.Label>): ReactNode {
  return (
    <DropdownMenuPrimitive.Label
      className={cn('px-2 py-1.5 text-xs font-medium text-muted-foreground', className)}
      {...props}
    />
  );
}

/**
 * Thin divider between menu groups.
 * @param props - Radix Separator props.
 * @returns A dropdown separator line.
 */
export function DropdownMenuSeparator({
  className,
  ...props
}: ComponentProps<typeof DropdownMenuPrimitive.Separator>): ReactNode {
  return (
    <DropdownMenuPrimitive.Separator
      className={cn('-mx-1 my-1 h-px bg-border', className)}
      {...props}
    />
  );
}

/**
 * The mark at the end of a menu row: a shortcut, a tier, a balance.
 *
 * One place says how quiet that mark is, so a row that carries a figure and a
 * row that carries a key combination read as the same kind of aside.
 * @param props - Native span props.
 * @returns The trailing span.
 */
export function DropdownMenuTrailing({
  className,
  ...props
}: ComponentProps<'span'>): ReactNode {
  return (
    // Muted text on the hover fill, or on an open submenu's row, falls under
    // 4.5:1 in the dark theme, so the mark steps up to the label's colour there.
    <span
      className={cn(
        'ms-auto text-xs text-muted-foreground in-data-[highlighted]:text-foreground in-aria-expanded:text-foreground',
        className,
      )}
      {...props}
    />
  );
}

/**
 * A keyboard shortcut hint, spaced out the way key combinations are.
 * @param props - Native span props.
 * @returns A shortcut hint span.
 */
export function DropdownMenuShortcut({
  className,
  children,
  ...props
}: ComponentProps<'span'>): ReactNode {
  return (
    <DropdownMenuTrailing className={cn('tracking-widest', className)} {...props}>
      {/* The keys of a chord read left to right in every language. */}
      <bdi dir='ltr'>{children}</bdi>
    </DropdownMenuTrailing>
  );
}

/**
 * Submenu trigger — chevron at the end.
 * @param props - Radix SubTrigger props.
 * @returns A submenu trigger item.
 */
export function DropdownMenuSubTrigger({
  className,
  children,
  ...props
}: ComponentProps<typeof DropdownMenuPrimitive.SubTrigger>): ReactNode {
  return (
    <DropdownMenuPrimitive.SubTrigger
      className={cn(menuItemBase, 'data-[state=open]:bg-accent', className)}
      {...props}
    >
      {children}
      {/* A step back from the label: the arrow says "there is more behind
          this row", it is not part of what the row is called. Drawn at full
          strength it reads as a second glyph competing with the leading icon
          on a row that already has one. Measured against the menu surface and
          the hover fill, both themes: 4.46:1 to 5.86:1, above the 3:1 WCAG
          2.2 SC 1.4.11 asks of a meaningful graphic. */}
      <ChevronRight className='ms-auto size-4 text-muted-foreground rtl:-scale-x-100' />
    </DropdownMenuPrimitive.SubTrigger>
  );
}

/**
 * Submenu surface, capped and scrolling like the menu it opens from. It
 * stands 4px off that menu by default: `sideOffset` measures from the trigger
 * row, which sits inside the menu surface's 4px padding and 1px border, so
 * those 5px are added back. The same 5px lift it so its first row lines up with
 * the row that opened it, and it keeps 8px off the window's edges.
 * @param props - Radix SubContent props (`sideOffset`, …) plus `rowsClassName`.
 * @returns The submenu panel.
 */
export function DropdownMenuSubContent({
  className,
  rowsClassName,
  viewportRef,
  children,
  sideOffset = 4 + 5,
  alignOffset = -5,
  collisionPadding = 8,
  ...props
}: ComponentProps<typeof DropdownMenuPrimitive.SubContent> & MenuSurfaceProps): ReactNode {
  return (
    <DropdownMenuPrimitive.SubContent
      sideOffset={sideOffset}
      alignOffset={alignOffset}
      collisionPadding={collisionPadding}
      className={cn(
        menuSurface,
        'max-h-[var(--radix-dropdown-menu-content-available-height)] min-w-[8rem]',
        'data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-95',
        'data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=closed]:zoom-out-95',
        className,
      )}
      {...props}
    >
      <MenuRows rowsClassName={rowsClassName} viewportRef={viewportRef}>{children}</MenuRows>
    </DropdownMenuPrimitive.SubContent>
  );
}
