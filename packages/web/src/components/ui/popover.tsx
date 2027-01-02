import * as React from 'react';
import { useDirection } from '@radix-ui/react-direction';
import * as PopoverPrimitive from '@radix-ui/react-popover';

import { closesWithEditRight } from '@web/lib/edit-right';
import { ignorePressOnClosing, interrupted, useKeepMovedFocus } from '@web/lib/overlay-focus';
import { useReadingSide } from '@web/lib/reading-direction';
import { cn } from '@web/lib/utils';

/**
 * shadcn/ui Popover — accessible click-triggered floating panel backed by
 * @radix-ui/react-popover.
 *
 * Composition:
 *   <Popover>
 *     <PopoverTrigger asChild><Button>Open</Button></PopoverTrigger>
 *     <PopoverContent>...rich content...</PopoverContent>
 *   </Popover>
 *
 * Differences vs `Tooltip`:
 *   - Click (not hover) to open
 *   - Larger surface, intended for rich content / forms / lists
 *   - Manages focus inside; closes on outside click / Escape / focus
 *     going elsewhere, and stays under a dialog that came up by itself
 *
 * Renders content in a portal. Default `align="center"`, `sideOffset={8}`.
 */
const Popover = closesWithEditRight(PopoverPrimitive.Root);

const PopoverTrigger = PopoverPrimitive.Trigger;

/** What the content is placed against when that is not the trigger (a point on a picture, a caret). */
const PopoverAnchor = PopoverPrimitive.Anchor;

const PopoverContent = React.forwardRef<
  React.ElementRef<typeof PopoverPrimitive.Content>,
  React.ComponentPropsWithoutRef<typeof PopoverPrimitive.Content> & {
    /** Where to portal to; the body when left out. */
    container?: React.ComponentProps<typeof PopoverPrimitive.Portal>['container'];
  }
>(({ className, side, align = 'center', sideOffset = 8, container, onCloseAutoFocus, onFocusOutside, ...props }, ref) => (
  <PopoverPrimitive.Portal container={container}>
    <PopoverPrimitive.Content
      dir={useDirection()}
      ref={ref}
      side={useReadingSide(side)}
      align={align}
      sideOffset={sideOffset}
      className={cn(
        'z-50 w-72 rounded-overlay border border-border bg-popover p-4 text-popover-foreground shadow outline-none',
        'data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 data-[state=closed]:zoom-out-95 data-[state=open]:zoom-in-95',
        'data-[side=bottom]:slide-in-from-top-2 data-[side=left]:slide-in-from-right-2 data-[side=right]:slide-in-from-left-2 data-[side=top]:slide-in-from-bottom-2',
        className,
      )}
      {...props}
      onCloseAutoFocus={useKeepMovedFocus(onCloseAutoFocus)}
      onFocusOutside={(event) => {
        onFocusOutside?.(event);
        // What is being typed in it stays under a dialog that came up by itself.
        if (interrupted()) event.preventDefault();
      }}
      onPointerDownOutside={(event) => {
        props.onPointerDownOutside?.(event);
        ignorePressOnClosing(event);
      }}
    />
  </PopoverPrimitive.Portal>
));
PopoverContent.displayName = PopoverPrimitive.Content.displayName;

export { Popover, PopoverTrigger, PopoverAnchor, PopoverContent };
