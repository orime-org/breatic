// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import * as React from 'react';

/**
 * `onFocusCapture` handler for a button that opens a Radix hover overlay AND
 * gets focus handed back to it by something other than the user.
 *
 * Both Radix hover overlays open on focus: `Tooltip` instantly (bypassing
 * `delayDuration`) and `HoverCard` through its trigger's own `onFocus`. That is
 * the intended behaviour for a keyboard user Tabbing in, but it ALSO fires when
 * the app restores focus to the button — Radix returning it as an overlay
 * closes (DropdownMenu / Dialog / Sheet / Popover, the reported bug), or the
 * canvas returning it to a pick trigger when a pick ends (generate-panel slots,
 * #1946). Either way something pops with the pointer nowhere near it. Stopping
 * the focus event in the capture phase keeps the overlay's own focus handler
 * from running, so it never opens from focus; it still opens on hover (pointer
 * events are untouched).
 *
 * Crucially this does NOT touch the overlay's `onCloseAutoFocus`, so focus still
 * returns to the trigger on close — satisfying the WAI-ARIA focus-restoration
 * requirement for modal dialogs and menu buttons (which `onCloseAutoFocus`
 * preventDefault would have violated). The trigger's `aria-label` conveys the
 * accessible name to screen readers in place of the focus-shown tooltip.
 * @param event - The trigger button's capture-phase focus event.
 */
export function suppressTooltipFocusOpen(event: React.FocusEvent): void {
  event.stopPropagation();
}

/** The boxes a user can type in now, whatever their type; checkboxes, file inputs and read-only boxes do not match. */
const TEXT_BOX = ':read-write';

/**
 * Hands focus back to whatever opened an overlay that has no Radix `Trigger`, when focus went down with the overlay to
 * the body; focus that another element already holds (an overlay that took the shared slot, a box opened from it) stays
 * there, as `useKeepMovedFocus` keeps it for the overlay contents.
 *
 * Radix restores focus by focusing its own trigger and nothing else: on close
 * it calls `event.preventDefault()` on the FocusScope's restoration and then
 * `context.triggerRef.current?.focus()` (`@radix-ui/react-dialog@1.1.23`,
 * `dist/index.mjs:154`). An overlay opened from state rather than from
 * `DialogTrigger` / `SheetTrigger` has no such ref, so that call reaches
 * nothing and focus lands on the body -- a keyboard user who pressed Escape
 * has to Tab back through the whole page to where they were.
 *
 * Several things open the same overlay in places -- every square in a row of
 * results, and the button after them -- which is why the element is read at
 * the moment it opens rather than declared by one trigger.
 *
 * Overlays that lead from one to the next share one call, `open` while any of them shows: the element is then kept
 * from the first to the last.
 *
 * An opener that sat in another overlay may be gone by then (a plan change swaps the Upgrade button for the form it
 * opens the way to). Focus then goes to that overlay's text box, or to the overlay itself, so the keys stay in it
 * instead of reaching the page under it. The same holds when focus was on that overlay itself and it had no text box
 * yet: Safari leaves it there when a button such as Upgrade is pressed, and it is there while the form is still to
 * come. An overlay that had its box already gets focus back on itself, so the keys it listens to go on working.
 * @param open - Whether the overlay is showing.
 * @returns The handler to pass as the content's `onCloseAutoFocus`.
 */
export function useReturnFocus(open: boolean): (event: Event) => void {
  const opener = React.useRef<HTMLElement | null>(null);
  const around = React.useRef<HTMLElement | null>(null);
  const formToCome = React.useRef(false);
  const showing = React.useRef(open);
  showing.current = open;
  // Focus went elsewhere as the last one closed. The opener is still held for one that is closing after it.
  const leftElsewhere = React.useRef(false);

  if (open && (opener.current === null || leftElsewhere.current)) {
    const active = document.activeElement;
    opener.current = active instanceof HTMLElement ? active : null;
    around.current = opener.current?.closest<HTMLElement>('[role="dialog"]') ?? null;
    formToCome.current = opener.current === around.current && around.current?.querySelector(TEXT_BOX) === null;
    leftElsewhere.current = false;
  }

  return React.useCallback((event: Event): void => {
    if (focusMovedOn()) {
      event.preventDefault();
      leftElsewhere.current = !showing.current;
      return;
    }
    const target = opener.current;
    const overlay = around.current;
    opener.current = null;
    around.current = null;
    // Gone from the document if the row it sat in re-rendered while the
    // overlay was up; on the page itself the body is then where focus was headed anyway.
    if (!formToCome.current && target?.isConnected) target.focus();
    else if (overlay?.isConnected) (overlay.querySelector<HTMLElement>(TEXT_BOX) ?? overlay).focus();
    // Focus landed: Radix has nothing left to do. With neither left on the page (a button in a popover that closed
    // behind the prompt it led to), a dialog still open under this one takes it, in `useModalCloseFocus`.
    if (focusMovedOn()) event.preventDefault();
  }, []);
}

/**
 * Takes the page's caret out of the text being edited as a modal opens over it. Safari keeps it there when focus goes
 * to a button or a panel, and goes on typing at it under the modal; `@tiptap/core`'s `blur` command clears it for the
 * same reason. The editor draws its own selection again once focus returns to it.
 */
export function leaveTextUnderModal(): void {
  const selection = document.getSelection();
  const at = selection?.anchorNode;
  const element = at instanceof Element ? at : at?.parentElement;
  if (element?.closest('[contenteditable="true"]')) selection?.removeAllRanges();
}

/**
 * Whether a modal is open over the page: Radix then takes the pointer away from everything under it.
 * @returns True while a Dialog, an AlertDialog, a modal Sheet, a Select or a menu without `modal={false}` is open.
 */
export function modalOpen(): boolean {
  return document.body.style.pointerEvents === 'none';
}

/**
 * Put on the content of a dialog that can come up by itself while the user is at work elsewhere on the page, and gives
 * the focus back to where it was (`useReturnFocus`).
 */
export const INTERRUPTS = { 'data-interrupts': '' } as const;

/**
 * Whether such a dialog is on screen. It took the focus and brings it back, so whatever closes on focus or a press
 * landing outside it (a popover, a floating panel) stays as it is meanwhile. A menu, or a dialog the user opened, is
 * the user leaving. A box that ends on `onBlur` needs no check: `keepTypingUnderInterruption`.
 * @returns True until the dialog is gone from the page.
 */
export function interrupted(): boolean {
  return document.querySelector('[data-interrupts]') !== null;
}

/**
 * Keeps the box being typed in from hearing that focus left it for such a dialog: what ends, saves or tidies a box on
 * blur, React's `onBlur` included, then runs only when the user leaves. Said once here, ahead of every listener on the
 * page, so a new box needs nothing of its own. Controls that are not typed in do hear it: a slider or a colour area
 * ends a held arrow key there, since the key's release goes to the dialog. So does an editor, which listens to `blur`
 * itself and redraws its caret from it as the focus comes back: one that ends there asks `whenBlurLeaves`.
 * @returns Stops keeping it.
 */
export function keepTypingUnderInterruption(): () => void {
  /**
   * Stops a text box's `focusout` while such a dialog is up, one in the dialog itself aside.
   * @param event - The focusout.
   */
  const onFocusOut = (event: FocusEvent): void => {
    const box = event.target;
    if (box instanceof Element && box.matches(TEXT_BOX) && interrupted() && box.closest('[data-interrupts]') === null) event.stopImmediatePropagation();
  };
  window.addEventListener('focusout', onFocusOut, true);
  return () => window.removeEventListener('focusout', onFocusOut, true);
}

/** An overlay on screen that holds focus of its own. */
const OPEN_OVERLAY = ':is([role="dialog"], [role="alertdialog"])[data-state="open"]';

/** Put on a modal's backdrop, which goes on covering the page while the modal fades out. */
export const BACKDROP = { 'data-backdrop': '' } as const;

/** An overlay on its way out, its backdrop included. */
const CLOSING_OVERLAY = ':is([data-backdrop], [role="dialog"], [role="alertdialog"])[data-state="closed"]';

/**
 * Keeps an overlay open when the press Radix reports as outside it landed on another one that is fading out over it:
 * the second press of a double click on that one's button or backdrop. That one has stopped taking presses by then, so
 * Radix hands the press to the overlay under it.
 * @param event - What Radix passes to `onPointerDownOutside`.
 */
export function ignorePressOnClosing(event: CustomEvent<{ originalEvent: PointerEvent }>): void {
  const { target } = event.detail.originalEvent;
  if (target instanceof Element && target.closest(CLOSING_OVERLAY) !== null) event.preventDefault();
}

/** Where focus was in the overlay a modal opens over, and that overlay; nulls when it opens over the page alone. */
type UnderModal = readonly [opener: HTMLElement | null, overlay: HTMLElement | null];

/**
 * Remembers where focus was as a modal opens. Drawn inside the modal's content, so it reads focus while the content is
 * being made, before a field in it takes the focus.
 * @param props - The reference.
 * @param props.under - Takes what was under the modal.
 * @returns Nothing on screen.
 */
export function RememberUnderModal({ under }: { under: React.RefObject<UnderModal> }): null {
  React.useState(() => {
    const active = document.activeElement;
    const overlay = active?.closest<HTMLElement>('[role="dialog"], [role="alertdialog"]') ?? null;
    under.current = [overlay !== null && active instanceof HTMLElement ? active : null, overlay];
    return null;
  });
  return null;
}

/**
 * The close focus of `Dialog` and `AlertDialog`: one that stood over another overlay hands focus back there, to the
 * control it was opened from, to the overlay that control sat in, or to the topmost modal still open, whichever can
 * take it. Radix gives focus back to a `Trigger` only, and a modal opened from state has none: focus would go down to
 * the page, leaving the keys of the overlay still on screen dead. Over the page alone it is left to Radix.
 * @param handler - The caller's `onCloseAutoFocus`, which decides when it prevents the event.
 * @returns The handler for the Radix content, and the reference for `RememberUnderModal`.
 */
export function useModalCloseFocus(handler?: (event: Event) => void): { onCloseAutoFocus: (event: Event) => void; under: React.RefObject<UnderModal> } {
  const under = React.useRef<UnderModal>([null, null]);
  const giveBack = React.useCallback((event: Event): void => {
    handler?.(event);
    if (event.defaultPrevented) return;
    const topmost = modalOpen() ? [...document.querySelectorAll<HTMLElement>(OPEN_OVERLAY)].at(-1) : undefined;
    for (const element of [...under.current, topmost]) {
      if (focusMovedOn()) return;
      element?.focus({ preventScroll: true });
    }
  }, [handler]);
  return { onCloseAutoFocus: useKeepMovedFocus(giveBack), under };
}

/**
 * Whether focus has moved on to another element, rather than going down with a closing overlay to the body.
 * @returns True when something other than the body holds focus.
 */
function focusMovedOn(): boolean {
  const active = document.activeElement;
  return active !== null && active !== document.body;
}

/**
 * The `onCloseAutoFocus` that the focus-taking overlay contents in `components/ui` (Sheet, Popover, DropdownMenu, and
 * Dialog and AlertDialog through `useModalCloseFocus`) pass to Radix: the caller's own handler first, then focus goes
 * back to the trigger only when it went down with the overlay. An overlay that another one closed (a panel taking the
 * shared overlay slot, a Space opened from a menu that hands focus to its own panel) otherwise pulls focus back to its
 * trigger once its exit ends and closes the overlay that now holds it. react-aria's `FocusScope` restores focus on the
 * same condition.
 * @param handler - The caller's `onCloseAutoFocus`, if any.
 * @returns The handler to pass to the Radix content.
 */
export function useKeepMovedFocus(handler?: (event: Event) => void): (event: Event) => void {
  return React.useCallback((event: Event): void => {
    handler?.(event);
    if (focusMovedOn()) event.preventDefault();
  }, [handler]);
}
