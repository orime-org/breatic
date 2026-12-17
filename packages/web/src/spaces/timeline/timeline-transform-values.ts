// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * A layer's place in the frame as the properties panel shows it: the offset in whole pixels of the frame, scale as a
 * percentage and rotation in degrees, each to one decimal. The panel and the Agent's read of a Timeline (inner#1451)
 * both show it through here.
 */

import { timelineLayerOffsetPixels, type TimelineLayerTransform } from '@breatic/shared';

/** One part of a layer's place in the frame. */
export type TimelineTransformField = 'x' | 'y' | 'scaleX' | 'scaleY' | 'rotation';

/** Each part's value: the offset in canvas pixels of the frame, the rest as stored. */
export type TimelineTransformValues = Record<TimelineTransformField, number>;

/**
 * The values the fields show for a stored transform, before rounding.
 * @param transform - The stored transform.
 * @param frame - The frame size.
 * @param frame.width - Frame width in canvas pixels.
 * @param frame.height - Frame height in canvas pixels.
 * @returns The values.
 * @throws {never} Never.
 */
export function timelineTransformValues(transform: TimelineLayerTransform, frame: { width: number; height: number }): TimelineTransformValues {
  const { x, y } = timelineLayerOffsetPixels(frame, transform);
  return { x, y, scaleX: transform.scaleX, scaleY: transform.scaleY, rotation: transform.rotation };
}

/**
 * A part as the field shows it: whole pixels of the frame, a percentage or degrees with one decimal.
 * @param field - The part.
 * @param value - Its value: X and Y in pixels of the frame, the rest as stored.
 * @returns The shown number.
 * @throws {never} Never.
 */
export function shownTransformValue(field: TimelineTransformField, value: number): number {
  if (field === 'x' || field === 'y') return Math.round(value);
  return Math.round((field === 'rotation' ? value : value * 100) * 10) / 10;
}
