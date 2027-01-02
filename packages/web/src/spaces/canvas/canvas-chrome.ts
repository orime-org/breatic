// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import type { Rect } from '@web/spaces/canvas/group-geometry';
import { CHROME_GAP_PX } from '@web/spaces/canvas/frame-built-node';
import { FRAME_PADDING, type Padding } from '@web/spaces/canvas/lib/place-flow';

/**
 * What the project page floats over the canvas: its menu and its viewport
 * toolbar, which sit beside the Space outlets.
 * @param container - The canvas's own element.
 * @returns Their boxes, in screen pixels from the canvas's top left.
 */
export function chromeBoxes(container: HTMLElement): Rect[] {
  const origin = container.getBoundingClientRect();
  const stage = container.closest('[data-space-outlet]')?.parentElement;
  return [...(stage?.querySelectorAll<HTMLElement>('[data-canvas-chrome]') ?? [])].map((el) => {
    const box = el.getBoundingClientRect();
    return { x: box.left - origin.left, y: box.top - origin.top, width: box.width, height: box.height };
  });
}

/**
 * The room to leave around what the camera frames, so nothing floating over
 * the canvas covers it: each box is kept clear along the side it stands
 * nearest to, the other sides keep the usual room.
 * @param boxes - What floats over the canvas (`chromeBoxes`).
 * @param pane - The canvas pane's size in screen pixels.
 * @param pane.width - Its width.
 * @param pane.height - Its height.
 * @returns The padding to frame with.
 */
export function paddingClearOf(boxes: readonly Rect[], pane: { width: number; height: number }): Padding {
  const reach = { top: 0, right: 0, bottom: 0, left: 0 };
  for (const box of boxes) {
    const right = box.x + box.width;
    const bottom = box.y + box.height;
    // Slid away while nodes are picked for a panel, or not drawn at all.
    if (box.width === 0 || right <= 0 || bottom <= 0 || box.x >= pane.width || box.y >= pane.height) continue;
    const depths = { top: bottom, right: pane.width - box.x, bottom: pane.height - box.y, left: right };
    const side = (Object.keys(depths) as (keyof typeof depths)[]).reduce((a, b) => (depths[b] < depths[a] ? b : a));
    reach[side] = Math.max(reach[side], depths[side] + CHROME_GAP_PX);
  }
  /**
   * One side's padding.
   * @param px - How far in what floats along it reaches.
   * @param length - The pane's length across that side.
   * @returns The usual room, or more where that reaches further in.
   */
  const side = (px: number, length: number): number | `${number}px` =>
    px > (length - length / (1 + FRAME_PADDING)) / 2 ? `${px}px` : FRAME_PADDING;
  return {
    top: side(reach.top, pane.height),
    right: side(reach.right, pane.width),
    bottom: side(reach.bottom, pane.height),
    left: side(reach.left, pane.width),
  };
}
