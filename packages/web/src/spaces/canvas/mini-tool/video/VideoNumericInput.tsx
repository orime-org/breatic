// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import * as React from 'react';

import { formatDecimal } from '@web/lib/format-decimal';
import { Input } from '@web/components/ui/input';
import { parseDecimal } from '@web/lib/parse-decimal';
import { shownNumber, typedNumber } from '@web/lib/typed-number';

/**
 * A time as a seconds field shows it: rounded up to the millisecond, which stays inside its frame at any rate up to
 * 1000 fps, so the shown time typed back covers the same frame; the tolerance keeps an exact millisecond from rounding up.
 * @param seconds - The time.
 * @returns The shown seconds.
 * @throws {never} Never.
 */
export function fieldSeconds(seconds: number): number {
  return Math.ceil(seconds * 1000 - 1e-6) / 1000;
}

export interface NumericProps {
  value: number;
  label: string;
  testId: string;
  min: number;
  max?: number;
  exclusiveMin?: boolean;
  exclusiveMax?: boolean;
  disabled: boolean;
  onChange: (value: number) => void;
  /** Reports whether the shown text is invalid, and whether that is a number past `max`. */
  onInvalidChange?: (key: string, invalid: boolean, overMax?: boolean) => void;
  /** Shows the stored value unmarked even outside the limits; typed text is still checked. */
  storedUnmarked?: boolean;
  /** Marks the field invalid whatever it holds, as a value found outside the selected version is. */
  marked?: boolean;
  /**
   * Called when the user leaves the field (not when the window loses focus) with the number it shows, null when that text
   * is not one it takes; with it, Enter also leaves the field.
   */
  onSettle?: (value: number | null) => void;
}

/**
 * Retains partial numeric edits while only committing valid persisted values.
 * @throws {never} Never.
 * @param props - The current values and the callbacks that own edits.
 * @returns The current value derived from these inputs.
 */
export function VideoNumericInput(props: NumericProps): React.JSX.Element {
  const { value: persisted, testId, onInvalidChange } = props;
  const [typed, setTyped] = React.useState(() => typedNumber(formatDecimal(props.value)));
  const written = React.useRef(props.value);
  const onChange = React.useRef(props.onChange);
  onChange.current = props.onChange;
  const shown = parseDecimal(typed.text, typed.locale) ?? NaN;
  const overMax = Number.isFinite(shown) && props.max !== undefined && (shown > props.max || props.exclusiveMax === true && shown === props.max);
  const invalid = !Number.isFinite(shown) || shown < props.min || (props.exclusiveMin === true && shown === props.min) || overMax;
  // The one writer: the shown number once it is accepted and not yet written, after a keystroke or after a limit moved
  // under refused text. Declared before the sync below, so in the commit where the stored value changes elsewhere the
  // shown text is not written back over it.
  React.useEffect(() => {
    if (!invalid && shown !== written.current) {
      written.current = shown;
      onChange.current(shown);
    }
  }, [invalid, shown]);
  React.useEffect(() => {
    if (persisted !== written.current) {
      written.current = persisted;
      setTyped(typedNumber(formatDecimal(persisted)));
    }
  }, [persisted]);
  // Reported under the field's current key whenever the shown text, a limit or the key changes, so a row that moves to
  // another position or a limit that moves under the text still blocks the run.
  React.useEffect(() => {
    onInvalidChange?.(testId, invalid, overMax);
    return () => onInvalidChange?.(testId, false);
  }, [onInvalidChange, testId, invalid, overMax]);
  const { onSettle } = props;
  return <Input type='text' inputMode='decimal' autoComplete='off' value={shownNumber(typed, parseDecimal)} aria-label={props.label} data-testid={props.testId} aria-invalid={props.marked === true || invalid && !(props.storedUnmarked === true && shown === persisted)} disabled={props.disabled} className='h-[var(--control-height)] min-w-0 px-2 text-xs tabular-nums md:text-xs' onBlur={(event) => {
    // The window going to another app or tab blurs the field with the user still in it; what is typed stays for them.
    if (event.currentTarget.ownerDocument.hasFocus()) onSettle?.(invalid ? null : shown);
  }} onKeyDown={(event) => {
    if (event.key === 'Enter' && onSettle !== undefined) event.currentTarget.blur();
  }} onChange={(event) => setTyped(typedNumber(event.currentTarget.value))} />;
}
