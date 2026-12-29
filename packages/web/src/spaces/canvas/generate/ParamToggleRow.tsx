// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * One switch inside a params popover: its name on the left, the state word and
 * the switch on the right.
 *
 * Shared by the audio and video pickers so a switch reads the same wherever it
 * appears — the name at the same weight and colour a param name carries in the
 * groups above and below it, and the switch on the popover's right edge, where
 * it lands on the same vertical line as every other switch regardless of how
 * wide the state word beside it happens to be.
 *
 * Only the switch itself throws it (inner#1691): a row laid out wide leaves
 * empty space between the name and the switch, and a click there, such as one
 * closing an open menu, must not change a setting. The name labels the switch
 * through `aria-labelledby`. The state word is what says which way the switch
 * is thrown: the track alone carries no word, so an off switch and a disabled
 * control look alike (contrast measured 2026-09-06: track against the popover
 * ground is 1.36:1, under SC 1.4.11's 3:1). While a rule holds the switch, the
 * rule's words and a lock stand in the state word's place (inner#2496), and the
 * switch's position shows the state.
 */

import * as React from 'react';

import { Switch } from '@web/components/ui/switch';
import { useTranslation } from '@web/i18n/use-translation';
import { LockNote } from '@web/spaces/canvas/generate/ParamOptionGroup';

interface ParamToggleRowProps {
  /** The switch's element id, and its test id. */
  id: string;
  /** The translated param name. */
  label: string;
  /** Whether the param is on. */
  checked: boolean;
  /** Called with the value the user threw the switch to. */
  onCheckedChange: (next: boolean) => void;
  /** Whether the switch takes no press now. */
  disabled?: boolean;
  /** Row spacing from the parent. */
  className?: string;
  /** A line under the row: what turning the switch on does, or what its present setting suits. */
  hint?: string;
  /**
   * Set while a rule holds the switch: it stays pressable but marked
   * `aria-disabled` and dimmed, and a press calls this to say why instead of
   * throwing it.
   */
  onLocked?: () => void;
  /** Which rule holds the switch, said where its state word stands; the switch itself shows the state (inner#2496). */
  note?: string;
}

/**
 * Renders one switch row.
 * @param root0 - Component props.
 * @param root0.id - The switch's element and test id.
 * @param root0.label - The translated param name.
 * @param root0.checked - Whether the param is on.
 * @param root0.onCheckedChange - Called with the new value.
 * @param root0.disabled - Whether the switch takes no press now.
 * @param root0.className - Row spacing from the parent.
 * @param root0.onLocked - Says why the switch is held, while a rule holds it.
 * @param root0.note - Which rule holds the switch, said where its state word stands.
 * @param root0.hint - A line under the row: what turning the switch on does, or what its present setting suits.
 * @returns The switch row.
 */
export function ParamToggleRow({
  id,
  label,
  checked,
  onCheckedChange,
  disabled,
  className,
  onLocked,
  note,
  hint,
}: ParamToggleRowProps): React.JSX.Element {
  const t = useTranslation();
  const nameId = React.useId();
  return (
    <div className={className}>
      <div className='flex items-center justify-between gap-3'>
        <span id={nameId} className='text-xs font-medium text-muted-foreground'>{label}</span>
        <span className='flex min-w-0 items-center gap-2'>
          {note === undefined ? (
            <span aria-hidden='true' className='text-xs text-muted-foreground'>
              {checked
                ? t('canvas.generatePanel.switchOn')
                : t('canvas.generatePanel.switchOff')}
            </span>
          ) : (
            <LockNote testId={`${id}-note`} note={note} />
          )}
          <Switch
            id={id}
            aria-labelledby={nameId}
            checked={checked}
            disabled={disabled}
            onCheckedChange={onLocked === undefined ? onCheckedChange : onLocked}
            aria-disabled={onLocked === undefined ? undefined : true}
            className={onLocked === undefined ? undefined : 'opacity-50'}
            data-testid={id}
          />
        </span>
      </div>
      {hint === undefined ? null : (
        <p data-testid={`${id}-hint`} className='mt-1.5 text-xs text-muted-foreground [word-break:auto-phrase]'>{hint}</p>
      )}
    </div>
  );
}
