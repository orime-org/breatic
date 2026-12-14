// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The one area selection every tool that frames part of a picture uses (inner#2263 design §5.1, §5.4.1, §6.1).
 *
 * The API this file pins, in `@web/spaces/canvas/selection/SelectionFrame`:
 * - `SelectionFrame` with props `{ testIdPrefix, at, box, rect, ratio, zoom, outside, tone, drawable, toBoxPoint,
 *   onPreview, onCommit, writtenElsewhere }`: `box` is the picture's layout size, `at` where it sits in the layer,
 *   `rect` the selection in box pixels or null; `ratio` the locked width-to-height ratio or null; `outside` is `dim`
 *   (crop), `tint` (erase) or `checker` (expand); `tone` colours the tint (`selected`, or `success` once tracked).
 * - It hands react-moveable a proxy (`${prefix}-rect`) on the selection, eight handle directions, `keepRatio` while a
 *   ratio is locked, and the picture as `bounds`; the Moveable `className` says whether the ratio is free (round
 *   handles) or locked (square handles).
 * - A gesture shows its value through `onPreview` and hands it to `onCommit` once, on release. Escape cancels a gesture
 *   (Moveable `stopDrag`, the pre-gesture rect previewed, nothing committed); a write elsewhere ends it the same way;
 *   every other key is ignored while a gesture runs.
 * - Outside a gesture the frame (`${prefix}-frame`) takes the keyboard: Delete or Backspace commits null, arrows move the
 *   whole selection by 0.5% of the picture (2% with Shift), Cmd or Ctrl with an arrow resizes it by the same steps
 *   through the same rules (the locked ratio holds).
 * - With `drawable`, a press on the bare picture (`${prefix}-layer`) draws a new selection, committed on release.
 */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { CropRect } from '@web/lib/crop-math';
import { gesture, handleProps, moveableMock, resetMoveableMock } from '@web/spaces/timeline/__tests__/helpers/moveable-mock';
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
}

/**
 * Render the frame over a 200 x 100 picture at the layer's origin, with the pointer mapped one to one.
 * @param options - What the case sets.
 * @returns The callbacks and a rerender.
 * @throws {Error} When rendering fails.
 */
function showFrame(options: Options = {}): { onPreview: ReturnType<typeof vi.fn>; onCommit: ReturnType<typeof vi.fn>; rerender: (next: Options) => void } {
  const onPreview = vi.fn();
  const onCommit = vi.fn();
  const element = (o: Options): React.JSX.Element => (
    <SelectionFrame testIdPrefix='sel' at={{ x: 0, y: 0 }} box={BOX} rect={o.rect === undefined ? RECT : o.rect} ratio={o.ratio ?? null} zoom={1}
      outside={o.outside ?? 'dim'} tone={o.tone ?? 'selected'} drawable={o.drawable ?? true} toBoxPoint={(clientX, clientY) => ({ x: clientX, y: clientY })}
      onPreview={onPreview} onCommit={onCommit} writtenElsewhere={o.writtenElsewhere ?? 0} />
  );
  const view = render(element(options));
  return { onPreview, onCommit, rerender: (next) => view.rerender(element({ ...options, ...next })) };
}

beforeEach(() => resetMoveableMock());
afterEach(() => cleanup());

describe('SelectionFrame handles', () => {
  it('gives Moveable eight handles that resize and move inside the picture', () => {
    showFrame();
    const props = handleProps();
    expect(props.renderDirections).toEqual(['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w']);
    expect(props.resizable).toBe(true);
    expect(props.draggable).toBe(true);
    expect(props.target).toBe(screen.getByTestId('sel-rect'));
    expect(props.bounds).toMatchObject({ left: 0, top: 0, right: 200, bottom: 100 });
  });

  it('keeps the ratio and squares the handles only while a ratio is locked', () => {
    const { rerender } = showFrame();
    expect(handleProps().keepRatio).toBe(false);
    expect(String(handleProps().className)).toContain('selection-frame-free');
    rerender({ ratio: 2 });
    expect(handleProps().keepRatio).toBe(true);
    expect(String(handleProps().className)).toContain('selection-frame-locked');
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

  it('tints in the success colour once the selection is tracked', () => {
    showFrame({ outside: 'tint', tone: 'success' });
    expect(screen.getByTestId('sel-tint')).toHaveClass('bg-status-success/10');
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
    gesture.dragStart();
    const last = gesture.drag([10, 5]);
    expect(onPreview).toHaveBeenLastCalledWith({ x: 30, y: 15, width: 80, height: 40 });
    expect(onCommit).not.toHaveBeenCalled();
    gesture.dragEnd(last);
    expect(onCommit).toHaveBeenCalledOnce();
    expect(onCommit).toHaveBeenCalledWith({ x: 30, y: 15, width: 80, height: 40 });
  });

  // Moveable reports translates from the target as it stood at the press, so the target keeps that layout during a
  // gesture and moves by a transform; a target laid out anew on each move makes every later step count twice.
  it('keeps the target at its press layout during a gesture and moves it by a transform', () => {
    showFrame();
    const target = screen.getByTestId('sel-rect');
    gesture.dragStart();
    const last = gesture.drag([10, 5]);
    expect(target.style.left).toBe('20px');
    expect(target.style.transform).toBe('translate(10px, 5px)');
    gesture.dragEnd(last);
    expect(target.style.transform).toBe('');
  });

  it('previews a resize while it runs and commits it once, on release', () => {
    const { onPreview, onCommit } = showFrame();
    gesture.resizeStart([1, 1]);
    const last = gesture.resize([100, 50], [1, 1], [0, 0]);
    expect(onPreview).toHaveBeenLastCalledWith({ x: 20, y: 10, width: 100, height: 50 });
    gesture.resizeEnd(last);
    expect(onCommit).toHaveBeenCalledOnce();
    expect(onCommit).toHaveBeenCalledWith({ x: 20, y: 10, width: 100, height: 50 });
  });
});

describe('SelectionFrame keys during a gesture', () => {
  it('ignores Delete and arrows while a gesture runs', () => {
    const { onCommit } = showFrame();
    gesture.dragStart();
    gesture.drag([10, 0]);
    const frame = screen.getByTestId('sel-frame');
    fireEvent.keyDown(frame, { key: 'Delete' });
    fireEvent.keyDown(frame, { key: 'ArrowRight' });
    expect(onCommit).not.toHaveBeenCalled();
  });

  it('cancels a gesture on Escape: the drag stops, the rect from the press shows again, nothing is committed', () => {
    const { onPreview, onCommit } = showFrame();
    gesture.dragStart();
    const last = gesture.drag([10, 0]);
    fireEvent.keyDown(screen.getByTestId('sel-frame'), { key: 'Escape' });
    expect(moveableMock.instance?.stopDrag).toHaveBeenCalled();
    expect(onPreview).toHaveBeenLastCalledWith(RECT);
    gesture.dragEnd(last);
    expect(onCommit).not.toHaveBeenCalled();
  });

  it('ends a gesture when the selection is written elsewhere, committing nothing', () => {
    const { onCommit, rerender } = showFrame();
    gesture.dragStart();
    const last = gesture.drag([10, 0]);
    act(() => rerender({ writtenElsewhere: 1, rect: { x: 0, y: 0, width: 50, height: 50 } }));
    expect(moveableMock.instance?.stopDrag).toHaveBeenCalled();
    gesture.dragEnd(last);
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

  it('resizes with Ctrl and with Cmd plus an arrow', () => {
    const { onCommit } = showFrame();
    const frame = screen.getByTestId('sel-frame');
    fireEvent.keyDown(frame, { key: 'ArrowRight', ctrlKey: true });
    expect(onCommit).toHaveBeenLastCalledWith({ x: 20, y: 10, width: 81, height: 40 });
    fireEvent.keyDown(frame, { key: 'ArrowDown', metaKey: true });
    expect(onCommit).toHaveBeenLastCalledWith({ x: 20, y: 10, width: 80, height: 40.5 });
  });

  it('holds a locked ratio when resizing from the keyboard', () => {
    const { onCommit } = showFrame({ ratio: 2 });
    fireEvent.keyDown(screen.getByTestId('sel-frame'), { key: 'ArrowRight', ctrlKey: true });
    expect(onCommit).toHaveBeenLastCalledWith({ x: 20, y: 10, width: 81, height: 40.5 });
  });
});
