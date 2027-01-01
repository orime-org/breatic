import * as React from 'react';
import * as AlertDialogPrimitive from '@radix-ui/react-alert-dialog';
import type { VariantProps } from 'class-variance-authority';

import { DirectionRegion } from '@web/components/DirectionRegion';
import { Button, buttonVariants } from '@web/components/ui/button';
import {
  DialogOverlayScroller,
  OVERLAY_CLASS,
  OVERLAY_CONTENT_CLASS,
} from '@web/components/ui/dialog';
import { closesWithEditRight } from '@web/lib/edit-right';
import { BACKDROP, leaveTextUnderModal, RememberUnderModal, useModalCloseFocus } from '@web/lib/overlay-focus';
import { cn } from '@web/lib/utils';

/**
 * shadcn/ui AlertDialog — modal confirmation dialog backed by
 * @radix-ui/react-alert-dialog.
 *
 * Used for destructive / irreversible actions (delete, leave unsaved, etc.).
 * Unlike a regular Dialog, an outside click never dismisses it: the vendor
 * sets `onPointerDownOutside` and `onInteractOutside` to `preventDefault`
 * after its own spread, so no outside press of any button reaches this
 * content — which is why the rail needs no veto here and `Dialog` carries
 * one. Action, Cancel and Escape close it, Escape also while the Action is
 * waiting for the server.
 */
const AlertDialog = closesWithEditRight(AlertDialogPrimitive.Root);
const AlertDialogTrigger = AlertDialogPrimitive.Trigger;
const AlertDialogPortal = AlertDialogPrimitive.Portal;

const AlertDialogOverlay = React.forwardRef<
  React.ElementRef<typeof AlertDialogPrimitive.Overlay>,
  React.ComponentPropsWithoutRef<typeof AlertDialogPrimitive.Overlay>
>(({ className, ...props }, ref) => (
  <AlertDialogPrimitive.Overlay
    className={cn(OVERLAY_CLASS, className)}
    {...BACKDROP}
    {...props}
    ref={ref}
  />
));
AlertDialogOverlay.displayName = AlertDialogPrimitive.Overlay.displayName;

const AlertDialogContent = React.forwardRef<
  React.ElementRef<typeof AlertDialogPrimitive.Content>,
  React.ComponentPropsWithoutRef<typeof AlertDialogPrimitive.Content>
>(({ className, children, onCloseAutoFocus, ...props }, ref) => {
  const close = useModalCloseFocus(onCloseAutoFocus);
  return (
    <AlertDialogPortal>
      <AlertDialogOverlay>
        <DialogOverlayScroller>
          <DirectionRegion dir='interface' asChild>
            <AlertDialogPrimitive.Content
              ref={ref}
              // Centered modal — pure zoom + fade, NO `slide-in-from-left`
              // (vendor default slid 50% from the left, visually reading as
              // "appeared from the left" instead of "appeared at the center").
              // Pure zoom-in keeps the modal anchored at the viewport center
              // throughout the animation. Same rule applies to `dialog.tsx`.
              // Horizontal centering is `mx-auto`, not the scroller's grid — see
              // `DialogContent`.
              className={cn(
                OVERLAY_CONTENT_CLASS,
                'grid max-w-lg gap-4 rounded-overlay p-6',
                className,
              )}
              {...props}
              onOpenAutoFocus={(event) => {
                leaveTextUnderModal();
                props.onOpenAutoFocus?.(event);
              }}
              onCloseAutoFocus={close.onCloseAutoFocus}
            >
              <RememberUnderModal under={close.under} />
              {children}
            </AlertDialogPrimitive.Content>
          </DirectionRegion>
        </DialogOverlayScroller>
      </AlertDialogOverlay>
    </AlertDialogPortal>
  );
});
AlertDialogContent.displayName = AlertDialogPrimitive.Content.displayName;

const AlertDialogHeader = ({
  className,
  ...props
}: React.HTMLAttributes<HTMLDivElement>) => (
  <div
    className={cn(
      'flex flex-col space-y-2 text-center sm:text-start',
      className,
    )}
    {...props}
  />
);
AlertDialogHeader.displayName = 'AlertDialogHeader';

const AlertDialogFooter = ({
  className,
  ...props
}: React.HTMLAttributes<HTMLDivElement>) => (
  <div
    className={cn(
      'flex flex-col-reverse sm:flex-row sm:justify-end sm:space-x-2',
      className,
    )}
    {...props}
  />
);
AlertDialogFooter.displayName = 'AlertDialogFooter';

const AlertDialogTitle = React.forwardRef<
  React.ElementRef<typeof AlertDialogPrimitive.Title>,
  React.ComponentPropsWithoutRef<typeof AlertDialogPrimitive.Title>
>(({ className, ...props }, ref) => (
  <AlertDialogPrimitive.Title
    ref={ref}
    className={cn('text-lg font-semibold', className)}
    {...props}
  />
));
AlertDialogTitle.displayName = AlertDialogPrimitive.Title.displayName;

const AlertDialogDescription = React.forwardRef<
  React.ElementRef<typeof AlertDialogPrimitive.Description>,
  React.ComponentPropsWithoutRef<typeof AlertDialogPrimitive.Description>
>(({ className, ...props }, ref) => (
  <AlertDialogPrimitive.Description
    ref={ref}
    className={cn('text-sm text-muted-foreground', className)}
    {...props}
  />
));
AlertDialogDescription.displayName =
  AlertDialogPrimitive.Description.displayName;

// Reuse the project's Button primitive (`buttonVariants`) so AlertDialog
// action / cancel pick up the exact same radius / size / hover-pattern
// tokens as every other <Button> in the app. The vendor shadcn defaults
// hard-coded `rounded-md` (12px) on Cancel and `rounded-chrome` (6px)
// on Action — visually inconsistent inside the same dialog AND
// inconsistent with Dialog footers built from <Button>. See PR #138.
// Accepts the Button primitive's `variant` + `size` props so destructive
// alerts (e.g. "Clear all messages?") can opt into `variant='destructive'`
// without resorting to className overrides — those couldn't suppress the
// default variant's `hover-enabled:bg-primary-hover` cascade.
// `loading` and `icon` reach the same Button every other waiting button uses:
// the Action renders through `asChild`, so Radix composes its close handler
// into that Button's click, and a press made while loading never gets there.
type AlertDialogActionProps = React.ComponentPropsWithoutRef<
  typeof AlertDialogPrimitive.Action
> &
  VariantProps<typeof buttonVariants> &
  Pick<React.ComponentProps<typeof Button>, 'loading' | 'icon'>;

const AlertDialogAction = React.forwardRef<
  React.ElementRef<typeof AlertDialogPrimitive.Action>,
  AlertDialogActionProps
>(({ className, variant, size, loading, icon, children, ...props }, ref) => (
  <AlertDialogPrimitive.Action ref={ref} asChild {...props}>
    <Button
      variant={variant}
      size={size}
      className={className}
      loading={loading}
      icon={icon}
    >
      {children}
    </Button>
  </AlertDialogPrimitive.Action>
));
AlertDialogAction.displayName = AlertDialogPrimitive.Action.displayName;

const AlertDialogCancel = React.forwardRef<
  React.ElementRef<typeof AlertDialogPrimitive.Cancel>,
  React.ComponentPropsWithoutRef<typeof AlertDialogPrimitive.Cancel>
>(({ className, ...props }, ref) => (
  <AlertDialogPrimitive.Cancel
    ref={ref}
    className={cn(
      buttonVariants({ variant: 'outline' }),
      'mt-2 sm:mt-0',
      className,
    )}
    {...props}
  />
));
AlertDialogCancel.displayName = AlertDialogPrimitive.Cancel.displayName;

export {
  AlertDialog,
  AlertDialogPortal,
  AlertDialogOverlay,
  AlertDialogTrigger,
  AlertDialogContent,
  AlertDialogHeader,
  AlertDialogFooter,
  AlertDialogTitle,
  AlertDialogDescription,
  AlertDialogAction,
  AlertDialogCancel,
};
