// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import * as React from 'react';
import Moveable, { type OnDrag, type OnResize } from 'react-moveable';

import type { CropRect } from '@web/lib/crop-math';
import { checkerboardStyle } from '@web/spaces/canvas/_shared/checkerboard';
import { OUTSIDE_DIM, handleScale } from '@web/spaces/canvas/crop/crop-geometry';
import { TOOL_LAYER_CLASS, stopNodeClick } from '@web/spaces/canvas/mini-tool/tool-layer-input';
import '@web/spaces/canvas/selection/selection-frame.css';

/** Where a point or a box sits, in the picture's layout pixels. */
export interface BoxPoint { x: number; y: number }

/** How the outside of a selection is treated: crop dims it, erase tints the inside, expand lays a checkerboard. */
export type SelectionOutside = 'dim' | 'tint' | 'checker';

export interface SelectionFrameProps {
  /** Prefixes the test ids: `-layer`, `-frame`, `-rect`, `-dim`, `-tint`, `-checker`. */
  testIdPrefix: string;
  /** Where the picture sits in the layer, in layout pixels. */
  at: BoxPoint;
  /** The picture's layout size. */
  box: { width: number; height: number };
  /** The selection in the picture's layout pixels, null when there is none. */
  rect: CropRect | null;
  /** The locked width-to-height ratio, null while it is free. */
  ratio: number | null;
  /** The canvas zoom, which keeps the handles and lines one screen size. */
  zoom: number;
  outside: SelectionOutside;
  /** The tint's colour: the selected status, or success once the selection is tracked. */
  tone: 'selected' | 'success';
  /** Whether a press on the bare picture draws a new selection. */
  drawable: boolean;
  /** Maps a pointer's client position to the picture's layout pixels. */
  toBoxPoint: (clientX: number, clientY: number) => BoxPoint;
  /** Shows a gesture's value while it runs, and the stored value again when one is cancelled. */
  onPreview: (rect: CropRect | null) => void;
  /** Takes a finished gesture or key once; null clears the selection. */
  onCommit: (rect: CropRect | null) => void;
  /** Changes when the selection is written elsewhere (a count, or a key of the revision it edits); a change ends a running gesture without committing it. */
  writtenElsewhere: number | string;
  /** Takes no gesture and no key while set. */
  disabled?: boolean;
  /** A press on the bare picture where nothing is drawn, such as erase's point mode adding a point. */
  onBarePress?: (point: BoxPoint, event: React.PointerEvent) => void;
}

/** The eight handles, corners and edge midpoints. */
const DIRECTIONS = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'];
/** A key step as a share of the picture: 0.5%, or 2% with Shift (design §5.1, the erase steps). */
const STEP = 0.005;
const BIG_STEP = 0.02;

/**
 * Clamps a number into a range.
 * @param value - The number.
 * @param min - The least.
 * @param max - The most.
 * @returns The clamped number.
 * @throws {never} Never.
 */
function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/**
 * The selection moved or resized from the keyboard (design §5.1): arrows move the whole box, Cmd or Ctrl with an arrow
 * resizes it from its right or bottom edge, a locked ratio holds, and the box stays inside the picture.
 * @param rect - The selection.
 * @param key - The arrow pressed.
 * @param resize - Whether Cmd or Ctrl was held.
 * @param big - Whether Shift was held.
 * @param box - The picture's size.
 * @param box.width - Its width.
 * @param box.height - Its height.
 * @param ratio - The locked ratio, or null.
 * @returns The new selection.
 * @throws {never} Never.
 */
export function nudgeSelection(rect: CropRect, key: string, resize: boolean, big: boolean, box: { width: number; height: number }, ratio: number | null): CropRect {
  const step = big ? BIG_STEP : STEP;
  const dx = (key === 'ArrowRight' ? 1 : key === 'ArrowLeft' ? -1 : 0) * step * box.width;
  const dy = (key === 'ArrowDown' ? 1 : key === 'ArrowUp' ? -1 : 0) * step * box.height;
  if (!resize) {
    return { ...rect, x: clamp(rect.x + dx, 0, box.width - rect.width), y: clamp(rect.y + dy, 0, box.height - rect.height) };
  }
  const maxWidth = box.width - rect.x;
  const maxHeight = box.height - rect.y;
  if (ratio === null) {
    return { ...rect, width: clamp(rect.width + dx, step * box.width, maxWidth), height: clamp(rect.height + dy, step * box.height, maxHeight) };
  }
  // The arrow's axis leads and the other follows the ratio; the pair stops where either side meets the picture.
  const wanted = dx !== 0 ? rect.width + dx : (rect.height + dy) * ratio;
  const width = clamp(wanted, step * box.width, Math.min(maxWidth, maxHeight * ratio));
  return { ...rect, width, height: width / ratio };
}

/**
 * The one area selection of every tool that frames part of a picture (inner#2263 design §5.1, §5.4.1, §6.1): react-moveable
 * moves and resizes it with eight handles, a press on the bare picture draws a new one, a gesture shows its value through
 * `onPreview` and commits once on release, Escape cancels a gesture and every other key is ignored while one runs; outside
 * a gesture Delete clears it, arrows move it and Cmd or Ctrl with an arrow resizes it.
 * @param props - The picture, the selection and its callbacks.
 * @returns The selection layer.
 * @throws {never} Never.
 */
export function SelectionFrame(props: SelectionFrameProps): React.JSX.Element {
  const { testIdPrefix: prefix, at, box, ratio, zoom, toBoxPoint, onPreview, onCommit } = props;
  const [live, setLive] = React.useState<CropRect | null>(null);
  const rect = live ?? props.rect;
  const [proxy, setProxy] = React.useState<HTMLDivElement | null>(null);
  const frame = React.useRef<HTMLDivElement>(null);
  const moveable = React.useRef<Moveable>(null);
  // The running gesture: the stored selection at its press and its value now; cancelled stops it committing.
  const gesture = React.useRef<{ before: CropRect | null; last: CropRect | null; cancelled: boolean } | null>(null);
  const callbacks = React.useRef({ onPreview, onCommit });
  callbacks.current = { onPreview, onCommit };
  const scale = handleScale(zoom);

  /**
   * Starts a gesture from the stored selection.
   * @throws {never} Never.
   */
  const begin = React.useCallback((): void => {
    gesture.current = { before: props.rect, last: null, cancelled: false };
  }, [props.rect]);
  /**
   * Shows a gesture's value.
   * @param next - The selection now.
   * @throws {never} Never.
   */
  const show = React.useCallback((next: CropRect): void => {
    const held = gesture.current;
    if (held === null || held.cancelled) return;
    held.last = next;
    setLive(next);
    callbacks.current.onPreview(next);
  }, []);
  /**
   * Ends a gesture, committing its value unless it was cancelled or never moved.
   * @throws {never} Never.
   */
  const finish = React.useCallback((): void => {
    const held = gesture.current;
    gesture.current = null;
    setLive(null);
    if (held !== null && !held.cancelled && held.last !== null) callbacks.current.onCommit(held.last);
  }, []);
  /**
   * Stops a gesture without committing it; Escape shows again the selection it started from, while a write made elsewhere
   * already holds the selection to show.
   * @param restore - Whether to preview the selection from the press.
   * @throws {never} Never.
   */
  const cancel = React.useCallback((restore: boolean): void => {
    const held = gesture.current;
    if (held === null) return;
    held.cancelled = true;
    moveable.current?.stopDrag();
    setLive(null);
    if (restore) callbacks.current.onPreview(held.before);
  }, []);

  // While a gesture runs only Escape counts, and it cancels; no other key reaches the canvas or the frame.
  React.useEffect(() => {
    /**
     * Swallows keys during a gesture.
     * @param event - The key.
     * @throws {never} Never.
     */
    const onKey = (event: KeyboardEvent): void => {
      const held = gesture.current;
      if (held === null || held.cancelled) return;
      event.stopPropagation();
      event.preventDefault();
      if (event.key === 'Escape') cancel(true);
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [cancel]);

  // A write made elsewhere ends a running gesture; the selection it wrote shows.
  const written = React.useRef(props.writtenElsewhere);
  React.useEffect(() => {
    if (written.current === props.writtenElsewhere) return;
    written.current = props.writtenElsewhere;
    cancel(false);
  }, [props.writtenElsewhere, cancel]);

  // A layer unmounted mid-gesture (the node scrolled out and was culled) counts as a release.
  React.useEffect(() => () => {
    const held = gesture.current;
    if (held !== null && !held.cancelled && held.last !== null) callbacks.current.onCommit(held.last);
  }, []);

  // Drawing a new selection on the bare picture.
  const draw = React.useRef<{ pointerId: number; from: BoxPoint } | null>(null);
  /**
   * The point under a pointer, inside the picture.
   * @param event - The pointer.
   * @returns The point.
   * @throws {never} Never.
   */
  const pointAt = (event: React.PointerEvent): BoxPoint => {
    const point = toBoxPoint(event.clientX, event.clientY);
    return { x: clamp(point.x, 0, box.width), y: clamp(point.y, 0, box.height) };
  };
  /**
   * The box from the press to the pointer, holding a locked ratio.
   * @param from - The press.
   * @param to - The pointer.
   * @returns The box.
   * @throws {never} Never.
   */
  const spanned = (from: BoxPoint, to: BoxPoint): CropRect => {
    let width = Math.abs(to.x - from.x);
    let height = Math.abs(to.y - from.y);
    if (ratio !== null) {
      const room = { width: to.x >= from.x ? box.width - from.x : from.x, height: to.y >= from.y ? box.height - from.y : from.y };
      width = Math.min(Math.max(width, height * ratio), room.width, room.height * ratio);
      height = width / ratio;
    }
    return { x: to.x >= from.x ? from.x : from.x - width, y: to.y >= from.y ? from.y : from.y - height, width, height };
  };
  /**
   * Starts drawing a new selection from a press on the bare picture.
   * @param event - The press.
   * @throws {never} Never.
   */
  const onLayerDown = (event: React.PointerEvent<HTMLDivElement>): void => {
    if (props.disabled === true || event.button !== 0 || event.target !== event.currentTarget) return;
    event.stopPropagation();
    frame.current?.focus({ preventScroll: true });
    if (!props.drawable) {
      props.onBarePress?.(pointAt(event), event);
      return;
    }
    event.currentTarget.setPointerCapture?.(event.pointerId);
    draw.current = { pointerId: event.pointerId, from: pointAt(event) };
    begin();
  };
  /**
   * Shows the selection being drawn.
   * @param event - The pointer.
   * @throws {never} Never.
   */
  const onLayerMove = (event: React.PointerEvent<HTMLDivElement>): void => {
    const held = draw.current;
    if (held === null || held.pointerId !== event.pointerId) return;
    show(spanned(held.from, pointAt(event)));
  };
  /**
   * Commits the drawn selection.
   * @param event - The release.
   * @throws {never} Never.
   */
  const onLayerUp = (event: React.PointerEvent<HTMLDivElement>): void => {
    const held = draw.current;
    if (held === null || held.pointerId !== event.pointerId) return;
    draw.current = null;
    // A press that spanned no area draws nothing.
    const running = gesture.current;
    if (running?.last && (running.last.width <= 0 || running.last.height <= 0)) running.last = null;
    finish();
  };

  /**
   * Delete clears the selection, arrows move it, Cmd or Ctrl with an arrow resizes it; a running gesture takes no key.
   * @param event - The key.
   * @throws {never} Never.
   */
  const onFrameKey = (event: React.KeyboardEvent<HTMLDivElement>): void => {
    if (props.disabled === true || gesture.current !== null || props.rect === null) return;
    const clear = event.key === 'Delete' || event.key === 'Backspace';
    if (!clear && !event.key.startsWith('Arrow')) return;
    // Handled here, so the canvas does not also delete or move the node.
    event.preventDefault();
    event.stopPropagation();
    onCommit(clear ? null : nudgeSelection(props.rect, event.key, event.metaKey || event.ctrlKey, event.shiftKey, box, ratio));
  };

  const place = { left: at.x, top: at.y, width: box.width, height: box.height };
  const tint = props.tone === 'success' ? 'bg-status-success/10' : 'bg-status-selected/10';
  return (
    <div
      data-testid={`${prefix}-layer`}
      role='presentation'
      className={`${TOOL_LAYER_CLASS} pointer-events-auto absolute touch-none ${props.disabled !== true && (props.drawable || props.onBarePress !== undefined) ? 'cursor-crosshair' : ''}`}
      style={place}
      onClick={stopNodeClick}
      onPointerDown={onLayerDown}
      onPointerMove={onLayerMove}
      onPointerUp={onLayerUp}
      onPointerCancel={onLayerUp}
    >
      {props.outside === 'dim' && rect !== null ? (
        <div className='pointer-events-none absolute inset-0 overflow-hidden'>
          <div data-testid={`${prefix}-dim`} className='absolute' style={{ left: rect.x, top: rect.y, width: rect.width, height: rect.height, boxShadow: `0 0 0 100000px ${OUTSIDE_DIM}` }} />
        </div>
      ) : null}
      {props.outside === 'checker' && rect !== null ? (
        <div data-testid={`${prefix}-checker`} className='pointer-events-none absolute' style={{ left: rect.x, top: rect.y, width: rect.width, height: rect.height, ...checkerboardStyle(scale, { x: -rect.x, y: -rect.y }) }} />
      ) : null}
      {/* eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions, jsx-a11y/no-noninteractive-tabindex -- The selection group owns the keyboard commands of its geometry (design §5.1); Moveable's handles take no focus. */}
      <div ref={frame} data-testid={`${prefix}-frame`} role='group' tabIndex={props.disabled === true ? undefined : 0} className='absolute inset-0 outline-none' style={{ pointerEvents: 'none' }} onKeyDown={onFrameKey}>
        {rect === null ? null : (
          <div
            ref={setProxy}
            data-testid={`${prefix}-rect`}
            className={'pointer-events-auto absolute cursor-move border-solid border-background outline outline-foreground'}
            style={{ left: rect.x, top: rect.y, width: rect.width, height: rect.height, borderWidth: scale, outlineWidth: scale }}
            onPointerDown={() => frame.current?.focus({ preventScroll: true })}
          >
            {props.outside === 'tint' ? <div data-testid={`${prefix}-tint`} className={`absolute inset-0 ${tint}`} /> : null}
          </div>
        )}
      </div>
      {proxy !== null && rect !== null && props.disabled !== true ? (
        <Moveable
          ref={moveable}
          target={proxy}
          className={`selection-frame ${ratio === null ? 'selection-frame-free' : 'selection-frame-locked'}`}
          origin={false}
          zoom={scale}
          draggable
          resizable
          keepRatio={ratio !== null}
          renderDirections={DIRECTIONS}
          snappable
          bounds={{ left: 0, top: 0, right: box.width, bottom: box.height }}
          onDragStart={begin}
          onDrag={(event: OnDrag) => show({ x: event.left, y: event.top, width: rect.width, height: rect.height })}
          onDragEnd={finish}
          onResizeStart={begin}
          onResize={(event: OnResize) => show({ x: event.drag.left, y: event.drag.top, width: event.width, height: event.height })}
          onResizeEnd={finish}
        />
      ) : null}
    </div>
  );
}
