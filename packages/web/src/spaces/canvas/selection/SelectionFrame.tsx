// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import * as React from 'react';
import Moveable, { type OnDrag, type OnDragStart, type OnResize, type OnResizeStart } from 'react-moveable';

import { captureResize, drawRect, moveRect, resizeFromCapture, type CapturedResize, type CropHandle, type CropRect } from '@web/lib/crop-math';
import { checkerboardStyle } from '@web/spaces/canvas/_shared/checkerboard';
import { OUTSIDE_DIM, handleScale } from '@web/spaces/canvas/crop/crop-geometry';
import { TOOL_LAYER_CLASS, stopNodeClick } from '@web/spaces/canvas/mini-tool/tool-layer-input';
import '@web/spaces/canvas/selection/selection-frame.css';

/** Where a point or a box sits, in the picture's layout pixels. */
export interface BoxPoint { x: number; y: number }

/**
 * How the outside of a selection is treated: crop dims it, erase tints the inside, the image expand lays a checkerboard in
 * the frame; `none` leaves it to the caller (the video expand's checkered bands around its live video).
 */
export type SelectionOutside = 'dim' | 'tint' | 'checker' | 'none';

/** Starts a move of the content inside the frame from a press on it (the image expand's source copy, a live video's bands). */
export type StartContentMove = (event: React.PointerEvent) => void;

export interface SelectionFrameProps {
  /** Prefixes the test ids: `-layer`, `-frame`, `-rect`, `-dim`, `-tint`, `-checker`. */
  testIdPrefix: string;
  /** Where the picture sits in the layer, in layout pixels. */
  at: BoxPoint;
  /** The picture's layout size; a selection stays inside it unless the caller resizes it with `resizeTo`. */
  box: { width: number; height: number };
  /** The selection in the picture's layout pixels, null when there is none. */
  rect: CropRect | null;
  /** The locked width-to-height ratio, null while it is free. */
  ratio: number | null;
  /** The canvas zoom, which keeps the handles and lines one screen size. */
  zoom: number;
  outside: SelectionOutside;
  /** The line's and tint's colour: the selected status, or success once the selection is tracked. */
  tone: 'selected' | 'success';
  /** Whether a press on the bare picture draws a new selection. */
  drawable: boolean;
  /** Maps a pointer's client position to the picture's layout pixels, the canvas's pan and zoom taken out at the time of asking. */
  toBoxPoint: (clientX: number, clientY: number) => BoxPoint;
  /** Shows a gesture's value while it runs, and the stored value again when Escape cancels one (unless `onCancel` restores it). */
  onPreview: (rect: CropRect | null) => void;
  /** Takes a finished gesture or key once; null clears the selection. */
  onCommit: (rect: CropRect | null) => void;
  /** Changes when the selection is written elsewhere (a count, or a key of the revision it edits); a change ends a running gesture without committing it. */
  writtenElsewhere: number | string;
  /** Takes no gesture and no key while set; a gesture running when it is set is cancelled. */
  disabled?: boolean;
  /** A press on the bare picture where nothing is drawn, such as erase's point mode adding a point. */
  onBarePress?: (point: BoxPoint, event: React.PointerEvent) => void;
  /**
   * Resizes from a handle pulled to the pointer, for a caller with rules of its own (expand wraps its source and keeps the
   * model's long side); the picture-bound crop rules otherwise. The keyboard pulls the right or bottom edge the same way.
   */
  resizeTo?: (start: CropRect, handle: CropHandle, pointer: BoxPoint) => CropRect;
  /** The least size a key resize stops at, such as crop's usable size; a handle released below it is the caller's to judge. */
  minSize?: { width: number; height: number };
  /**
   * Moves the content instead of the frame: the frame body takes no drag; a drag started with `startMove` reports its
   * distance from the press while it runs and once more, done, on release, and an arrow reports its step, done.
   */
  onMoveBy?: (dx: number, dy: number, done: boolean) => void;
  /** Lifts the frame's line and handles, over a live video's node. */
  zIndex?: number;
  /** Drawn inside the frame, over its outside treatment: the image expand's source copy. */
  children?: (startMove: StartContentMove) => React.ReactNode;
  /** Drawn in the layer under the frame: a live video's bands around its source. */
  behind?: (startMove: StartContentMove) => React.ReactNode;
  /** Lets presses inside a frame that does not move pass through to what is under it (a live video and its controls). */
  passThrough?: boolean;
  /**
   * Told when a gesture ends without committing: `restore` is true for Escape, leaving the window, a cancelled pointer or
   * being disabled, which put the selection back, and false for a write made elsewhere, which already holds the selection
   * to show. Without it, a restore previews the selection from the press.
   */
  onCancel?: (restore: boolean) => void;
  /** A right-click on the frame or a handle. */
  onContextMenu?: (event: React.MouseEvent) => void;
}

/** The eight handles, corners and edge midpoints. */
const DIRECTIONS = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'];
/** A handle's name by its direction across and down, as Moveable reports it. */
const HANDLE_OF: Record<string, CropHandle> = { '-1,-1': 'nw', '0,-1': 'n', '1,-1': 'ne', '1,0': 'e', '1,1': 'se', '0,1': 's', '-1,1': 'sw', '-1,0': 'w' };
/** A key step as a share of the picture: 0.5%, or 2% with Shift (design §5.1, the erase steps). */
const STEP = 0.005;
const BIG_STEP = 0.02;

/** A gesture as it starts: what it does, the stored selection at its press and what it needs to follow the pointer. */
type GestureStart =
  | { kind: 'draw' | 'move'; before: CropRect | null; from: BoxPoint; last: CropRect | null }
  | { kind: 'resize'; before: CropRect | null; last: CropRect | null; handle: CropHandle; capture: CapturedResize | null }
  | { kind: 'content'; before: CropRect | null; moved: { dx: number; dy: number } | null };
/** A running gesture, with the window listeners that end it. */
type Gesture = GestureStart & { ends: AbortController };

/**
 * How far an arrow moves, in the picture's pixels: 0.5% of its side, or 2% with Shift.
 * @param key - The arrow pressed.
 * @param big - Whether Shift was held.
 * @param box - The picture's size.
 * @param box.width - Its width.
 * @param box.height - Its height.
 * @returns The step across and down.
 * @throws {never} Never.
 */
function keyStep(key: string, big: boolean, box: { width: number; height: number }): { dx: number; dy: number } {
  const step = big ? BIG_STEP : STEP;
  return {
    dx: (key === 'ArrowRight' ? 1 : key === 'ArrowLeft' ? -1 : 0) * step * box.width,
    dy: (key === 'ArrowDown' ? 1 : key === 'ArrowUp' ? -1 : 0) * step * box.height,
  };
}

/**
 * The one area selection of every tool that frames part of a picture (inner#2263 design §5.1, §5.4.1, §6.1). react-moveable
 * draws its eight handles and says which one is pressed; every gesture's geometry is read from the pointer, mapped into the
 * picture at each move, so a pan or zoom mid-gesture keeps the grabbed point under the pointer. A press on the bare picture
 * draws a new selection, a gesture shows its value through `onPreview` and commits once on release, and Escape, leaving the
 * window, a write made elsewhere or being disabled cancels it; while one runs no key reaches the canvas. Outside a gesture
 * Delete clears it, arrows move it and Cmd or Ctrl with an arrow pulls its right or bottom edge.
 * @param props - The picture, the selection and its callbacks.
 * @returns The selection layer.
 * @throws {never} Never.
 */
export function SelectionFrame(props: SelectionFrameProps): React.JSX.Element {
  const { testIdPrefix: prefix, at, box, ratio, zoom, onCommit } = props;
  const [live, setLive] = React.useState<CropRect | null>(null);
  const rect = live ?? props.rect;
  const [proxy, setProxy] = React.useState<HTMLDivElement | null>(null);
  const frame = React.useRef<HTMLDivElement>(null);
  const moveable = React.useRef<Moveable>(null);
  const gesture = React.useRef<Gesture | null>(null);
  const latest = React.useRef(props);
  latest.current = props;
  const scale = handleScale(zoom);

  /**
   * The pointer in the picture's pixels, read through the caller's mapping now.
   * @param event - Anything carrying a client point.
   * @param event.clientX - Its x.
   * @param event.clientY - Its y.
   * @returns The point.
   * @throws {never} Never.
   */
  const pointOf = React.useCallback((event: { clientX: number; clientY: number }): BoxPoint => latest.current.toBoxPoint(event.clientX, event.clientY), []);
  /**
   * Shows a gesture's value.
   * @param next - The selection now.
   * @throws {never} Never.
   */
  const show = React.useCallback((next: CropRect): void => {
    const held = gesture.current;
    if (held === null || held.kind === 'content') return;
    held.last = next;
    setLive(next);
    latest.current.onPreview(next);
  }, []);
  /**
   * Ends a gesture, committing its value when it spans an area; a content move reports its last distance, done.
   * @throws {never} Never.
   */
  const finish = React.useCallback((): void => {
    const held = gesture.current;
    gesture.current = null;
    setLive(null);
    if (held === null) return;
    held.ends.abort();
    if (held.kind === 'content') {
      if (held.moved !== null) latest.current.onMoveBy?.(held.moved.dx, held.moved.dy, true);
      return;
    }
    if (held.last !== null && held.last.width > 0 && held.last.height > 0) latest.current.onCommit(held.last);
  }, []);
  /**
   * Ends a gesture without committing it; Escape shows again the selection it began from, while a write made elsewhere
   * already holds the selection to show.
   * @param restore - Whether to preview the selection from the press.
   * @throws {never} Never.
   */
  const cancel = React.useCallback((restore: boolean): void => {
    const held = gesture.current;
    if (held === null) return;
    gesture.current = null;
    held.ends.abort();
    moveable.current?.stopDrag();
    setLive(null);
    const { onCancel, onPreview } = latest.current;
    if (onCancel !== undefined) onCancel(restore);
    else if (restore) onPreview(held.before);
  }, []);
  /**
   * Starts a gesture from the stored selection and takes the keyboard. The gesture ends on the window: its pointer's
   * release commits it and a cancelled pointer cancels it, whatever Moveable reports (Gesto stops without an end event
   * on a second button, gesto 1.19.4 `onDragStart`).
   * @param next - What the gesture is.
   * @param pointerId - The pressing pointer, or null for any (Moveable's gestures, which it reads from mouse events).
   * @returns The signal the gesture's other window listeners are dropped with.
   * @throws {never} Never.
   */
  const begin = React.useCallback((next: GestureStart, pointerId: number | null): AbortSignal => {
    const ends = new AbortController();
    gesture.current = { ...next, ends };
    frame.current?.focus({ preventScroll: true });
    /**
     * Whether an event is the gesture's own pointer.
     * @param event - The pointer event.
     * @returns Whether it is.
     * @throws {never} Never.
     */
    const own = (event: PointerEvent): boolean => pointerId === null || event.pointerId === pointerId;
    window.addEventListener('pointerup', (event) => { if (own(event)) finish(); }, { signal: ends.signal });
    window.addEventListener('pointercancel', (event) => { if (own(event)) cancel(true); }, { signal: ends.signal });
    return ends.signal;
  }, [cancel, finish]);

  // Moveable measures its target only when told: the selection moved by a gesture, the panel, a key or another user.
  React.useLayoutEffect(() => { moveable.current?.updateRect(); }, [rect?.x, rect?.y, rect?.width, rect?.height]);

  // While a gesture runs only Escape counts, and it cancels, as leaving the window does; no other key reaches the canvas.
  React.useEffect(() => {
    /**
     * Swallows keys during a gesture.
     * @param event - The key.
     * @throws {never} Never.
     */
    const onKey = (event: KeyboardEvent): void => {
      if (gesture.current === null) return;
      event.stopPropagation();
      event.preventDefault();
      if (event.key === 'Escape') cancel(true);
    };
    /**
     * Cancels a gesture when the document loses focus, as Escape does.
     * @throws {never} Never.
     */
    const onBlur = (): void => { cancel(true); };
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('blur', onBlur);
    };
  }, [cancel]);

  // A write made elsewhere ends a running gesture; the selection it wrote shows.
  const written = React.useRef(props.writtenElsewhere);
  React.useEffect(() => {
    if (written.current === props.writtenElsewhere) return;
    written.current = props.writtenElsewhere;
    cancel(false);
  }, [props.writtenElsewhere, cancel]);

  // A frame that stops taking edits mid-gesture (offline, locked, read-only) puts the selection back; Moveable unmounts
  // with it and sends no end of its own.
  React.useEffect(() => {
    if (props.disabled === true) cancel(true);
  }, [props.disabled, cancel]);

  // A layer unmounted mid-gesture (the node scrolled out and was culled) counts as a release.
  React.useEffect(() => () => { finish(); }, [finish]);

  /**
   * Starts a move of the content from a press on it; the move follows the pointer on the window until release.
   * @param event - The press.
   * @throws {never} Never.
   */
  const startMove = React.useCallback((event: React.PointerEvent): void => {
    if (latest.current.disabled === true || event.button !== 0 || gesture.current !== null || latest.current.onMoveBy === undefined) return;
    event.stopPropagation();
    event.currentTarget.setPointerCapture?.(event.pointerId);
    const from = pointOf(event);
    const { pointerId } = event;
    const signal = begin({ kind: 'content', before: latest.current.rect, moved: null }, pointerId);
    window.addEventListener('pointermove', (move) => {
      const held = gesture.current;
      if (held?.kind !== 'content' || move.pointerId !== pointerId) return;
      const at = pointOf(move);
      held.moved = { dx: at.x - from.x, dy: at.y - from.y };
      latest.current.onMoveBy?.(held.moved.dx, held.moved.dy, false);
    }, { signal });
  }, [begin, pointOf]);

  /**
   * The point under a pointer, inside the picture.
   * @param event - The pointer.
   * @returns The point.
   * @throws {never} Never.
   */
  const insideAt = (event: React.PointerEvent): BoxPoint => {
    const point = pointOf(event);
    return { x: Math.min(box.width, Math.max(0, point.x)), y: Math.min(box.height, Math.max(0, point.y)) };
  };
  /**
   * Starts drawing a new selection from a press on the bare picture.
   * @param event - The press.
   * @throws {never} Never.
   */
  const onLayerDown = (event: React.PointerEvent<HTMLDivElement>): void => {
    if (props.disabled === true || event.button !== 0 || event.target !== event.currentTarget || gesture.current !== null) return;
    event.stopPropagation();
    frame.current?.focus({ preventScroll: true });
    if (!props.drawable) {
      props.onBarePress?.(insideAt(event), event);
      return;
    }
    event.currentTarget.setPointerCapture?.(event.pointerId);
    begin({ kind: 'draw', before: props.rect, from: insideAt(event), last: null }, event.pointerId);
  };
  /**
   * Shows the selection being drawn.
   * @param event - The pointer.
   * @throws {never} Never.
   */
  const onLayerMove = (event: React.PointerEvent<HTMLDivElement>): void => {
    const held = gesture.current;
    if (held?.kind !== 'draw') return;
    show(drawRect(held.from, pointOf(event), box, ratio));
  };
  /**
   * A handle pulled to a point, by the caller's rules or the picture-bound crop rules.
   * @param start - The selection at the press.
   * @param handle - The handle.
   * @param pointer - Where it is pulled to.
   * @param capture - The crop rules' geometry frozen at the press, when it was taken.
   * @returns The selection.
   * @throws {never} Never.
   */
  const pulled = (start: CropRect, handle: CropHandle, pointer: BoxPoint, capture: CapturedResize | null): CropRect =>
    props.resizeTo !== undefined ? props.resizeTo(start, handle, pointer) : resizeFromCapture(capture ?? captureResize(start, handle), pointer, box, ratio);

  /**
   * Delete clears the selection, arrows move it, Cmd or Ctrl with an arrow pulls its right or bottom edge; a running
   * gesture takes no key.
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
    if (clear) { onCommit(null); return; }
    const { dx, dy } = keyStep(event.key, event.shiftKey, box);
    const current = props.rect;
    if (!(event.metaKey || event.ctrlKey)) {
      if (props.onMoveBy !== undefined) props.onMoveBy(dx, dy, true);
      else onCommit(moveRect(current, dx, dy, box));
      return;
    }
    // The edge stops before it would reach or cross the opposite one.
    if (current.width + dx <= 0 || current.height + dy <= 0) return;
    const handle: CropHandle = dx !== 0 ? 'e' : 's';
    const next = pulled(current, handle, { x: current.x + current.width + dx, y: current.y + current.height + dy }, null);
    // A key stops at the least size; a handle released there is the caller's to judge.
    if (props.minSize !== undefined && (next.width < props.minSize.width || next.height < props.minSize.height)) return;
    onCommit(next);
  };

  const place = { left: at.x, top: at.y, width: box.width, height: box.height };
  const pressable = props.drawable || props.onBarePress !== undefined;
  const movable = props.onMoveBy === undefined;
  const success = props.tone === 'success';
  return (
    <div
      data-testid={`${prefix}-layer`}
      role='presentation'
      // Only a picture that takes presses holds the pointer; an expand frame's live video stays usable under it.
      className={`${TOOL_LAYER_CLASS} ${pressable ? 'pointer-events-auto' : 'pointer-events-none'} absolute touch-none ${pressable && props.disabled !== true ? 'cursor-crosshair' : ''}`}
      style={place}
      onClick={stopNodeClick}
      // On the layer, so a right-click on the frame or on one of Moveable's handles inside it reaches it.
      onContextMenu={props.onContextMenu}
      onPointerDown={onLayerDown}
      onPointerMove={onLayerMove}
    >
      {props.outside === 'dim' && rect !== null ? (
        <div className='pointer-events-none absolute inset-0 overflow-hidden'>
          <div data-testid={`${prefix}-dim`} className='absolute' style={{ left: rect.x, top: rect.y, width: rect.width, height: rect.height, boxShadow: `0 0 0 100000px ${OUTSIDE_DIM}` }} />
        </div>
      ) : null}
      {props.behind?.(startMove)}
      {/* eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions, jsx-a11y/no-noninteractive-tabindex -- The selection group owns the keyboard commands of its geometry (design §5.1); Moveable's handles take no focus. */}
      <div ref={frame} data-testid={`${prefix}-frame`} role='group' tabIndex={props.disabled === true ? undefined : 0} className='absolute inset-0 outline-none focus-visible:ring-1 focus-visible:ring-ring' style={{ pointerEvents: 'none' }} onKeyDown={onFrameKey}>
        {rect === null ? null : (
          <div
            ref={setProxy}
            data-testid={`${prefix}-rect`}
            // A tracked selection takes the success colour on its line as on its tint (design §5.1 跟踪中).
            className={`${props.passThrough === true ? 'pointer-events-none' : 'pointer-events-auto'} ${movable ? 'cursor-move' : ''} absolute border-solid border-background outline ${success ? 'outline-status-success' : 'outline-foreground'}`}
            style={{ left: rect.x, top: rect.y, width: rect.width, height: rect.height, borderWidth: scale, outlineWidth: scale, zIndex: props.zIndex }}
            onPointerDown={() => frame.current?.focus({ preventScroll: true })}
          >
            {props.outside === 'tint' ? <div data-testid={`${prefix}-tint`} className={`absolute inset-0 ${success ? 'bg-status-success/10' : 'bg-status-selected/10'}`} /> : null}
            {/* The cells are counted from the picture's corner, inside the frame's border. */}
            {props.outside === 'checker' ? <div data-testid={`${prefix}-checker`} className='pointer-events-none absolute inset-0' style={checkerboardStyle(scale, { x: -rect.x - scale, y: -rect.y - scale })} /> : null}
            {props.children?.(startMove)}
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
          draggable={movable}
          resizable
          renderDirections={DIRECTIONS}
          onDragStart={(event: OnDragStart) => {
            if (gesture.current === null) begin({ kind: 'move', before: latest.current.rect, from: pointOf(event.inputEvent as MouseEvent), last: null }, null);
          }}
          onDrag={(event: OnDrag) => {
            const held = gesture.current;
            if (held?.kind !== 'move' || held.before === null) return;
            const at = pointOf(event.inputEvent as MouseEvent);
            show(moveRect(held.before, at.x - held.from.x, at.y - held.from.y, box));
          }}
          onDragEnd={() => { if (gesture.current?.kind === 'move') finish(); }}
          onResizeStart={(event: OnResizeStart) => {
            const handle = HANDLE_OF[`${event.direction[0] ?? 0},${event.direction[1] ?? 0}`];
            const start = latest.current.rect;
            if (gesture.current !== null || handle === undefined || start === null) return;
            begin({ kind: 'resize', before: start, last: null, handle, capture: latest.current.resizeTo === undefined ? captureResize(start, handle) : null }, null);
          }}
          onResize={(event: OnResize) => {
            const held = gesture.current;
            if (held?.kind !== 'resize' || held.before === null) return;
            show(pulled(held.before, held.handle, pointOf(event.inputEvent as MouseEvent), held.capture));
          }}
          onResizeEnd={() => { if (gesture.current?.kind === 'resize') finish(); }}
        />
      ) : null}
    </div>
  );
}
