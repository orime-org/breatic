// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import * as React from 'react';

import { useTranslation } from '@web/i18n/use-translation';
import { formatResolution } from '@web/spaces/canvas/nodes/_shared/NodeResolutionBadge';

interface ExpandSizeRowProps {
  /** The expanded result's width in pixels. */
  width: number;
  /** The expanded result's height in pixels. */
  height: number;
}

/**
 * The expand result's size, read in the panel of the video and the image expand alike (inner#2263 design §5.1): the frame
 * on the node carries no label, as no crop or expand frame does.
 * @param props - The result's size.
 * @param props.width - Its width.
 * @param props.height - Its height.
 * @returns The row.
 * @throws {never} Never.
 */
export const ExpandSizeRow = React.memo(function ExpandSizeRow({ width, height }: ExpandSizeRowProps): React.JSX.Element {
  const t = useTranslation();
  return (
    <div data-testid='mini-tool-expand-size' className='flex items-center justify-between rounded-chrome bg-muted px-2 py-1.5 text-xs'>
      <span className='text-muted-foreground'>{t('canvas.miniTool.param.rect.label')}</span>
      <span className='tabular-nums'>{formatResolution(width, height)}</span>
    </div>
  );
});
