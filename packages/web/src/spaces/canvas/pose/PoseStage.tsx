// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import type { PoseFigure, PoseScene } from '@breatic/shared';
import * as React from 'react';

import { DirectionRegion } from '@web/components/DirectionRegion';
import { clamp } from '@web/lib/crop-math';
import { boxOf, groundOf, handlesOf, jointsOf, moveFigure, pullHandle, scaleFigure, type Frame, type Point } from '@web/spaces/canvas/pose/pose-figure';
import { FigureArt } from '@web/spaces/canvas/pose/figure-art';

/** The side of the square the picture is fitted in, in pixels. */
const STAGE = 440;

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
  const shown = Math.min(STAGE / scene.w, STAGE / scene.h);
  /** One screen pixel, in picture pixels. */
  const px = 1 / shown;

  /**
   * Where the pointer is in the picture.
   * @param e - The pointer.
   * @returns The place, in picture pixels.
   */
  const at = (e: Pointer): Point => {
    const r = svg.current!.getBoundingClientRect();
    return [((e.clientX - r.left) / r.width) * scene.w, ((e.clientY - r.top) / r.height) * scene.h];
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
  const joints = selected && jointsOf(selected, scene);
  /** The middle of the size square: the box's corner, held inside the picture however large the figure. */
  const corner: Point | null = box && [clamp(box.x + box.w, 5 * px, scene.w - 5 * px), clamp(box.y, 5 * px, scene.h - 5 * px)];

  return (
    // The picture has a left and a right whatever the language.
    <DirectionRegion dir='ltr' className='flex items-center justify-center overflow-hidden rounded-content-sm bg-canvas' style={{ width: STAGE, height: STAGE }}
      // A slider's key still held is let go first, while the figure it moves is the chosen one.
      onPointerDownCapture={() => (document.activeElement as HTMLElement | null)?.blur()}
      onPointerDown={() => onSelect(null)}>
      <svg
        ref={svg}
        data-testid='pose-stage'
        width={scene.w * shown}
        height={scene.h * shown}
        viewBox={`0 0 ${scene.w} ${scene.h}`}
        className='touch-none'
        style={{ backgroundColor: 'white' }}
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
        {scene.figures.map((f) => (
          <g key={f.id} data-testid={`pose-figure-${f.id}`} className='cursor-move'
            onPointerDown={(e) => start(e, f, (to, from, frame) => moveFigure(f, to[0] - from[0], to[1] - from[1], frame))}>
            <FigureArt f={f} frame={scene} />
          </g>
        ))}
        {selected && box && joints && corner ? (
          <g className='stroke-status-selected' strokeWidth={px}>
            <rect x={box.x} y={box.y} width={box.w} height={box.h} fill='none' pointerEvents='none' />
            {handlesOf(selected).map((name) => {
              const joint = name === 'head' ? 'crown' : name;
              const [x, y] = joints[joint];
              return (
                <circle key={name} data-testid={`pose-handle-${name}`} cx={x} cy={y} r={5.5 * px} fill='white' strokeWidth={1.5 * px} className='cursor-grab'
                  onPointerDown={(e) => start(e, selected, (to, from, frame) => {
                    // The joint goes as far as the pointer, wherever on the handle it was pressed.
                    const [jx, jy] = jointsOf(selected, frame)[joint];
                    return pullHandle(selected, name, [jx + to[0] - from[0], jy + to[1] - from[1]], frame);
                  })} />
              );
            })}
            <rect data-testid='pose-handle-size' x={corner[0] - 5 * px} y={corner[1] - 5 * px} width={10 * px} height={10 * px}
              className='cursor-nesw-resize fill-status-selected' stroke='white'
              onPointerDown={(e) => start(e, selected, (to, from, frame) => {
                // How tall the figure stands where it was pressed; a flat one at the top edge has next to nothing there.
                const tall = Math.max(groundOf(selected, frame) - from[1], 20 * px);
                return scaleFigure(selected, selected.size * Math.max(0.05, 1 + (from[1] - to[1]) / tall), frame);
              })} />
          </g>
        ) : null}
      </svg>
    </DirectionRegion>
  );
});
