// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import type { PoseFigure, PoseScene } from '@breatic/shared';
import * as React from 'react';

import { DirectionRegion } from '@web/components/DirectionRegion';
import { boxOf, groundOf, handlesOf, jointsOf, moveFigure, pullHandle, scaleFigure, type Point } from '@web/spaces/canvas/pose/pose-figure';
import { FigureArt } from '@web/spaces/canvas/pose/figure-art';
import { replaceFigure } from '@web/spaces/canvas/pose/pose-edit';

/** The side of the square the picture is fitted in, in pixels. */
const STAGE = 440;

/** What a drag changes: the scene for wherever the pointer is, always from the scene the drag started on. */
type Change = (to: Point) => PoseScene;

interface PoseStageProps {
  /** The figures as they show now, a drag under way included. */
  scene: PoseScene;
  /** The figure being adjusted, or null. */
  selected: PoseFigure | null;
  /** Choose a figure, or none. */
  onSelect: (id: number | null) => void;
  /** Show a scene without keeping it; null goes back to the kept one. */
  onPreview: (scene: PoseScene | null) => void;
  /** Keep a scene, as one step. */
  onCommit: (scene: PoseScene) => void;
}

/**
 * The picture being posed (inner#1827 design 5.3). A figure is dragged by its body, a limb by its joints, and the
 * square at the corner sizes it. A drag is one step, kept when it is let go.
 * @param root0 - Component props.
 * @param root0.scene - The figures as they show now.
 * @param root0.selected - The figure being adjusted, or null.
 * @param root0.onSelect - Choose a figure, or none.
 * @param root0.onPreview - Show a scene without keeping it.
 * @param root0.onCommit - Keep a scene, as one step.
 * @returns The picture.
 */
export const PoseStage = React.memo(function PoseStage({ scene, selected, onSelect, onPreview, onCommit }: PoseStageProps): React.JSX.Element {
  const svg = React.useRef<SVGSVGElement>(null);
  const drag = React.useRef<{ change: Change; last: PoseScene | null } | null>(null);
  const shown = Math.min(STAGE / scene.w, STAGE / scene.h);
  /** One screen pixel, in picture pixels. */
  const px = 1 / shown;

  /**
   * Where the pointer is in the picture.
   * @param e - The pointer event.
   * @returns The place, in picture pixels.
   */
  const at = (e: React.PointerEvent): Point => {
    const r = svg.current!.getBoundingClientRect();
    return [((e.clientX - r.left) / r.width) * scene.w, ((e.clientY - r.top) / r.height) * scene.h];
  };

  /**
   * Choose what is pressed and follow the pointer until it is let go.
   * @param e - The press.
   * @param f - The figure pressed.
   * @param change - The figure for wherever the pointer goes, given where it was pressed.
   */
  const start = (e: React.PointerEvent, f: PoseFigure, change: (to: Point, from: Point) => PoseFigure): void => {
    e.stopPropagation();
    if (e.button !== 0) return;
    onSelect(f.id);
    const from = at(e);
    drag.current = { change: (to) => replaceFigure(scene, change(to, from)), last: null };
    svg.current!.setPointerCapture(e.pointerId);
  };

  const box = selected && boxOf(selected, scene);
  const joints = selected && jointsOf(selected, scene);

  return (
    // The picture has a left and a right whatever the language.
    <DirectionRegion dir='ltr' className='flex items-center justify-center overflow-hidden rounded-content-sm bg-canvas' style={{ width: STAGE, height: STAGE }}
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
          drag.current.last = drag.current.change(at(e));
          onPreview(drag.current.last);
        }}
        onPointerUp={() => {
          const last = drag.current?.last;
          drag.current = null;
          if (last) onCommit(last);
        }}
        onPointerCancel={() => {
          drag.current = null;
          onPreview(null);
        }}
      >
        {scene.figures.map((f) => (
          <g key={f.id} data-testid={`pose-figure-${f.id}`} className='cursor-move'
            onPointerDown={(e) => start(e, f, (to, from) => moveFigure(f, to[0] - from[0], to[1] - from[1], scene))}>
            <FigureArt f={f} frame={scene} />
          </g>
        ))}
        {selected && box && joints ? (
          <g className='stroke-status-selected' strokeWidth={px}>
            <rect x={box.x} y={box.y} width={box.w} height={box.h} fill='none' pointerEvents='none' />
            {handlesOf(selected).map((name) => {
              const [x, y] = joints[name === 'head' ? 'crown' : name];
              return (
                <circle key={name} data-testid={`pose-handle-${name}`} cx={x} cy={y} r={5.5 * px} fill='white' strokeWidth={1.5 * px} className='cursor-grab'
                  onPointerDown={(e) => start(e, selected, (to) => pullHandle(selected, name, to, scene))} />
              );
            })}
            <rect data-testid='pose-handle-size' x={box.x + box.w - 5 * px} y={box.y - 5 * px} width={10 * px} height={10 * px}
              className='cursor-nesw-resize fill-status-selected' stroke='white'
              onPointerDown={(e) => start(e, selected, (to) => {
                const ground = groundOf(selected, scene);
                return scaleFigure(selected, selected.size * Math.max(0.05, (ground - to[1]) / (ground - box.y)), scene);
              })} />
          </g>
        ) : null}
      </svg>
    </DirectionRegion>
  );
});
