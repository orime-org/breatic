import * as React from 'react';
import { useDirection } from '@radix-ui/react-direction';
import * as TooltipPrimitive from '@radix-ui/react-tooltip';

import { useReadingSide } from '@web/lib/reading-direction';
import { cn } from '@web/lib/utils';

/**
 * shadcn/ui Tooltip — accessible hover/focus tooltip backed by
 * @radix-ui/react-tooltip.
 *
 * Requires a `<TooltipProvider>` somewhere up the tree (typically at the
 * app root) to share a single delay group across tooltips.
 *
 * Composition:
 *   <TooltipProvider delayDuration={100}>
 *     <Tooltip>
 *       <TooltipTrigger asChild><Button>?</Button></TooltipTrigger>
 *       <TooltipContent>Help text</TooltipContent>
 *     </Tooltip>
 *   </TooltipProvider>
 *
 * `TooltipContent` renders INLINE by default (Radix Tooltip does not portal on
 * its own); default side offset is 4px. Pass `portal` to render it through
 * `Tooltip.Portal` (to `document.body`) — needed when the trigger sits inside a
 * CSS-transformed ancestor (e.g. the ReactFlow canvas), where inline
 * positioning is computed against the wrong offset parent, or inside a
 * clipping scroll container (e.g. a `ScrollArea` list), where the part of the
 * tooltip outside the container is cut off. Left off elsewhere so ordinary
 * tooltips are unaffected.
 */
const TooltipProvider = TooltipPrimitive.Provider;

const Tooltip = TooltipPrimitive.Root;

const TooltipTrigger = TooltipPrimitive.Trigger;

const TooltipContent = React.forwardRef<
  React.ElementRef<typeof TooltipPrimitive.Content>,
  React.ComponentPropsWithoutRef<typeof TooltipPrimitive.Content> & {
    /** Render through Tooltip.Portal (to body). Default false = inline. */
    portal?: boolean;
  }
>(({ className, side, sideOffset = 4, portal = false, ...props }, ref) => {
  const content = (
    <TooltipPrimitive.Content
      dir={useDirection()}
      ref={ref}
      side={useReadingSide(side)}
      sideOffset={sideOffset}
      className={cn(
        'z-50 overflow-hidden rounded-sm bg-primary px-3 py-1.5 text-xs text-primary-foreground',
        'animate-in fade-in-0 zoom-in-95',
        'data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=closed]:zoom-out-95',
        'data-[side=bottom]:slide-in-from-top-2 data-[side=left]:slide-in-from-right-2 data-[side=right]:slide-in-from-left-2 data-[side=top]:slide-in-from-bottom-2',
        className,
      )}
      {...props}
    />
  );
  return portal ? (
    <TooltipPrimitive.Portal>{content}</TooltipPrimitive.Portal>
  ) : (
    content
  );
});
TooltipContent.displayName = TooltipPrimitive.Content.displayName;

export { Tooltip, TooltipTrigger, TooltipContent, TooltipProvider };
