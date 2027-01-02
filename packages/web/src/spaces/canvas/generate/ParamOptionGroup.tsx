// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import * as React from 'react';
import { Lock } from 'lucide-react';

import { Button } from '@web/components/ui/button';
import { cn } from '@web/lib/utils';

/** One selectable option: what gets reported, and what the user reads. */
export interface ParamOption {
  /** Reported to `onSelect` — the catalog's own value, types intact. */
  value: string | number;
  /** What the option button shows. */
  label: string;
  /** Whether it cannot be picked right now. */
  disabled?: boolean;
}

interface ParamOptionGroupProps {
  /** Section heading (e.g. Ratio / Resolution / Duration). */
  label: string;
  /** The options this parameter offers; the section renders nothing when empty. */
  options: readonly ParamOption[];
  /** The currently selected value, compared by identity against each option. */
  value: string | number | undefined;
  /** Called with the picked option's value. */
  onSelect: (value: string | number) => void;
  /** `data-testid` stem; each option appends its own value. */
  testIdPrefix: string;
  /** Extra classes on the section wrapper (spacing between stacked groups). */
  className?: string;
  /**
   * Whether every option takes the same width, as in a mini-tool panel's
   * columns (inner#1304); a row that cannot hold every label wraps.
   */
  even?: boolean;
  /**
   * Whether no row takes more than three, for five options that would
   * otherwise leave the last one a whole row (inner#2234). Each starts at 26%
   * of the row, so a fourth never fits.
   */
  threes?: boolean;
  /** Whether the options list one to a row, for long labels of equal weight; a label longer than the row wraps. */
  stack?: boolean;
  /**
   * A fixed number of equal columns, for a group whose option count never
   * changes; four become two in a language whose labels need the width
   * (inner#2466).
   */
  columns?: keyof typeof GRID_COLUMNS;
  /**
   * Set while a rule holds the value: the options stay pressable but marked
   * `aria-disabled`, and a press calls this to say why instead of picking.
   */
  onLocked?: () => void;
  /** A line beside the heading, saying which rule holds the value while one does (inner#2410). */
  note?: string;
}

/** Tailwind needs each grid class written out whole to generate it. */
const GRID_COLUMNS = { 3: 'grid-cols-3', 4: 'grid-cols-4' } as const;

/**
 * The widest label four columns of a mini-tool panel hold: a column leaves
 * 72px of text, which is "Treble boost" or six Chinese characters.
 */
const FOUR_COLUMN_LABEL_WIDTH = 12;

/** A Chinese, Japanese or Korean character, as wide as two Latin ones. */
const WIDE_CHAR = /[\p{scx=Han}\p{scx=Hiragana}\p{scx=Katakana}\p{scx=Hangul}]/gu;

/**
 * How wide a label is, in Latin characters.
 * @param label - The label.
 * @returns Its characters, a wide one counted twice.
 */
export function labelWidth(label: string): number {
  return label.replace(WIDE_CHAR, '$&$&').length;
}

/**
 * How one option button looks, in every params popover and in the camera
 * command picker, so an option reads the same wherever it is offered.
 *
 * max-w + truncate: catalog values carry no length cap at the sanitize
 * boundary — a verbose value must clip inside the popover, not overflow it.
 */
export const PARAM_OPTION_CLASS =
  // Each row takes as many options as fit at their own text width (never
  // under 3rem) and then stretches them to span the width, the last row
  // included — a group whose count does not divide evenly ends on a wide
  // option rather than on a narrow one beside 177px of nothing. The basis is
  // the text: `truncate` makes the minimum width 0, so a fixed basis packs
  // a long label into a slot narrower than its text and cuts it.
  'grow basis-auto min-w-12 ' +
  // The height is stated rather than left to the padding, so every option in
  // every params popover is one height and the next one added has a value to
  // copy. `--btn-compact` is the shortest rung the chrome ladder states.
  'h-[var(--btn-compact)] ' +
  'max-w-full truncate rounded-overlay border border-border px-2 text-xs text-foreground transition-colors ' +
  'hover:bg-accent focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring ' +
  'aria-[current=true]:border-active-border aria-[current=true]:bg-accent-strong ' +
  // The whole group shares this list, so hover has to answer the same way:
  // plain hover outranks the chosen fill and would take the mark off the
  // option the pointer is on.
  'aria-[current=true]:hover:bg-accent-strong ' +
  'disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:bg-transparent';

/**
 * Which rule holds a setting, beside its name: a lock and the rule's words, in every params popover.
 * @param root0 - Component props.
 * @param root0.testId - The note's test id.
 * @param root0.note - The rule's words.
 * @returns The note.
 */
export function LockNote({ testId, note }: { testId: string; note: string }): React.JSX.Element {
  return (
    <span data-testid={testId} className='flex min-w-0 items-center gap-1 text-xs text-muted-foreground'>
      <Lock className='h-3 w-3 shrink-0' aria-hidden='true' />
      <span className='truncate'>{note}</span>{/* direction:allow -- the interface's own words */}
    </span>
  );
}

/**
 * One parameter rendered as a labelled row of options — the single shape all
 * option-style params use (user 2026-08-08: ratio, resolution and duration are
 * one form, not three).
 *
 * An empty option list renders nothing at all, which is how "the model does not
 * declare this parameter" reaches the user: the group is absent rather than
 * present and empty.
 *
 * Deliberately NOT wrapped in `React.memo`: both callers build `options` from
 * the active model during render, so the array identity changes every time and
 * a memo could never bail. Leaving one on would advertise a saving that does
 * not exist and send the next person profiling this panel looking elsewhere.
 * The pickers that own these groups ARE memoized, which is where the bail
 * actually happens.
 * @param root0 - Component props.
 * @param root0.label - Section heading.
 * @param root0.options - The offered options.
 * @param root0.value - The current selection.
 * @param root0.onSelect - Called with the picked value.
 * @param root0.testIdPrefix - `data-testid` stem for the options.
 * @param root0.className - Extra classes on the wrapper.
 * @param root0.even - Whether every option takes the same width.
 * @param root0.threes - Whether no row takes more than three options.
 * @param root0.stack - Whether the options list one to a row.
 * @param root0.columns - A fixed number of equal columns, for a group whose option count never changes.
 * @param root0.onLocked - Says why the value is held, while a rule holds it.
 * @param root0.note - Said beside the heading while a rule holds the value.
 * @returns The option group, or null when there is nothing to offer.
 */
export function ParamOptionGroup({
  label,
  options,
  value,
  onSelect,
  testIdPrefix,
  className,
  even = false,
  threes = false,
  stack = false,
  columns,
  onLocked,
  note,
}: ParamOptionGroupProps): React.JSX.Element | null {
  if (options.length === 0) return null;
  return (
    <div className={className}>
      {note === undefined ? (
        label === '' ? null : <p className='mb-1.5 text-xs font-medium text-muted-foreground'>{label}</p>
      ) : (
        <div className='mb-1.5 flex items-center justify-between gap-2'>
          <p className='text-xs font-medium text-muted-foreground'>{label}</p>
          <LockNote testId={`${testIdPrefix}-note`} note={note} />
        </div>
      )}
      {/*
        Rows that fill the popover's width, rather than options sized to their
        own text. Natural widths leave whatever the last row could not fit as
        dead space on the right — 75px in the ten-preset duration group, against
        the 12px padding on the left, and a different amount per row.
      */}
      <div className={stack ? 'flex flex-col gap-1.5' : columns === undefined ? 'flex flex-wrap gap-1.5' : cn('grid gap-1.5', columns === 4 && options.some((option) => labelWidth(option.label) > FOUR_COLUMN_LABEL_WIDTH) ? 'grid-cols-2' : GRID_COLUMNS[columns])} data-layout={stack ? 'stack' : undefined}>
        {options.map((option) => (
          <Button
            key={String(option.value)}
            type='button'
            variant={null}
            size={null}
            data-testid={`${testIdPrefix}-${String(option.value)}`}
            aria-current={value === option.value}
            aria-disabled={onLocked === undefined ? undefined : true}
            disabled={option.disabled}
            onClick={() => (onLocked === undefined ? onSelect(option.value) : onLocked())}
            className={cn(PARAM_OPTION_CLASS, stack && 'h-auto min-h-[var(--btn-compact)] justify-start whitespace-normal py-1 text-start', even && !stack && columns === undefined && 'basis-0 min-w-fit px-1', columns !== undefined && 'px-1', threes && 'basis-[26%] min-w-fit px-1', onLocked !== undefined && value !== option.value && 'opacity-50')}
          >
            {option.label}
          </Button>
        ))}
      </div>
    </div>
  );
}
