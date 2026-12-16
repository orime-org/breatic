// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import * as React from 'react';

import { MIN_CROP_PX, MIN_NATURAL_CROP_PX, isCropUsable, type CropRect, type CropSize } from '@web/lib/crop-math';
import type { BoxSize } from '@web/spaces/canvas/crop/crop-geometry';
import { SelectionFrame } from '@web/spaces/canvas/selection/SelectionFrame';

interface NodeCropFrameProps {
  /** Prefix of every test id, one per crop kind. */
  testIdPrefix: string;
  /** Where the shown media sits inside the node's outer wrapper. */
  at: { x: number; y: number };
  /** The shown media's size in the node's layout pixels. */
  box: BoxSize;
  /** The marquee in box pixels, or null when there is none. */
  rect: CropRect | null;
  /** The width-to-height ratio a gesture holds to, or null when free. */
  ratio: number | null;
  /** The material's own size, for the gauge a released gesture must pass. */
  natural: CropSize | null;
  /** The canvas zoom, which the handles cancel. */
  zoom: number;
  /**
   * A pointer position in box pixels.
   * @param clientX - The pointer's viewport x.
   * @param clientY - The pointer's viewport y.
   */
  toBoxPoint: (clientX: number, clientY: number) => { x: number; y: number };
  /** Called with the marquee as a gesture shapes it, null to drop it. */
  onChange: (rect: CropRect | null) => void;
  /**
   * Counts the times the marquee was written by anyone but this box (Cancel, a ratio item, the panel, a reset); a new
   * count ends the gesture.
   */
  writtenElsewhere: number;
}

/**
 * The crop box drawn inside a node over its picture (inner#888 §7.4.1), on the shared selection frame (inner#2263): the
 * outside dimmed, the marquee written to the draft as a gesture shapes it, and a released gesture, or one cut off by this
 * box going away, that leaves a marquee Confirm could not accept drops it.
 * @param root0 - Component props.
 * @param root0.testIdPrefix - Prefix of every test id.
 * @param root0.at - Where the media sits inside the wrapper.
 * @param root0.box - The media's layout size.
 * @param root0.rect - The marquee in box pixels.
 * @param root0.ratio - The ratio a gesture holds to.
 * @param root0.natural - The material's own size.
 * @param root0.zoom - The canvas zoom.
 * @param root0.toBoxPoint - Maps a pointer into box pixels.
 * @param root0.onChange - Receives the marquee a gesture shapes.
 * @param root0.writtenElsewhere - Counts the writes made by others.
 * @returns The box.
 * @throws {never} Never.
 */
export function NodeCropFrame({ testIdPrefix, at, box, rect, ratio, natural, zoom, toBoxPoint, onChange, writtenElsewhere }: NodeCropFrameProps): React.JSX.Element {
  const gauge = React.useRef({ box, natural, onChange });
  gauge.current = { box, natural, onChange };
  /**
   * Keeps a finished marquee Confirm can accept, and drops any other.
   * @param next - The finished marquee, or null to drop it.
   * @throws {never} Never.
   */
  const onCommit = React.useCallback((next: CropRect | null): void => {
    const held = gauge.current;
    held.onChange(next !== null && isCropUsable(next, held.box, held.natural) ? next : null);
  }, []);
  // A key resize stops at the usable size, the same gauge a release is held to (`isCropUsable`).
  const minSize = React.useMemo(() => natural === null || box.width <= 0 || box.height <= 0
    ? { width: MIN_CROP_PX, height: MIN_CROP_PX }
    : { width: MIN_NATURAL_CROP_PX * box.width / natural.width, height: MIN_NATURAL_CROP_PX * box.height / natural.height },
  [natural, box.width, box.height]);
  return (
    <SelectionFrame testIdPrefix={testIdPrefix} at={at} box={box} rect={rect} ratio={ratio} zoom={zoom} outside='dim' tone='selected' drawable
      toBoxPoint={toBoxPoint} onPreview={onChange} onCommit={onCommit} writtenElsewhere={writtenElsewhere} minSize={minSize} />
  );
}
