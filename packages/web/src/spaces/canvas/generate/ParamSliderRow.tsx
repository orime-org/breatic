// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import * as React from 'react';

import { DirectionRegion } from '@web/components/DirectionRegion';
import { Button } from '@web/components/ui/button';
import { Slider } from '@web/components/ui/slider';
import { useSliderGesture } from '@web/spaces/canvas/generate/use-slider-gesture';
import { cn } from '@web/lib/utils';

/**
 * Whether the value has landed on a named stop.
 *
 * Radix rounds to the step's decimal count before reporting, and the stops are
 * written at that precision, so the two meet exactly — the tolerance is what
 * keeps that true if a step ever divides less evenly.
 * @param shown - The value the slider is showing.
 * @param stop - The stop's value.
 * @returns True when the slider is sitting on that stop.
 */
function atStop(shown: number | undefined, stop: number): boolean {
  return shown !== undefined && Math.abs(shown - stop) < 1e-9;
}

/** A named position on a slider's range. */
export interface SliderStop {
  value: number;
  /** What the position is called, as the model's `value_labels` name it, in the interface language (`modelValueName`). */
  label: string;
}

interface ParamSliderRowProps {
  /** The param name, which is also what the committed value is keyed by. */
  name: string;
  label: string;
  min: number;
  max: number;
  step: number;
  /** Positions on the range with a name, ascending; absent when none have one. */
  stops?: readonly SliderStop[];
  /** The neutral point of a value that runs both ways; the fill starts here. */
  origin?: number;
  value: number | undefined;
  /** A value to show in place of `value` without writing it: the pose another input has on screen. */
  draft?: number;
  /** Called with the value the thumb is moved to, before it is written. */
  onDraft?: (value: number) => void;
  /** Called whenever the row drops its draft: a gesture ends (capture let go, key let go, focus left) or a new key or pointer press starts. */
  onDraftEnd?: () => void;
  /** How a value reads beside the label, in its own unit. */
  format: (value: number) => React.ReactNode;
  onChange: (partial: Record<string, number>) => void;
  /** Prefix of every test id this row renders. */
  testIdPrefix: string;
  className: string | undefined;
  /** The value has a left and a right of its own: the slider runs left to right in every language. */
  leftToRight?: boolean;
  /** Whether the slider takes input. */
  disabled?: boolean;
}

/**
 * Where a range that runs both ways around zero fills from: zero, so a neutral value shows no fill.
 * @param min - The range's lowest value.
 * @param max - The range's highest value.
 * @returns Zero for a range across zero, otherwise undefined (the fill starts at the low end).
 */
export function zeroOriginOf(min: number, max: number): number | undefined {
  return min < 0 && max > 0 ? 0 : undefined;
}

/**
 * One numeric param as a slider, written to the document once per gesture
 * ({@link useSliderGesture}).
 * @param root0 - Props.
 * @param root0.name - The param name.
 * @param root0.label - The param's name as the user reads it.
 * @param root0.min - The range's floor.
 * @param root0.max - The range's ceiling.
 * @param root0.step - The range's increment.
 * @param root0.stops - Named positions on the range, if any.
 * @param root0.origin - The neutral point the fill starts from, if any.
 * @param root0.value - The stored value.
 * @param root0.draft - A value to show without writing it.
 * @param root0.onDraft - Called with the value the thumb is moved to.
 * @param root0.onDraftEnd - Called whenever the row drops its draft.
 * @param root0.format - How a value reads beside the label.
 * @param root0.onChange - Called with the committed param.
 * @param root0.testIdPrefix - Prefix of every test id.
 * @param root0.className - Row spacing.
 * @param root0.leftToRight - Whether the slider runs left to right in every language.
 * @param root0.disabled - Whether the slider takes input.
 * @returns The row.
 */
export function ParamSliderRow({
  name,
  label,
  min,
  max,
  step,
  stops,
  origin,
  value,
  draft,
  onDraft,
  onDraftEnd,
  format,
  onChange,
  testIdPrefix,
  className,
  leftToRight = false,
  disabled,
}: ParamSliderRowProps): React.JSX.Element {
  const onCommit = React.useCallback((next: number) => onChange({ [name]: next }), [onChange, name]);
  const { shown, handlers } = useSliderGesture({ value, draft, onDraft, onDraftEnd, onCommit });

  const slider = (
    <Slider
      className='text-foreground'
      data-testid={`${testIdPrefix}-${name}-slider`}
      aria-label={label}
      disabled={disabled}
      min={min}
      max={max}
      step={step}
      origin={origin}
      value={shown === undefined ? [min] : [shown]}
      // Radix reports a value already rounded to the step's decimal count
      // (`roundValue(…, getDecimalCount(step))` in its own snapping), so the
      // float error of repeated addition never reaches here.
      {...handlers}
    />
  );

  return (
    <div className={className}>
      <div className='mb-1.5 flex items-center justify-between'>
        <span className='text-xs font-medium text-muted-foreground'>{label}</span>
        <span
          data-testid={`${testIdPrefix}-${name}-value`}
          // Digits line up as the value changes rather than shifting the label.
          className='text-xs tabular-nums text-muted-foreground'
        >
          {shown === undefined ? null : <bdi>{format(shown)}</bdi>}
        </span>
      </div>
      {leftToRight ? <DirectionRegion dir='ltr'>{slider}</DirectionRegion> : slider}
      {stops && (
        // Under the track, each word centred on the value it names. A word at
        // either end of the range is pinned to that end instead, so it lines
        // up with the track's edge rather than hanging half past it; the
        // negative margin pulls a pinned word's own padding back off the edge.
        // Each word sits at the top of its 24px box, close under the track.
        <div className='relative -mx-1 mt-1.5 h-6'>
          {stops.map((stop) => {
            const edge = stop.value === min ? 'start' : stop.value === max ? 'end' : undefined;
            const along = ((stop.value - min) / (max - min)) * 100;
            return (
              <Button
                key={stop.value}
                type='button'
                variant='ghost'
                size={null}
                aria-pressed={atStop(shown, stop.value)}
                data-testid={`${testIdPrefix}-${name}-stop-${stop.value}`}
                data-edge={edge}
                style={edge === 'end' ? { insetInlineEnd: 0 } : { insetInlineStart: `${along}%` }}
                className={cn(
                  // 24px tall so the word is a pointer target the standard takes
                  // (WCAG 2.2 SC 2.5.8 AA). The words sit 6px under a 12px slider
                  // thumb, close enough that the spacing exception cannot rescue
                  // an undersized one: at 16px the two 24px circles were 20.3px
                  // apart, so a click meant for a label dragged the value instead.
                  // The text keeps its own size — only the box around it grows.
                  'absolute top-0 h-6 items-start whitespace-nowrap px-1 text-2xs',
                  edge === undefined && '-translate-x-1/2 rtl:translate-x-1/2',
                  atStop(shown, stop.value)
                    ? 'text-foreground'
                    : 'font-normal text-muted-foreground',
                )}
                onClick={() => onChange({ [name]: stop.value })}
              >
                {stop.label}
              </Button>
            );
          })}
        </div>
      )}
    </div>
  );
}
