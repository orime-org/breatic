// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The one area selection every tool that frames part of a picture uses (inner#2263 design §5.1, §5.4.1, §6.1).
 *
 * The API this file pins, in `@web/spaces/canvas/selection/SelectionFrame`:
 * - `SelectionFrame` with props `{ testIdPrefix, at, box, rect, ratio, zoom, outside, tone, drawable, toBoxPoint,
 *   onPreview, onCommit, writtenElsewhere }` and the optional `disabled`, `minSize`, `resizeTo`, `onMoveBy`, `onCancel`.
 * - react-moveable draws the eight handles on a proxy (`${prefix}-rect`) and says which one is pressed; every gesture's
 *   geometry is read from the pointer through `toBoxPoint` at each move (crop-math's rules inside the picture), so a pan
 *   or zoom mid-gesture keeps the grabbed point under the pointer. The Moveable `className` says whether the ratio is free
 *   (round handles) or locked (square handles).
 * - A gesture shows its value through `onPreview` and hands it to `onCommit` once, on release. Escape, leaving the window
 *   or being disabled cancels it (Moveable `stopDrag`, which sends no end of its own, and the rect from the press
 *   previewed); a write made elsewhere ends it with nothing previewed; every other key is swallowed while one runs, and
 *   once it ends the frame takes keys again.
 * - Outside a gesture the frame (`${prefix}-frame`) takes the keyboard: Delete or Backspace commits null, arrows move the
 *   whole selection by 0.5% of the picture (2% with Shift), Cmd or Ctrl with an arrow pulls the right or bottom edge by
 *   the same rules a handle there follows, stopping at `minSize`.
 * - With `drawable`, a press on the bare picture (`${prefix}-layer`) draws a new selection, committed on release.
 */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { CropRect } from '@web/lib/crop-math';
import { handleProps, moveableMock, pointerGesture, resetMoveableMock } from '@web/spaces/timeline/__tests__/helpers/moveable-mock';
import { SelectionFrame } from '@web/spaces/canvas/selection/SelectionFrame';

vi.mock('react-moveable', async () => (await import('@web/spaces/timeline/__tests__/helpers/moveable-mock')).moveableModule);

const BOX = { width: 200, height: 100 };
const RECT: CropRect = { x: 20, y: 10, width: 80, height: 40 };

/** What a render may change. */
interface Options {
  rect?: CropRect | null;
  ratio?: number | null;
  outside?: 'dim' | 'tint' | 'checker';
  tone?: 'selected' | 'success';
  drawable?: boolean;
  writtenElsewhere?: number;
  disabled?: boolean;
  minSize?: { width: number; height: number };
}

/** How far the view has panned since the press, which `toBoxPoint` takes out of the pointer. */
const view = { panX: 0 };

/**
 * Render the frame over a 200 x 100 picture at the layer's origin, the pointer mapped one to one less the view's pan.
 * @param options - What the case sets.
 * @returns The callbacks and a rerender.
 * @throws {Error} When rendering fails.
 */
function showFrame(options: Options = {}): { onPreview: ReturnType<typeof vi.fn>; onCommit: ReturnType<typeof vi.fn>; rerender: (next: Options) => void } {
  const onPreview = vi.fn();
  const onCommit = vi.fn();
  const element = (o: Options): React.JSX.Element => (
    <SelectionFrame testIdPrefix='sel' at={{ x: 0, y: 0 }} box={BOX} rect={o.rect === undefined ? RECT : o.rect} ratio={o.ratio ?? null} zoom={1}
      outside={o.outside ?? 'dim'} tone={o.tone ?? 'selected'} drawable={o.drawable ?? true} toBoxPoint={(clientX, clientY) => ({ x: clientX - view.panX, y: clientY })}
      onPreview={onPreview} onCommit={onCommit} writtenElsewhere={o.writtenElsewhere ?? 0} disabled={o.disabled} minSize={o.minSize} />
  );
  const rendered = render(element(options));
  return { onPreview, onCommit, rerender: (next) => rendered.rerender(element({ ...options, ...next })) };
}

beforeEach(() => { resetMoveableMock(); view.panX = 0; });
afterEach(() => cleanup());

describe('SelectionFrame handles', () => {
  it('gives Moveable eight handles on the selection', () => {
    showFrame();
    const props = handleProps();
    expect(props.renderDirections).toEqual(['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w']);
    expect(props.resizable).toBe(true);
    expect(props.draggable).toBe(true);
    expect(props.target).toBe(screen.getByTestId('sel-rect'));
  });

  it('squares the handles only while a ratio is locked', () => {
    const { rerender } = showFrame();
    expect(String(handleProps().className)).toContain('selection-frame-free');
    rerender({ ratio: 2 });
    expect(String(handleProps().className)).toContain('selection-frame-locked');
  });

  it('shows a visible focus ring on the frame the keyboard reaches', () => {
    showFrame();
    expect(screen.getByTestId('sel-frame').className).toContain('focus-visible:ring-1');
  });
});

describe('SelectionFrame outside', () => {
  it('dims outside a crop selection', () => {
    showFrame({ outside: 'dim' });
    expect(screen.getByTestId('sel-dim')).toBeInTheDocument();
    expect(screen.queryByTestId('sel-tint')).toBeNull();
  });

  it('tints inside an erase selection and leaves the outside as it is', () => {
    showFrame({ outside: 'tint' });
    expect(screen.getByTestId('sel-tint')).toHaveClass('bg-status-selected/10');
    expect(screen.queryByTestId('sel-dim')).toBeNull();
  });

  it('turns the tint and the line the success colour once the selection is tracked', () => {
    showFrame({ outside: 'tint', tone: 'success' });
    expect(screen.getByTestId('sel-tint')).toHaveClass('bg-status-success/10');
    expect(screen.getByTestId('sel-rect')).toHaveClass('outline-status-success');
    expect(screen.getByTestId('sel-rect')).not.toHaveClass('outline-foreground');
  });

  it('draws a checkerboard for an expand frame', () => {
    showFrame({ outside: 'checker' });
    expect(screen.getByTestId('sel-checker')).toBeInTheDocument();
    expect(screen.queryByTestId('sel-dim')).toBeNull();
  });
});

describe('SelectionFrame gestures', () => {
  it('draws a new selection on the bare picture and commits it on release', () => {
    const { onPreview, onCommit } = showFrame({ rect: null });
    const layer = screen.getByTestId('sel-layer');
    fireEvent.pointerDown(layer, { button: 0, clientX: 10, clientY: 10, pointerId: 1 });
    fireEvent.pointerMove(layer, { clientX: 60, clientY: 50, pointerId: 1 });
    expect(onPreview).toHaveBeenLastCalledWith({ x: 10, y: 10, width: 50, height: 40 });
    expect(onCommit).not.toHaveBeenCalled();
    fireEvent.pointerUp(layer, { clientX: 60, clientY: 50, pointerId: 1 });
    expect(onCommit).toHaveBeenCalledOnce();
    expect(onCommit).toHaveBeenCalledWith({ x: 10, y: 10, width: 50, height: 40 });
  });

  it('draws nothing where the frame is not drawable', () => {
    const { onPreview, onCommit } = showFrame({ rect: null, drawable: false });
    const layer = screen.getByTestId('sel-layer');
    fireEvent.pointerDown(layer, { button: 0, clientX: 10, clientY: 10, pointerId: 1 });
    fireEvent.pointerMove(layer, { clientX: 60, clientY: 50, pointerId: 1 });
    fireEvent.pointerUp(layer, { clientX: 60, clientY: 50, pointerId: 1 });
    expect(onPreview).not.toHaveBeenCalled();
    expect(onCommit).not.toHaveBeenCalled();
  });

  it('previews a move while it runs and commits it once, on release', () => {
    const { onPreview, onCommit } = showFrame();
    pointerGesture.dragStart([30, 20]);
    pointerGesture.drag([40, 25]);
    expect(onPreview).toHaveBeenLastCalledWith({ x: 30, y: 15, width: 80, height: 40 });
    expect(onCommit).not.toHaveBeenCalled();
    pointerGesture.dragEnd();
    expect(onCommit).toHaveBeenCalledOnce();
    expect(onCommit).toHaveBeenCalledWith({ x: 30, y: 15, width: 80, height: 40 });
  });

  it('previews a resize while it runs and commits it once, on release', () => {
    const { onPreview, onCommit } = showFrame();
    pointerGesture.resizeStart([1, 1], [100, 50]);
    pointerGesture.resize([1, 1], [120, 60]);
    expect(onPreview).toHaveBeenLastCalledWith({ x: 20, y: 10, width: 100, height: 50 });
    pointerGesture.resizeEnd();
    expect(onCommit).toHaveBeenCalledOnce();
    expect(onCommit).toHaveBeenCalledWith({ x: 20, y: 10, width: 100, height: 50 });
  });

  // A wheel pans the canvas mid-gesture: the pointer is read through the mapping at each move, so the edge stays under it.
  it('keeps the pulled edge under the pointer when the view pans mid-gesture', () => {
    const { onPreview } = showFrame();
    pointerGesture.resizeStart([1, 1], [100, 50]);
    pointerGesture.resize([1, 1], [110, 50]);
    view.panX = 30;
    pointerGesture.resize([1, 1], [150, 50]);
    expect(onPreview).toHaveBeenLastCalledWith({ x: 20, y: 10, width: 100, height: 40 });
  });
});

describe('SelectionFrame keys during a gesture', () => {
  it('swallows Delete and arrows while a gesture runs', () => {
    const { onCommit } = showFrame();
    pointerGesture.dragStart([30, 20]);
    pointerGesture.drag([40, 20]);
    const reached = vi.fn();
    document.addEventListener('keydown', reached);
    fireEvent.keyDown(screen.getByTestId('sel-frame'), { key: 'Delete' });
    fireEvent.keyDown(screen.getByTestId('sel-frame'), { key: 'ArrowRight' });
    document.removeEventListener('keydown', reached);
    expect(onCommit).not.toHaveBeenCalled();
    expect(reached).not.toHaveBeenCalled();
  });

  it('cancels a gesture on Escape: the drag stops, the rect from the press shows again, nothing is committed', () => {
    const { onPreview, onCommit } = showFrame();
    pointerGesture.dragStart([30, 20]);
    pointerGesture.drag([40, 20]);
    fireEvent.keyDown(screen.getByTestId('sel-frame'), { key: 'Escape' });
    expect(moveableMock.instance?.stopDrag).toHaveBeenCalled();
    expect(onPreview).toHaveBeenLastCalledWith(RECT);
    expect(onCommit).not.toHaveBeenCalled();
  });

  // Moveable's stopDrag sends no end event: the frame must end the gesture itself, or keys stay swallowed and Delete,
  // passed on to the canvas, deletes the node.
  it('takes keys again once Escape has cancelled a gesture, and keeps Delete from the canvas', () => {
    const { onCommit } = showFrame();
    pointerGesture.dragStart([30, 20]);
    pointerGesture.drag([40, 20]);
    const frame = screen.getByTestId('sel-frame');
    fireEvent.keyDown(frame, { key: 'Escape' });
    fireEvent.keyDown(frame, { key: 'ArrowRight' });
    expect(onCommit).toHaveBeenLastCalledWith({ x: 21, y: 10, width: 80, height: 40 });
    const reached = vi.fn();
    document.addEventListener('keydown', reached);
    fireEvent.keyDown(frame, { key: 'Delete' });
    document.removeEventListener('keydown', reached);
    expect(onCommit).toHaveBeenLastCalledWith(null);
    expect(reached).not.toHaveBeenCalled();
  });

  it('ends a gesture when the selection is written elsewhere, committing nothing', () => {
    const { onCommit, rerender } = showFrame();
    pointerGesture.dragStart([30, 20]);
    pointerGesture.drag([40, 20]);
    act(() => rerender({ writtenElsewhere: 1, rect: { x: 0, y: 0, width: 50, height: 50 } }));
    expect(moveableMock.instance?.stopDrag).toHaveBeenCalled();
    pointerGesture.drag([60, 20]);
    expect(onCommit).not.toHaveBeenCalled();
  });

  // Moveable unmounts with a frame that stops taking edits and sends no end: the frame cancels the gesture itself.
  it('cancels a gesture when the frame is disabled mid-gesture and swallows no key afterwards', () => {
    const { onPreview, onCommit, rerender } = showFrame();
    pointerGesture.dragStart([30, 20]);
    pointerGesture.drag([40, 20]);
    act(() => rerender({ disabled: true }));
    expect(onPreview).toHaveBeenLastCalledWith(RECT);
    const reached = vi.fn();
    document.addEventListener('keydown', reached);
    fireEvent.keyDown(document.body, { key: 'a' });
    document.removeEventListener('keydown', reached);
    expect(reached).toHaveBeenCalled();
    expect(onCommit).not.toHaveBeenCalled();
  });
});

describe('SelectionFrame keyboard', () => {
  it('clears the selection on Delete and on Backspace', () => {
    const { onCommit } = showFrame();
    const frame = screen.getByTestId('sel-frame');
    fireEvent.keyDown(frame, { key: 'Delete' });
    fireEvent.keyDown(frame, { key: 'Backspace' });
    expect(onCommit).toHaveBeenNthCalledWith(1, null);
    expect(onCommit).toHaveBeenNthCalledWith(2, null);
  });

  it('moves the whole selection by 0.5% of the picture, 2% with Shift', () => {
    const { onCommit } = showFrame();
    const frame = screen.getByTestId('sel-frame');
    fireEvent.keyDown(frame, { key: 'ArrowRight' });
    expect(onCommit).toHaveBeenLastCalledWith({ x: 21, y: 10, width: 80, height: 40 });
    fireEvent.keyDown(frame, { key: 'ArrowDown', shiftKey: true });
    expect(onCommit).toHaveBeenLastCalledWith({ x: 20, y: 12, width: 80, height: 40 });
  });

  it('keeps a moved selection inside the picture', () => {
    const { onCommit } = showFrame({ rect: { x: 120, y: 10, width: 80, height: 40 } });
    fireEvent.keyDown(screen.getByTestId('sel-frame'), { key: 'ArrowRight' });
    expect(onCommit).toHaveBeenLastCalledWith({ x: 120, y: 10, width: 80, height: 40 });
  });

  it('pulls the right edge with Ctrl and the bottom edge with Cmd, growing and shrinking', () => {
    const { onCommit } = showFrame();
    const frame = screen.getByTestId('sel-frame');
    fireEvent.keyDown(frame, { key: 'ArrowRight', ctrlKey: true });
    expect(onCommit).toHaveBeenLastCalledWith({ x: 20, y: 10, width: 81, height: 40 });
    fireEvent.keyDown(frame, { key: 'ArrowLeft', ctrlKey: true });
    expect(onCommit).toHaveBeenLastCalledWith({ x: 20, y: 10, width: 79, height: 40 });
    fireEvent.keyDown(frame, { key: 'ArrowDown', metaKey: true });
    expect(onCommit).toHaveBeenLastCalledWith({ x: 20, y: 10, width: 80, height: 40.5 });
    fireEvent.keyDown(frame, { key: 'ArrowUp', metaKey: true });
    expect(onCommit).toHaveBeenLastCalledWith({ x: 20, y: 10, width: 80, height: 39.5 });
  });

  // The east handle's rule under a ratio: the height follows, centred on the selection's middle.
  it('holds a locked ratio when resizing from the keyboard, as the edge handle does', () => {
    const { onCommit } = showFrame({ ratio: 2 });
    fireEvent.keyDown(screen.getByTestId('sel-frame'), { key: 'ArrowRight', ctrlKey: true });
    expect(onCommit).toHaveBeenLastCalledWith({ x: 20, y: 9.75, width: 81, height: 40.5 });
  });

  it('stops a key resize at the least size', () => {
    const { onCommit } = showFrame({ minSize: { width: 80, height: 1 } });
    fireEvent.keyDown(screen.getByTestId('sel-frame'), { key: 'ArrowLeft', ctrlKey: true });
    expect(onCommit).not.toHaveBeenCalled();
  });
});

// inner#2263 implementation adversary round 2: every gesture owns its end on the window, and a selection always spans an
// area.
describe('SelectionFrame gesture ends', () => {
  it('commits no resize that ends with no width', () => {
    const { onCommit } = showFrame({ rect: { x: 0, y: 10, width: 4, height: 40 } });
    pointerGesture.resizeStart([1, 0], [4, 30]);
    pointerGesture.resize([1, 0], [-20, 30]);
    pointerGesture.resizeEnd();
    expect(onCommit).not.toHaveBeenCalled();
  });

  it('stops a key resize before the edge reaches the opposite one', () => {
    const { onCommit } = showFrame({ rect: { x: 50, y: 10, width: 1, height: 40 } });
    fireEvent.keyDown(screen.getByTestId('sel-frame'), { key: 'ArrowLeft', ctrlKey: true });
    expect(onCommit).not.toHaveBeenCalled();
  });

  it('puts the selection back when the pointer drawing one is cancelled', () => {
    const { onPreview, onCommit } = showFrame();
    const layer = screen.getByTestId('sel-layer');
    fireEvent.pointerDown(layer, { button: 0, clientX: 10, clientY: 10, pointerId: 1 });
    fireEvent.pointerMove(layer, { clientX: 60, clientY: 50, pointerId: 1 });
    act(() => { window.dispatchEvent(new PointerEvent('pointercancel', { pointerId: 1 })); });
    expect(onPreview).toHaveBeenLastCalledWith(RECT);
    fireEvent.pointerUp(layer, { clientX: 60, clientY: 50, pointerId: 1 });
    expect(onCommit).not.toHaveBeenCalled();
  });

  // Gesto stops on a second button without an end event; the release on the window still ends the gesture.
  it('ends a move on the release even when Moveable sends no end', () => {
    const { onCommit } = showFrame();
    pointerGesture.dragStart([30, 20]);
    pointerGesture.drag([40, 20]);
    act(() => { window.dispatchEvent(new PointerEvent('pointerup', { pointerId: 1 })); });
    expect(onCommit).toHaveBeenCalledExactlyOnceWith({ x: 30, y: 10, width: 80, height: 40 });
    const reached = vi.fn();
    document.addEventListener('keydown', reached);
    fireEvent.keyDown(document.body, { key: 'a' });
    document.removeEventListener('keydown', reached);
    expect(reached).toHaveBeenCalled();
    pointerGesture.dragEnd();
    expect(onCommit).toHaveBeenCalledOnce();
  });

  it('cancels a gesture when the window loses focus', () => {
    const { onPreview, onCommit } = showFrame();
    pointerGesture.resizeStart([1, 1], [100, 50]);
    pointerGesture.resize([1, 1], [120, 60]);
    act(() => { window.dispatchEvent(new Event('blur')); });
    expect(onPreview).toHaveBeenLastCalledWith(RECT);
    pointerGesture.resizeEnd();
    expect(onCommit).not.toHaveBeenCalled();
  });

  it('commits the last value when the frame unmounts mid-gesture', () => {
    const onCommit = vi.fn();
    const { unmount } = render(<SelectionFrame testIdPrefix='sel' at={{ x: 0, y: 0 }} box={BOX} rect={RECT} ratio={null} zoom={1} outside='dim' tone='selected' drawable
      toBoxPoint={(clientX, clientY) => ({ x: clientX, y: clientY })} onPreview={vi.fn()} onCommit={onCommit} writtenElsewhere={0} />);
    pointerGesture.resizeStart([1, 1], [100, 50]);
    pointerGesture.resize([1, 1], [120, 60]);
    unmount();
    expect(onCommit).toHaveBeenCalledExactlyOnceWith({ x: 20, y: 10, width: 100, height: 50 });
  });
});

describe('SelectionFrame content moves', () => {
  /**
   * Render a frame whose content moves, with a handle to press inside it.
   * @returns The callbacks.
   */
  function showMoving(): { onMoveBy: ReturnType<typeof vi.fn>; onCancel: ReturnType<typeof vi.fn> } {
    const onMoveBy = vi.fn();
    const onCancel = vi.fn();
    render(<SelectionFrame testIdPrefix='sel' at={{ x: 0, y: 0 }} box={BOX} rect={RECT} ratio={null} zoom={1} outside='checker' tone='selected' drawable={false}
      toBoxPoint={(clientX, clientY) => ({ x: clientX, y: clientY })} onPreview={vi.fn()} onCommit={vi.fn()} writtenElsewhere={0} onMoveBy={onMoveBy} onCancel={onCancel}>
      {(startMove) => <div data-testid='content' onPointerDown={startMove} />}
    </SelectionFrame>);
    return { onMoveBy, onCancel };
  }

  it('reports the distance from the press while it runs and once more, done, on release', () => {
    const { onMoveBy } = showMoving();
    fireEvent.pointerDown(screen.getByTestId('content'), { button: 0, clientX: 30, clientY: 20, pointerId: 1 });
    act(() => { window.dispatchEvent(new PointerEvent('pointermove', { clientX: 45, clientY: 25, pointerId: 1 })); });
    expect(onMoveBy).toHaveBeenLastCalledWith(15, 5, false);
    act(() => { window.dispatchEvent(new PointerEvent('pointerup', { pointerId: 1 })); });
    expect(onMoveBy).toHaveBeenLastCalledWith(15, 5, true);
  });

  it('asks the caller to put the content back on Escape and follows the pointer no more', () => {
    const { onMoveBy, onCancel } = showMoving();
    fireEvent.pointerDown(screen.getByTestId('content'), { button: 0, clientX: 30, clientY: 20, pointerId: 1 });
    act(() => { window.dispatchEvent(new PointerEvent('pointermove', { clientX: 45, clientY: 25, pointerId: 1 })); });
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onCancel).toHaveBeenCalledExactlyOnceWith(true);
    onMoveBy.mockClear();
    act(() => { window.dispatchEvent(new PointerEvent('pointermove', { clientX: 60, clientY: 25, pointerId: 1 })); });
    act(() => { window.dispatchEvent(new PointerEvent('pointerup', { pointerId: 1 })); });
    expect(onMoveBy).not.toHaveBeenCalled();
  });
});
