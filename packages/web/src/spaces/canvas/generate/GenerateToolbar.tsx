// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { Plus } from 'lucide-react';
import * as React from 'react';

import { useTranslation } from '@web/i18n/use-translation';
import { StyleArea, ToggleTool } from '@web/spaces/canvas/generate/generate-tools';

interface GenerateToolbarProps {
  /** Toggle the "select a reference from the canvas" mode (enter, or exit while active). */
  onReference: () => void;
  /**
   * Whether the reference pick is running — renders the button in its active
   * (highlighted) state so it reads as a toggle (user 2026-07-12 G).
   */
  referenceActive?: boolean;
  /**
   * How many style images the model takes, or undefined when it takes none
   * and no style area is drawn (inner#826).
   */
  styleCap: number | undefined;
  /** The node's style images, in pick order. */
  styleImages: readonly string[];
  /** Enter / exit the style pick, which adds one image per click. */
  onStylePick: () => void;
  /** Whether the style pick is running. */
  styleActive: boolean;
  /** Take one style image out. */
  onRemoveStyle: (url: string) => void;
}

/**
 * The Generate panel's top tool row: Reference, a live canvas pick with a
 * hover tooltip describing what it does. It is live in BOTH modes and takes
 * no disabled flag, and its pick does not scope by mode (since #1797). So what
 * a t2i node cannot use is refused on the reference ROW, which dims and says
 * why this mode has no use for it (#1952 / #1986). When the model takes style images, a divider
 * follows and then the style area: one thumbnail per held image, each with its
 * own X, and while there is room an add control: a palette over "Style"
 * while empty, a plus over n/cap once one is held (inner#826).
 * @param root0 - Component props.
 * @param root0.onReference - Enter the reference-pick mode.
 * @param root0.referenceActive - Whether the reference pick is running.
 * @param root0.styleCap - How many style images the model takes; undefined draws no style area.
 * @param root0.styleImages - The node's style images, in pick order.
 * @param root0.onStylePick - Enter / exit the style pick.
 * @param root0.styleActive - Whether the style pick is running.
 * @param root0.onRemoveStyle - Take one style image out.
 * @returns The tool row.
 */
export const GenerateToolbar = React.memo(function GenerateToolbar({
  onReference,
  referenceActive = false,
  styleCap,
  styleImages,
  onStylePick,
  styleActive,
  onRemoveStyle,
}: GenerateToolbarProps): React.JSX.Element {
  const t = useTranslation();
  return (
    <div className='flex items-center gap-1' role='group'>
      <ToggleTool
        testId='generate-tool-reference'
        label={t('canvas.generatePanel.reference')}
        tip={t('canvas.generatePanel.referenceTip')}
        Icon={Plus}
        onClick={onReference}
        active={referenceActive}
      />
      <StyleArea
        dividerTestId='generate-tool-sep'
        cap={styleCap}
        images={styleImages}
        onPick={onStylePick}
        active={styleActive}
        onRemove={onRemoveStyle}
      />
    </div>
  );
});
