// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * How many results a picture or video run makes (inner#2037): 1, 2 or 4, on every model, in the panel's bottom row.
 */

import * as React from 'react';
import { OUTPUT_COUNTS, type OutputCount } from '@breatic/shared';
import { Button } from '@web/components/ui/button';
import { useTranslation } from '@web/i18n/use-translation';
import { cn } from '@web/lib/utils';
import { PARAM_OPTION_CLASS } from '@web/spaces/canvas/generate/ParamOptionGroup';

interface OutputCountControlProps {
  value: OutputCount;
  onChange: (count: OutputCount) => void;
}

/**
 * The count control: its name, then one option per count, the node's marked.
 * @param props - The count and what a pick does.
 * @param props.value - The count the node holds.
 * @param props.onChange - Called with the picked count.
 * @returns The control.
 */
export const OutputCountControl = React.memo(function OutputCountControl({ value, onChange }: OutputCountControlProps): React.JSX.Element {
  const t = useTranslation();
  return (
    <div data-testid='generate-output-count' className='flex shrink-0 items-center gap-1.5'>
      <span className='whitespace-nowrap text-xs text-muted-foreground'>{t('canvas.generatePanel.outputCount')}</span>
      <div className='flex items-center gap-1'>
        {OUTPUT_COUNTS.map((count) => (
          <Button
            key={count}
            type='button'
            variant={null}
            size={null}
            data-testid={`generate-output-count-${String(count)}`}
            aria-current={value === count}
            onClick={() => onChange(count)}
            className={cn(PARAM_OPTION_CLASS, 'min-w-0 grow-0 px-2')}
          >
            {count}
          </Button>
        ))}
      </div>
    </div>
  );
});
