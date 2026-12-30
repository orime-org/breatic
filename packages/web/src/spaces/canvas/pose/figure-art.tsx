// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/** A pose image's figures on screen: the same shapes the picture is made of, as SVG (inner#1827 design 5.2). */

import type { PoseFigure } from '@breatic/shared';
import * as React from 'react';

import { boxOf, type Frame } from '@web/spaces/canvas/pose/pose-figure';
import { figureShapes } from '@web/spaces/canvas/pose/pose-shapes';

/**
 * One figure as paths, for an `<svg>` whose units are the picture's pixels.
 * @param root0 - Component props.
 * @param root0.f - The figure.
 * @param root0.frame - The picture's size.
 * @returns The paths, from back to front.
 */
export const FigureArt = React.memo(function FigureArt({ f, frame }: { f: PoseFigure; frame: Frame }): React.JSX.Element {
  return (
    <>
      {figureShapes(f, frame).map((shape, i) => (
        <path key={i} d={shape.d} fill={shape.fill ?? 'none'} stroke={shape.stroke} strokeWidth={shape.width} strokeLinecap='round' strokeLinejoin='round' />
      ))}
    </>
  );
});

/** The picture a small one is drawn in; only the part around the figure shows. */
const THUMB_FRAME: Frame = { w: 1000, h: 1000 };

/**
 * A small picture of one figure, fitted to its box.
 * @param root0 - Component props.
 * @param root0.f - The figure.
 * @param root0.width - The box's width in pixels.
 * @param root0.height - The box's height in pixels.
 * @returns The picture.
 */
export const FigureThumb = React.memo(function FigureThumb({ f, width, height }: { f: PoseFigure; width: number; height: number }): React.JSX.Element {
  const box = boxOf(f, THUMB_FRAME);
  const pad = Math.max(box.w, box.h) * 0.04;
  return (
    <svg width={width} height={height} viewBox={`${box.x - pad} ${box.y - pad} ${box.w + pad * 2} ${box.h + pad * 2}`} aria-hidden='true' className='shrink-0'>
      <FigureArt f={f} frame={THUMB_FRAME} />
    </svg>
  );
});
