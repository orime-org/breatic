import * as React from 'react';

import { europeanDigits } from '@web/lib/european-digits';
import { cn } from '@web/lib/utils';

/**
 * Turns the digits of another keyboard in a number box into European ones,
 * leaving the caret where it is.
 * @param box - The box, just typed into.
 */
function readDigits(box: HTMLInputElement): void {
  const read = europeanDigits(box.value);
  if (read === box.value) return;
  const { selectionStart, selectionEnd } = box;
  box.value = read;
  box.setSelectionRange(selectionStart, selectionEnd);
}

/**
 * shadcn/ui Input — standard `<input>` styled with project tokens.
 *
 * Visual model (2026-05-25, PR #135 final): Input mirrors the
 * segmented-control cards' active/inactive border system in the same
 * dialog:
 *   - Default state  → `border-border` (light `--neutral-200`)
 *     same as an *unselected* type card. Low contrast, signals
 *     "not yet interacted with".
 *   - Focus state    → `border-active-border` (`--color-muted-foreground`,
 *     middle gray) — same as the *selected* type card. Border color
 *     changes; thickness stays 1 px (no ring layered on top).
 *
 * The previous design used `focus-visible:ring-1` which stacked an
 * extra 1 px outline on top of the border, visibly thickening the
 * input on focus (reported by user). Switched to a border-color
 * change only so width stays constant.
 *
 * Background: `bg-transparent` inherits the parent surface (popover /
 * dialog / chrome). `shadow-sm` from the shadcn vendor default was
 * dropped — chrome-flat is the project standard.
 *
 * A number box (`inputMode` `numeric` or `decimal`) hands on European digits
 * whatever keyboard they are typed with.
 *
 * Pass through all native `<input>` props. Use with `<Label>` for a11y.
 */
const Input = React.forwardRef<HTMLInputElement, React.ComponentProps<'input'>>(
  ({ className, type, onChange, placeholder = '', ...props }, ref) => {
    const number = props.inputMode === 'numeric' || props.inputMode === 'decimal';
    return (
      <input
        // The words follow their own direction; an address always runs left to right.
        dir={type === 'email' || type === 'url' ? 'ltr' : 'auto'}
        type={type}
        // Always one, so CSS can tell when the box is empty.
        placeholder={placeholder}
        className={cn(
          'flex h-[var(--control-height)] w-full rounded-chrome border border-border bg-transparent px-3 py-1 text-base transition-colors',
          'file:border-0 file:bg-transparent file:text-sm file:font-medium file:text-foreground',
          'placeholder:text-muted-foreground',
          'focus:outline-none focus:border-active-border',
          'aria-invalid:border-status-error-foreground aria-invalid:focus:border-status-error-foreground',
          'disabled:cursor-not-allowed disabled:opacity-50',
          'md:text-sm',
          className,
        )}
        ref={ref}
        {...props}
        onChange={number && onChange !== undefined ? (event) => {
          readDigits(event.target);
          onChange(event);
        } : onChange}
      />
    );
  },
);
Input.displayName = 'Input';

export { Input };
