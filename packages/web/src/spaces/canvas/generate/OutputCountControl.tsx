// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * How many results a picture, video, music or sound-effect run makes (inner#2037): 1, 2 or 4, on every such model, in
 * the panel's bottom row.
 */

import * as React from 'react';
import { OUTPUT_COUNTS, type OutputCount } from '@breatic/shared';
import { ChoiceMenu, type ChoiceMenuOption } from '@web/spaces/canvas/generate/ChoiceMenu';
import { useFollowCanvasViewport } from '@web/spaces/canvas/generate/use-follow-canvas-viewport';

interface OutputCountControlProps {
  value: OutputCount;
  onChange: (count: OutputCount) => void;
}

/** One row per count, showing only the number, as the mode, model and params pills show only their values. */
const OPTIONS: readonly ChoiceMenuOption[] = OUTPUT_COUNTS.map((count) => ({
  value: count,
  label: String(count),
  testId: `generate-output-count-${String(count)}`,
}));

/**
 * The count pill: the held number, which opens a list of the counts.
 * @param props - The count and what a pick does.
 * @param props.value - The count the node holds.
 * @param props.onChange - Called with a newly picked count.
 * @returns The pill.
 */
export const OutputCountControl = React.memo(function OutputCountControl({ value, onChange }: OutputCountControlProps): React.JSX.Element {
  const [open, setOpen] = React.useState(false);
  // Radix does not follow the canvas's CSS-transform pan and zoom.
  useFollowCanvasViewport(open);
  const select = React.useCallback((next: string | number): void => onChange(next as OutputCount), [onChange]);
  return (
    <ChoiceMenu value={value} options={OPTIONS} onSelect={select} triggerTestId='generate-output-count'
      triggerClassName='shrink-0 rounded-full'
      // Each row holds one digit, so the list is as wide as the pill it opens from.
      contentClassName='min-w-[var(--radix-popover-trigger-width)]'
      // Clipped at a screen edge rather than flipped, as the other pickers on the canvas are.
      side='top' avoidCollisions={false} onOpenChange={setOpen} />
  );
});
