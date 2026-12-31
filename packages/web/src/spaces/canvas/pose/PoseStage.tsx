// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import type { PoseFigure, PoseScene } from '@breatic/shared';
import * as React from 'react';

import { DirectionRegion } from '@web/components/DirectionRegion';
import { clamp } from '@web/lib/crop-math';
import { boxOf, handlesOf, jointsOf, moveFigure, pullHandle, stretchFigure, type Frame, type Point } from '@web/spaces/canvas/pose/pose-figure';
import { FigureArt } from '@web/spaces/canvas/pose/figure-art';
import { limbColor } from '@web/spaces/canvas/pose/pose-shapes';

/** The side of the square the picture is fitted in, in pixels: as tall, with the size under it, as a person's settings. */
const STAGE = 504;

/** What a drag makes of the figure pressed, for where the pointer is and where it was pressed. */
type Change = (to: Point, from: Point, frame: Frame) => PoseFigure;

/** Where the pointer is on the screen. */
type Pointer = Pick<React.PointerEvent, 'clientX' | 'clientY'>;

interface PoseStageProps {
  /** The figures as they show now, a drag under way included. */
  scene: PoseScene;
  /** The figure being adjusted, or null. */
  selected: PoseFigure | null;
  /** Choose a figure, or none. */
  onSelect: (id: number | null) => void;
  /** Show a changed figure without keeping it; null goes back to the kept one. */
  onPreview: (f: PoseFigure | null) => void;
  /** Keep a changed figure, as one step. */
  onCommit: (f: PoseFigure) => void;
}

/**
 * The picture being posed (inner#1827 design 5.3). A figure is dragged by its body, a limb by its joints, and the
 * square at the corner sizes it. A drag is one step, kept when it is let go.
 * @param root0 - Component props.
 * @param root0.scene - The figures as they show now.
 * @param root0.selected - The figure being adjusted, or null.
 * @param root0.onSelect - Choose a figure, or none.
 * @param root0.onPreview - Show a changed figure without keeping it.
 * @param root0.onCommit - Keep a changed figure, as one step.
 * @returns The picture.
 */
export const PoseStage = React.memo(function PoseStage({ scene, selected, onSelect, onPreview, onCommit }: PoseStageProps): React.JSX.Element {
  const svg = React.useRef<SVGSVGElement>(null);
  const drag = React.useRef<{ f: PoseFigure; change: Change; pressed: Pointer; last: PoseFigure | null } | null>(null);
  /** The square, in picture pixels, and how much of it is empty to the left of the picture and above it. */
  const side = Math.max(scene.w, scene.h);
  const left = (side - scene.w) / 2;
  const top = (side - scene.h) / 2;
  /** One screen pixel, in picture pixels. */
  const px = side / STAGE;

  /**
   * Where the pointer is in the picture.
   * @param e - The pointer.
   * @returns The place, in picture pixels.
   */
  const at = (e: Pointer): Point => {
    const r = svg.current!.getBoundingClientRect();
    return [((e.clientX - r.left) / r.width) * side - left, ((e.clientY - r.top) / r.height) * side - top];
  };

  /**
   * Choose what is pressed and follow the pointer until it is let go.
   * @param e - The press.
   * @param f - The figure pressed.
   * @param change - The figure for wherever the pointer goes.
   */
  const start = (e: React.PointerEvent, f: PoseFigure, change: Change): void => {
    e.stopPropagation();
    // On a Mac, Control and a click opens the browser's menu, and the release never comes.
    if (e.button !== 0 || e.ctrlKey) return;
    onSelect(f.id);
    drag.current = { f, change, pressed: { clientX: e.clientX, clientY: e.clientY }, last: null };
    svg.current!.setPointerCapture(e.pointerId);
  };

  const box = selected && boxOf(selected, scene);
  /** The middle of the size square: the box's corner, held in view however large the figure. */
  const corner: Point | null = box && [clamp(box.x + box.w, 5 * px - left, side - left - 5 * px), clamp(box.y, 5 * px - top, side - top - 5 * px)];
  const joints = selected && jointsOf(selected, scene);
  const dots = selected && joints ? handlesOf(selected).map((name) => ({ name, joint: name === 'head' ? 'crown' : name, color: limbColor(name) })) : [];
  /** How large the dots are: they shrink with a figure under 120 screen pixels, which they would hide. */
  const near = box ? clamp(Math.max(box.w, box.h) / px / 120, 0.45, 1) : 1;

  /**
   * Take hold of the dot or the corner square nearest to the pointer; what can be pressed is larger than what shows,
   * and overlaps where two are close.
   * @param e - The press.
   * @param f - The chosen figure.
   */
  const grab = (e: React.PointerEvent, f: PoseFigure): void => {
    const [x, y] = at(e);
    /**
     * How far a place is from the pointer.
     * @param place - The place.
     * @returns Pixels of the picture.
     */
    const away = (place: Point): number => Math.hypot(place[0] - x, place[1] - y);
    const { name, joint } = dots.reduce((a, b) => (away(joints![b.joint]) < away(joints![a.joint]) ? b : a));
    if (away(corner!) < away(joints![joint])) start(e, f, (to, from, frame) => stretchFigure(f, to[1] - from[1], px, frame, -top));
    else {
      start(e, f, (to, from, frame) => {
        // The joint goes as far as the pointer, wherever beside it the press was.
        const [jx, jy] = jointsOf(f, frame)[joint];
        return pullHandle(f, name, [jx + to[0] - from[0], jy + to[1] - from[1]], frame);
      });
    }
  };

  return (
    // The picture has a left and a right whatever the language.
    <DirectionRegion dir='ltr' className='overflow-hidden rounded-content-sm bg-canvas' style={{ width: STAGE, height: STAGE }}
      // A slider's key still held is let go first, while the figure it moves is the chosen one.
      onPointerDownCapture={() => (document.activeElement as HTMLElement | null)?.blur()}
      onPointerDown={() => onSelect(null)}>
      <svg
        ref={svg}
        data-testid='pose-stage'
        width={STAGE}
        height={STAGE}
        viewBox={`${-left} ${-top} ${side} ${side}`}
        className='block touch-none'
        onPointerMove={(e) => {
          if (drag.current === null) return;
          const { f, change, pressed } = drag.current;
          // Back where it was pressed is the figure as it was: a nearly straight limb would bend its natural way.
          drag.current.last = e.clientX === pressed.clientX && e.clientY === pressed.clientY ? f : change(at(e), at(pressed), scene);
          onPreview(drag.current.last);
        }}
        onPointerUp={() => {
          const last = drag.current?.last;
          drag.current = null;
          if (last) onCommit(last);
        }}
        // Also what follows a release, which has kept the drag by then, and a release that never came.
        onLostPointerCapture={() => {
          drag.current = null;
          onPreview(null);
        }}
      >
        {/* The picture cuts its figures off at its edges, as the stored one will. */}
        <svg width={scene.w} height={scene.h}>
          <rect width={scene.w} height={scene.h} fill='white' />
          {scene.figures.map((f) => (
            <g key={f.id} data-testid={`pose-figure-${f.id}`} className='cursor-move'
              onPointerDown={(e) => start(e, f, (to, from, frame) => moveFigure(f, to[0] - from[0], to[1] - from[1], frame))}>
              <FigureArt f={f} frame={scene} />
            </g>
          ))}
        </svg>
        {selected && box && joints && corner ? (
          <>
            <rect x={box.x} y={box.y} width={box.w} height={box.h} fill='none' pointerEvents='none' className='stroke-status-selected' strokeWidth={px} />
            <g className='cursor-grab' onPointerDown={(e) => grab(e, selected)}>
              <rect data-testid='pose-grab-size' x={corner[0] - 12 * near * px} y={corner[1] - 12 * near * px} width={24 * near * px} height={24 * near * px}
                fill='transparent' className='cursor-nesw-resize' />
              {dots.map(({ name, joint }) => (
                <circle key={name} data-testid={`pose-grab-${name}`} cx={joints[joint][0]} cy={joints[joint][1]} r={12 * near * px} fill='transparent' />
              ))}
              {dots.map(({ name, joint, color }) => {
                const [x, y] = joints[joint];
                return (
                  <g key={name}>
                    <circle data-testid={`pose-handle-${name}`} cx={x} cy={y} r={5.5 * near * px} fill='white' className='stroke-status-selected' strokeWidth={1.5 * px} />
                    {color === undefined ? null : <circle cx={x} cy={y} r={3.6 * near * px} fill={color} />}
                  </g>
                );
              })}
              <rect data-testid='pose-handle-size' x={corner[0] - 5 * px} y={corner[1] - 5 * px} width={10 * px} height={10 * px}
                className='cursor-nesw-resize fill-status-selected' stroke='white' strokeWidth={px} />
            </g>
          </>
        ) : null}
      </svg>
    </DirectionRegion>
  );
});
