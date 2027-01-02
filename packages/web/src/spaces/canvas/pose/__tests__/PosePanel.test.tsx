// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/** The pose panel under its node (inner#1827 design 5.1, 5.3, 5.4): what the mouse and the keys do to the figures. */

import { ReactFlow } from '@xyflow/react';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@web/components/ui/tooltip', () => ({
  Tooltip: ({ children }: { children?: React.ReactNode }) => children,
  TooltipTrigger: ({ children }: { children?: React.ReactNode }) => children,
  TooltipContent: () => null,
}));

import { POSE_MAX_FIGURES, setLocale, t, type PoseFigure, type PoseScene } from '@breatic/shared';

import { toast } from '@web/lib/toast';
import { stubPrototype } from '@web/test-utils/stub-prototype';
import { boxOf, freshScene, groundOf, jointsOf, newFigure } from '@web/spaces/canvas/pose/pose-figure';
import { PART_COLORS } from '@web/spaces/canvas/pose/pose-shapes';
import { PosePanelContainer } from '@web/spaces/canvas/pose/PosePanelContainer';
import { canvasSessions, type CanvasSessionState } from '@web/stores/canvas-session';
import { useUIStore } from '@web/stores/ui';

const session = (): CanvasSessionState => canvasSessions.of('').getState();
const scene = (): PoseScene => session().pose!.scene;
const figure = (at = 0): PoseFigure => scene().figures[at]!;
const steps = (): number => session().pose!.steps.length;
const el = (id: string): HTMLElement => screen.getByTestId(id);
const press = (id: string): boolean => fireEvent.click(el(id));
const onCreate = vi.fn(async () => {});
const canvasKeys = vi.fn();
let restoreRect: () => void;

/** The panel open on a node, on these figures. */
function open(initial: PoseScene = freshScene()): void {
  render(
    <div data-region='space'>
      <ReactFlow nodes={[{ id: 'n1', position: { x: 0, y: 0 }, data: {} }]} edges={[]}>
        <PosePanelContainer nodes={[{ id: 'n1' }]} onCreate={onCreate} />
      </ReactFlow>
    </div>,
  );
  act(() => session().openPosePanel('n1', initial));
}

/** A person with a dog in front. */
function pair(): PoseScene {
  const base = freshScene();
  return { ...base, figures: [...base.figures, newFigure('dog', 0.22, base, base.figures)] };
}

/**
 * Drag from one place of the picture to another; the picture is drawn at one screen pixel per picture pixel.
 * @param target - What is pressed.
 * @param from - Where, in picture pixels.
 * @param to - Where it is let go.
 */
function drag(target: HTMLElement, from: readonly [number, number], to: readonly [number, number]): void {
  const at = (p: readonly [number, number]): object => ({ clientX: p[0], clientY: p[1], button: 0, pointerId: 1 });
  fireEvent.pointerDown(target, at(from));
  fireEvent.pointerMove(el('pose-stage'), at([(from[0] + to[0]) / 2, (from[1] + to[1]) / 2]));
  fireEvent.pointerMove(el('pose-stage'), at(to));
  fireEvent.pointerUp(el('pose-stage'), at(to));
}

/** Drag what is pressed away and back to the very place it was pressed. */
function awayAndBack(target: HTMLElement, from: readonly [number, number]): void {
  const at = (x: number): object => ({ clientX: x, clientY: from[1], button: 0, pointerId: 1 });
  fireEvent.pointerDown(target, at(from[0]));
  fireEvent.pointerMove(el('pose-stage'), at(from[0] + 40));
  fireEvent.pointerMove(el('pose-stage'), at(from[0]));
  fireEvent.pointerUp(el('pose-stage'), at(from[0]));
}

/** The distance between two joints, in picture pixels. */
function length(f: PoseFigure, a: string, b: string): number {
  const j = jointsOf(f, scene());
  return Math.hypot(j[a]![0] - j[b]![0], j[a]![1] - j[b]![1]);
}

beforeEach(() => {
  setLocale('en');
  useUIStore.setState({ activeRegion: 'space' });
  restoreRect = stubPrototype(SVGSVGElement.prototype, { getBoundingClientRect: () => new DOMRect(0, 0, 1024, 1024) });
  document.addEventListener('keydown', canvasKeys);
});
afterEach(() => {
  document.removeEventListener('keydown', canvasKeys);
  act(() => session().closeActivePanel());
  restoreRect();
  vi.clearAllMocks();
  vi.restoreAllMocks();
});

describe('the figures on the picture', () => {
  it('draws every figure and the handles of the chosen one, and a press on the empty picture chooses none', () => {
    open(pair());
    expect(el('pose-figure-1').querySelectorAll('path').length).toBeGreaterThan(5);
    expect(el('pose-figure-2')).toBeInTheDocument();
    expect(el('pose-handle-tail')).toBeInTheDocument();
    fireEvent.pointerDown(el('pose-figure-1'), { button: 0, pointerId: 1, clientX: 500, clientY: 500 });
    fireEvent.pointerUp(el('pose-stage'), { pointerId: 1 });
    expect(session().pose!.selectedId).toBe(1);
    expect(el('pose-handle-rHa')).toBeInTheDocument();
    expect(steps()).toBe(0);
    fireEvent.pointerDown(el('pose-stage'), { button: 0, pointerId: 1 });
    expect(session().pose!.selectedId).toBeNull();
    expect(screen.queryByTestId('pose-handle-rHa')).toBeNull();
    expect(el('pose-panel')).toHaveTextContent('Click a person or animal to adjust it');
  });

  it('drags a hand without changing how long the arm is, as one step', () => {
    open();
    const was = figure();
    const hand = jointsOf(was, scene()).rHa!;
    const to = [hand[0] - 60, hand[1] - 120] as const;
    drag(el('pose-handle-rHa'), hand, to);
    const now = jointsOf(figure(), scene()).rHa!;
    expect(now[0]).toBeCloseTo(to[0], 3);
    expect(now[1]).toBeCloseTo(to[1], 3);
    expect(length(figure(), 'rSh', 'rEl')).toBeCloseTo(length(was, 'rSh', 'rEl'), 6);
    expect(length(figure(), 'rEl', 'rHa')).toBeCloseTo(length(was, 'rEl', 'rHa'), 6);
    expect(steps()).toBe(1);
    press('pose-undo');
    expect(figure()).toEqual(was);
    press('pose-redo');
    expect(jointsOf(figure(), scene()).rHa![0]).toBeCloseTo(to[0], 3);
  });

  it('drags a body across the picture and its corner to another size on the same ground', () => {
    open();
    const was = figure();
    drag(el('pose-figure-1'), [500, 500], [602.4, 500]);
    expect(figure().x).toBeCloseTo(was.x + 0.1, 6);
    const ground = groundOf(figure(), scene());
    const box = boxOf(figure(), scene());
    drag(el('pose-handle-size'), [box.x + box.w, box.y], [box.x + box.w, (box.y + ground) / 2]);
    expect(figure().size).toBeCloseTo(was.size / 2, 6);
    expect(groundOf(figure(), scene())).toBeCloseTo(ground, 6);
    expect(steps()).toBe(2);
  });

  it('keeps the corner square under the pointer for someone cut off below', () => {
    open();
    drag(el('pose-figure-1'), [500, 500], [500, 3000]);
    const { x, y, w } = boxOf(figure(), scene());
    drag(el('pose-handle-size'), [x + w, y], [x + w, y + 200]);
    expect(boxOf(figure(), scene()).y).toBeCloseTo(y + 200, 3);
  });

  it('keeps the corner square inside the picture however large the figure, and sizes it back down', () => {
    open();
    const corner = (): [number, number] => ['x', 'y'].map((side) => Number(el('pose-handle-size').getAttribute(side)) + 5) as [number, number];
    const middle = (): [number, number] => { const at = corner(); const half = 5 * (1024 / 504) - 5; return [at[0] + half, at[1] + half]; };
    press('pose-preset-lie');
    drag(el('pose-handle-size'), middle(), [middle()[0], 0]);
    drag(el('pose-figure-1'), [500, 500], [3000, 500]);
    const large = figure().size;
    expect(large).toBeGreaterThan(2);
    for (const side of middle()) {
      expect(side).toBeGreaterThanOrEqual(0);
      expect(side).toBeLessThanOrEqual(1024);
    }
    const at = middle();
    drag(el('pose-handle-size'), at, [at[0], (at[1] + groundOf(figure(), scene())) / 2]);
    expect(figure().size).toBeCloseTo(large / 2, 6);
  });

  it('keeps a size typed just before a figure is dragged, and what a key does during the drag', async () => {
    vi.spyOn(document, 'hasFocus').mockReturnValue(true);
    open(pair());
    act(() => el('pose-width').focus());
    fireEvent.change(el('pose-width'), { target: { value: '800' } });
    const was = figure();
    await act(async () => { fireEvent.pointerDown(el('pose-figure-1'), { button: 0, pointerId: 1, clientX: 500, clientY: 500 }); });
    expect(el('pose-width')).not.toHaveFocus();
    fireEvent.pointerMove(el('pose-stage'), { pointerId: 1, clientX: 602.4, clientY: 500 });
    fireEvent.pointerUp(el('pose-stage'), { pointerId: 1 });
    expect(scene().w).toBe(800);
    expect(figure().x).toBeCloseTo(was.x + 102.4 / 800, 6);

    fireEvent.pointerDown(el('pose-figure-1'), { button: 0, pointerId: 1, clientX: 500, clientY: 500 });
    fireEvent.pointerMove(el('pose-stage'), { pointerId: 1, clientX: 480, clientY: 500 });
    fireEvent.keyDown(document.body, { key: 'd', metaKey: true });
    fireEvent.keyDown(document.body, { key: 'Delete' });
    fireEvent.pointerUp(el('pose-stage'), { pointerId: 1 });
    expect(scene().figures.map((f) => f.kind)).toEqual(['person', 'dog']);

    act(() => session().selectPoseFigure(1));
    fireEvent.pointerDown(el('pose-figure-1'), { button: 0, pointerId: 1, clientX: 500, clientY: 500 });
    fireEvent.pointerMove(el('pose-stage'), { pointerId: 1, clientX: 480, clientY: 500 });
    fireEvent.keyDown(document.body, { key: 'Delete' });
    fireEvent.pointerMove(el('pose-stage'), { pointerId: 1, clientX: 470, clientY: 500 });
    const kept = steps();
    fireEvent.pointerUp(el('pose-stage'), { pointerId: 1 });
    expect(scene().figures.map((f) => f.kind)).toEqual(['dog']);
    expect(steps()).toBe(kept);
  });

  it('draws the figures from back to front as the picture has them', () => {
    open(pair());
    const drawn = (): string[] => screen.getAllByTestId(/^pose-figure-\d+$/).map((g) => g.dataset.testid!);
    expect(drawn()).toEqual(['pose-figure-1', 'pose-figure-2']);
    press('pose-backward-2');
    expect(drawn()).toEqual(['pose-figure-2', 'pose-figure-1']);
  });

  it('forgets a drag the browser takes away', () => {
    open();
    const was = scene();
    fireEvent.pointerDown(el('pose-figure-1'), { button: 0, pointerId: 1, clientX: 500, clientY: 500 });
    fireEvent.pointerMove(el('pose-stage'), { pointerId: 1, clientX: 600, clientY: 500 });
    fireEvent.pointerCancel(el('pose-stage'), { pointerId: 1 });
    fireEvent.lostPointerCapture(el('pose-stage'), { pointerId: 1 });
    fireEvent.pointerMove(el('pose-stage'), { pointerId: 1, clientX: 700, clientY: 500 });
    expect(scene()).toEqual(was);
    expect(steps()).toBe(0);
  });

  it('forgets a drag whose release never comes, and starts none on a Control click', () => {
    open();
    const head = (): string | null => el('pose-handle-head').getAttribute('cx');
    const was = head();
    fireEvent.pointerDown(el('pose-figure-1'), { button: 0, pointerId: 1, clientX: 500, clientY: 500 });
    fireEvent.pointerMove(el('pose-stage'), { pointerId: 1, clientX: 600, clientY: 500 });
    expect(head()).not.toBe(was);
    fireEvent.lostPointerCapture(el('pose-stage'), { pointerId: 1 });
    expect(head()).toBe(was);
    fireEvent.pointerDown(el('pose-figure-1'), { button: 0, ctrlKey: true, pointerId: 1, clientX: 500, clientY: 500 });
    fireEvent.pointerMove(el('pose-stage'), { pointerId: 1, clientX: 600, clientY: 500 });
    expect(head()).toBe(was);
  });

  it('adds no step and keeps the redo when a drag ends where it began or against a limit', () => {
    open();
    press('pose-gender-male');
    press('pose-undo');
    const [x, y] = jointsOf(figure(), scene()).rHa!;
    drag(el('pose-figure-1'), [500, 500], [500, 500]);
    // Pressed a little beside the middle of the handle, as a hand does.
    drag(el('pose-handle-rHa'), [x + 3, y - 2], [x + 3, y - 2]);
    for (const [handle, joint] of [['head', 'crown'], ['neck', 'neck']] as const) {
      const [jx, jy] = jointsOf(figure(), scene())[joint]!;
      awayAndBack(el(`pose-handle-${handle}`), [jx, jy]);
      // Pulled straight up, it cannot go anywhere.
      drag(el(`pose-handle-${handle}`), [jx, jy], [jx, jy - 40]);
    }
    expect(steps()).toBe(0);
    expect(el('pose-redo')).toBeEnabled();
    drag(el('pose-figure-1'), [500, 500], [9000, 500]);
    drag(el('pose-figure-1'), [500, 500], [9000, 500]);
    expect(steps()).toBe(1);
  });

  it.each([['lie', 'rFo'], ['lie', 'lFo'], ['run', 'lFo']])('leaves someone in the pose %s when a foot, %s, is pulled away and put back', (pose, foot) => {
    open();
    press(`pose-preset-${pose}`);
    const was = figure();
    awayAndBack(el(`pose-handle-${foot}`), jointsOf(was, scene())[foot]!);
    expect(steps()).toBe(1);
    expect(figure()).toEqual(was);
    expect(el(`pose-preset-${pose}`)).toHaveAttribute('aria-pressed', 'true');
  });
});

describe('the list', () => {
  it('names each figure by its kind and number, the front one first', () => {
    open(pair());
    expect(screen.getAllByTestId(/^pose-row-\d+$/).map((row) => row.textContent)).toEqual(['Dog 1', 'Person 1']);
  });

  it('adds a person and each animal, orders, copies and deletes them', async () => {
    open();
    press('pose-add-person');
    fireEvent.keyDown(el('pose-add-animal'), { key: 'Enter' });
    fireEvent.click(await screen.findByTestId('pose-add-horse'));
    expect(scene().figures.map((f) => f.kind)).toEqual(['person', 'person', 'horse']);
    press('pose-backward-3');
    expect(scene().figures.map((f) => f.id)).toEqual([1, 3, 2]);
    press('pose-forward-1');
    expect(scene().figures.map((f) => f.id)).toEqual([3, 1, 2]);
    expect(el('pose-backward-3')).toBeDisabled();
    expect(el('pose-forward-2')).toBeDisabled();
    press('pose-duplicate-3');
    expect(scene().figures.map((f) => [f.id, f.kind])).toEqual([[3, 'horse'], [4, 'horse'], [1, 'person'], [2, 'person']]);
    press('pose-delete-4');
    expect(scene().figures.map((f) => f.id)).toEqual([3, 1, 2]);
    press('pose-row-3');
    expect(session().pose!.selectedId).toBe(3);
    press('pose-delete-2');
    expect(session().pose!.selectedId).toBe(3);
  });

  it('says how many one picture holds and adds nothing past it', () => {
    vi.spyOn(toast, 'warning');
    const base = freshScene();
    let figures = base.figures;
    while (figures.length < POSE_MAX_FIGURES) figures = [...figures, newFigure('cat', 0.5, base, figures)];
    open({ ...base, figures });
    for (const id of ['pose-add-person', 'pose-add-animal', 'pose-duplicate-1']) {
      expect(el(id)).toHaveAttribute('aria-disabled', 'true');
      if (id === 'pose-add-animal') fireEvent.keyDown(el(id), { key: 'Enter' });
      else press(id);
    }
    expect(toast.warning).toHaveBeenCalledTimes(3);
    expect(toast.warning).toHaveBeenLastCalledWith(`One picture holds at most ${POSE_MAX_FIGURES}`);
    expect(scene().figures).toHaveLength(POSE_MAX_FIGURES);
  });

  it('says there is nothing yet and creates nothing once the last one is gone', () => {
    open();
    press('pose-delete-1');
    expect(el('pose-panel')).toHaveTextContent('No people or animals yet');
    expect(el('pose-panel')).not.toHaveTextContent('Click a person or animal to adjust it');
    expect(el('pose-create')).toBeDisabled();
  });
});

describe('the chosen figure', () => {
  it('takes a pose, a facing, a mirror, a gender and an age', () => {
    open();
    press('pose-preset-sit');
    expect(figure().preset).toBe('sit');
    expect(el('pose-preset-sit')).toHaveAttribute('aria-pressed', 'true');
    press('pose-facing-left');
    expect(figure().facing).toBe('left');
    press('pose-flip');
    expect(figure().facing).toBe('right');
    press('pose-gender-male');
    press('pose-age-child');
    expect(figure()).toMatchObject({ gender: 'male', age: 'child', height: 120 });
    expect(steps()).toBe(5);
    for (const same of ['pose-preset-sit', 'pose-facing-right', 'pose-gender-male', 'pose-age-child']) press(same);
    expect(steps()).toBe(5);
  });

  it('is in no pose once a limb was dragged, and takes the pose back', () => {
    open();
    const hand = jointsOf(figure(), scene()).rHa!;
    drag(el('pose-handle-rHa'), hand, [hand[0] - 80, hand[1] - 200]);
    expect(el('pose-preset-stand')).toHaveAttribute('aria-pressed', 'false');
    press('pose-preset-stand');
    expect(el('pose-preset-stand')).toHaveAttribute('aria-pressed', 'true');
  });

  it('takes no step for a flip that draws the same, and one for a flip that does not', () => {
    open();
    press('pose-gender-male');
    press('pose-undo');
    press('pose-flip');
    expect(steps()).toBe(0);
    expect(el('pose-redo')).toBeEnabled();
    press('pose-preset-wave');
    press('pose-flip');
    expect(steps()).toBe(2);
  });

  it('keeps the corner square under the pointer for someone small lying down, pressed off its middle', () => {
    open();
    press('pose-preset-lie');
    press('pose-facing-right');
    const square = (): [number, number] => { const { x, y, w } = boxOf(figure(), scene()); return [x + w, y]; };
    drag(el('pose-handle-size'), square(), [square()[0], square()[1] + 60]);
    const [x, y] = square();
    expect(figure().size).toBeLessThan(0.5);
    drag(el('pose-handle-size'), [x, y - 8], [x, y - 48]);
    expect(square()[1]).toBeCloseTo(y - 40, 3);
  });

  it('keeps the corner square under the pointer for someone tiny lying at the bottom edge', () => {
    open();
    press('pose-preset-lie');
    press('pose-facing-right');
    const middle = jointsOf(figure(), scene()).hip!;
    drag(el('pose-figure-1'), middle, [middle[0], middle[1] + 2000]);
    const square = (): [number, number] => { const { x, y, w } = boxOf(figure(), scene()); return [x + w, y]; };
    drag(el('pose-handle-size'), square(), [square()[0], square()[1] + 2000]);
    expect(figure().size).toBe(0.15);
    const [x, y] = square();
    // Lower than the square, which stays 5 screen pixels inside the picture.
    expect(y).toBeGreaterThan(1024 - (5 * 1024) / 504);
    drag(el('pose-handle-size'), [x, y], [x, y - 100]);
    expect(square()[1]).toBeCloseTo(y - 100, 3);
  });

  it('changes height and build by their sliders and reads them out', () => {
    open();
    const slider = (id: string): HTMLElement => within(el(id)).getByRole('slider');
    fireEvent.keyDown(slider('pose-height'), { key: 'ArrowRight' });
    expect(figure()).toMatchObject({ height: 173 });
    expect(el('pose-panel')).toHaveTextContent('173 cm');
    fireEvent.keyDown(slider('pose-build'), { key: 'End' });
    expect(figure().build).toBe(1.7);
    expect(el('pose-panel')).toHaveTextContent('Heavy');
    expect(steps()).toBe(2);
  });

  it('leaves someone lying on their ground when their gender or build changes', () => {
    open();
    press('pose-preset-lie');
    const ground = groundOf(figure(), scene());
    press('pose-gender-male');
    expect(groundOf(figure(), scene())).toBeCloseTo(ground, 6);
    const slider = (id: string): HTMLElement => within(el(id)).getByRole('slider');
    fireEvent.keyDown(slider('pose-build'), { key: 'End' });
    fireEvent.keyUp(slider('pose-build'), { key: 'End' });
    expect(figure().build).toBeGreaterThan(1.5);
    expect(groundOf(figure(), scene())).toBeCloseTo(ground, 6);
  });

  it('shows what an undo brings back after a slider was moved, by a key or away and back by the mouse', () => {
    open();
    const slider = (): HTMLElement => within(el('pose-height')).getByRole('slider');
    fireEvent.keyDown(slider(), { key: 'ArrowRight' });
    fireEvent.keyUp(slider(), { key: 'ArrowRight' });
    press('pose-undo');
    expect(slider()).toHaveAttribute('aria-valuenow', '172');
    expect(el('pose-panel')).toHaveTextContent('172 cm');

    press('pose-preset-sit');
    const track = el('pose-height');
    track.getBoundingClientRect = () => new DOMRect(0, 0, 130, 10);
    track.hasPointerCapture = () => true;
    fireEvent.pointerDown(track, { button: 0, pointerId: 1, clientX: 92, clientY: 5 });
    fireEvent.pointerMove(track, { pointerId: 1, clientX: 120, clientY: 5 });
    expect(figure()).toMatchObject({ height: 172 });
    expect(slider()).toHaveAttribute('aria-valuenow', '200');
    fireEvent.pointerMove(track, { pointerId: 1, clientX: 92, clientY: 5 });
    fireEvent.pointerUp(track, { pointerId: 1, clientX: 92, clientY: 5 });
    fireEvent.lostPointerCapture(track, { pointerId: 1 });
    press('pose-undo');
    expect(el('pose-preset-stand')).toHaveAttribute('aria-pressed', 'true');
  });

  /** Hold the right arrow on the chosen person's height until it reads 190 cm; nothing is let go. */
  function holdHeight(): void {
    const slider = within(el('pose-height')).getByRole('slider');
    act(() => slider.focus());
    fireEvent.keyDown(slider, { key: 'ArrowRight' });
    for (let i = 0; i < 17; i++) fireEvent.keyDown(slider, { key: 'ArrowRight', repeat: true });
    expect(slider).toHaveAttribute('aria-valuenow', '190');
  }
  const people = (): PoseScene => {
    const base = freshScene();
    return { ...base, figures: [...base.figures, newFigure('person', 0.78, base, base.figures)] };
  };
  const heights = (): unknown[] => scene().figures.map((f) => f.kind === 'person' && f.height);

  it('keeps a height still held on the person it was held for when another or none is pressed', () => {
    open(people());
    act(() => session().selectPoseFigure(1));
    holdHeight();
    fireEvent.pointerDown(el('pose-figure-2'), { button: 0, pointerId: 1, clientX: 800, clientY: 500 });
    fireEvent.pointerUp(el('pose-stage'), { pointerId: 1 });
    expect(heights()).toEqual([190, 172]);
    expect(session().pose!.selectedId).toBe(2);
    holdHeight();
    fireEvent.pointerDown(el('pose-stage'), { button: 0, pointerId: 1 });
    expect(heights()).toEqual([190, 190]);
    press('pose-row-2');
    press('pose-preset-sit');
    expect(el('pose-preset-sit')).toHaveAttribute('aria-pressed', 'true');
  });

  it('drops a height still held when its person is deleted, by the keys or the mouse', () => {
    open(people());
    holdHeight();
    fireEvent.keyDown(document.body, { key: 'Delete' });
    press('pose-undo');
    press('pose-row-2');
    expect(el('pose-panel')).toHaveTextContent('173 cm');
    const track = el('pose-height');
    track.getBoundingClientRect = () => new DOMRect(0, 0, 130, 10);
    track.hasPointerCapture = () => true;
    fireEvent.pointerDown(track, { button: 0, pointerId: 1, clientX: 92, clientY: 5 });
    fireEvent.pointerMove(track, { pointerId: 1, clientX: 120, clientY: 5 });
    fireEvent.keyDown(document.body, { key: 'Delete' });
    if (track.isConnected) fireEvent.pointerUp(track, { pointerId: 1, clientX: 120, clientY: 5 });
    expect(heights()).toEqual([172]);
  });

  it('offers an animal its own poses and no gender, age or height', () => {
    open(pair());
    expect(screen.queryByTestId('pose-preset-kneel')).toBeNull();
    expect(el('pose-preset-lie')).toBeInTheDocument();
    expect(el('pose-build')).toBeInTheDocument();
    for (const id of ['pose-gender-male', 'pose-age-child', 'pose-height']) expect(screen.queryByTestId(id)).toBeNull();
  });
});

/** One screen pixel, in pixels of a picture 1024 on its longer side. */
const PX = 1024 / 504;
const attribute = (id: string, name: string): number => Number(el(id).getAttribute(name));

describe('the dots on the chosen figure', () => {
  it('can be pressed within 24 pixels, the nearest one answering', () => {
    open(pair());
    for (const name of ['lFK', 'rFK', 'tail']) expect(attribute(`pose-grab-${name}`, 'r') * 2).toBeCloseTo(24 * PX, 6);
    expect(attribute('pose-grab-size', 'width')).toBeCloseTo(24 * PX, 6);
    const was = figure(1);
    if (was.kind === 'person') throw new Error('expected the dog');
    expect(was.facing).toBe('left');
    const [near, far] = [jointsOf(was, scene()).lFK!, jointsOf(was, scene()).rFK!];
    expect(Math.hypot(near[0] - far[0], near[1] - far[1])).toBeLessThan(12 * PX);
    // Where the two overlap, whichever of them is on top.
    for (const [name, joint, other] of [['lFK', far, 'lF1'], ['rFK', near, 'rF1']] as const) {
      drag(el(`pose-grab-${name}`), joint, [joint[0] - 60, joint[1]]);
      expect(figure(1).bones).toHaveProperty(other, was.bones[other]);
      expect(steps()).toBe(1);
      press('pose-undo');
    }
  });

  it('move by as much as the pointer does, pressed in the middle or beside it', () => {
    open();
    const hand = jointsOf(figure(), scene()).rHa!;
    drag(el('pose-grab-rHa'), hand, [hand[0] - 90, hand[1] - 120]);
    const middle = figure().bones;
    press('pose-undo');
    drag(el('pose-grab-rHa'), [hand[0] - 14, hand[1] + 9], [hand[0] - 104, hand[1] - 111]);
    expect(figure().bones).toEqual(middle);
  });

  it('are as large as ever on a figure of an ordinary size and smaller on a tiny one, which its body still moves', () => {
    const base = freshScene();
    open({ ...base, figures: [...base.figures, { ...newFigure('person', 0.8, base, base.figures), size: 0.15 }] });
    press('pose-row-1');
    expect(attribute('pose-handle-head', 'r')).toBeCloseTo(5.5 * PX, 6);
    press('pose-row-2');
    expect(attribute('pose-handle-head', 'r')).toBeLessThan(3 * PX);
    const j = jointsOf(figure(1), scene());
    for (const name of ['neck', 'rEl', 'lEl', 'rHa', 'lHa', 'rKn', 'lKn']) {
      expect(Math.hypot(j[name]![0] - j.hip![0], j[name]![1] - j.hip![1])).toBeGreaterThan(attribute(`pose-grab-${name}`, 'r'));
    }
  });

  it('take the colour of the limb they move, and stay white on the head and the trunk', () => {
    open(pair());
    const fill = (name: string): string | null => el(`pose-handle-${name}`).nextElementSibling?.getAttribute('fill') ?? null;
    expect([fill('rFK'), fill('lFP'), fill('rHK'), fill('lHP')]).toEqual([PART_COLORS.rFA, PART_COLORS.lFA, PART_COLORS.rS, PART_COLORS.lS]);
    for (const name of ['head', 'sh', 'tail']) expect(fill(name)).toBeNull();
    press('pose-row-1');
    expect([fill('rEl'), fill('lHa'), fill('rKn'), fill('lFo')]).toEqual([PART_COLORS.rFA, PART_COLORS.lFA, PART_COLORS.rS, PART_COLORS.lS]);
  });

  it('show beside a tall picture too, and pull a hand back in from there', () => {
    open();
    press('pose-ratio-9:16');
    const { w, h } = scene();
    const side = (1024 - w) / 2;
    expect([w, h]).toEqual([576, 1024]);
    press('pose-preset-wave');
    drag(el('pose-figure-1'), [side + 288, 500], [side + 50, 500]);
    const hand = jointsOf(figure(), scene()).rHa!;
    expect(hand[0]).toBeLessThan(0);
    // The hand is cut off with the picture; its dot is not.
    expect(el('pose-handle-rHa').closest('svg')).toHaveAttribute('viewBox', `${-side} 0 1024 1024`);
    expect(el('pose-figure-1').closest('svg')).toHaveAttribute('width', '576');
    drag(el('pose-handle-rHa'), [side + hand[0], hand[1]], [side + 60, hand[1]]);
    expect(jointsOf(figure(), scene()).rHa![0]).toBeCloseTo(60, 3);
  });

  it('keep the corner square on the figure\'s own corner over the empty band above a wide picture', () => {
    open();
    press('pose-ratio-16:9');
    const top = (1024 - 576) / 2;
    const { x, y, w } = boxOf(figure(), scene());
    drag(el('pose-handle-size'), [x + w, top + y], [x + w, top - 60]);
    const box = boxOf(figure(), scene());
    expect(box.y).toBeCloseTo(-60, 3);
    expect(attribute('pose-grab-size', 'y') + 12 * PX).toBeCloseTo(-60, 3);
    drag(el('pose-handle-size'), [box.x + box.w, top - 60], [box.x + box.w, top - 20]);
    expect(boxOf(figure(), scene()).y).toBeCloseTo(-20, 3);
  });
});

describe('the buttons', () => {
  it('draw a person\'s poses to one scale on one ground, and an animal\'s each as large as it fits', () => {
    open(pair());
    const views = (): number[][] => screen.getAllByTestId(/^pose-preset-/).map((b) => b.querySelector('svg')!.getAttribute('viewBox')!.split(' ').map(Number));
    expect(new Set(views().map((v) => v[3]!.toFixed(3))).size).toBeGreaterThan(1);
    press('pose-row-1');
    expect(new Set(views().map((v) => `${v[2]!.toFixed(3)} ${v[3]!.toFixed(3)}`)).size).toBe(1);
  });

  it('share a row evenly, in two rows where the words are long', () => {
    open();
    const row = (id: string): HTMLElement => el(id).parentElement!;
    expect(row('pose-add-person')).toHaveClass('grid-cols-2');
    for (const id of ['pose-age-adult', 'pose-facing-front']) expect(row(id)).toHaveClass('grid-cols-4');
    act(() => setLocale('ru'));
    expect(row('pose-age-adult')).toHaveClass('grid-cols-2');
    expect(row('pose-add-person')).toHaveClass('grid-cols-1');
    expect(row('pose-gender-male')).toHaveClass('grid-cols-2');
  });

  it('call a pose what the 3D Space calls it, and show a duplicate as the canvas menus do', () => {
    open();
    for (const pose of ['stand', 'sit', 'lie', 'walk', 'wave'] as const) expect(el(`pose-preset-${pose}`)).toHaveTextContent(t(`spaces.threeD.pose.${pose}`));
    expect(el('pose-duplicate-1').querySelector('.lucide-copy-plus')).not.toBeNull();
  });
});

it('mirrors the undo and redo arrows in a right-to-left language', () => {
  open();
  for (const id of ['pose-undo', 'pose-redo']) expect(el(id).querySelector('svg')).toHaveClass('rtl:-scale-x-100');
});

describe('the size of the picture', () => {
  it('takes a ratio or a typed size, which reads as a ratio when it is one', async () => {
    open();
    const feet = (): number => groundOf(figure(), scene()) / scene().h;
    const ground = feet();
    press('pose-ratio-9:16');
    expect(feet()).toBeCloseTo(ground, 6);
    press('pose-ratio-16:9');
    expect(scene()).toMatchObject({ w: 1024, h: 576 });
    expect(feet()).toBeCloseTo(ground, 6);
    expect(el('pose-ratio-16:9')).toHaveAttribute('aria-pressed', 'true');
    expect(el('pose-width')).toHaveValue('1024');
    fireEvent.focus(el('pose-width'));
    fireEvent.change(el('pose-width'), { target: { value: '99x999' } });
    expect(el('pose-width')).toHaveValue('99999');
    vi.spyOn(document, 'hasFocus').mockReturnValue(true);
    await act(async () => { fireEvent.blur(el('pose-width')); });
    expect(scene()).toMatchObject({ w: 4096, h: 576 });
    expect(feet()).toBeCloseTo(ground, 6);
    expect(el('pose-width')).toHaveValue('4096');
    press('pose-undo');
    expect(el('pose-width')).toHaveValue('1024');
    // A side that becomes the shorter one also changes how large the figures are.
    for (const [box, side] of [['pose-width', '300'], ['pose-height-side', '200']] as const) {
      fireEvent.focus(el(box));
      fireEvent.change(el(box), { target: { value: side } });
      await act(async () => { fireEvent.blur(el(box)); });
      expect(feet()).toBeCloseTo(ground, 6);
    }
    expect(scene()).toMatchObject({ w: 300, h: 200 });
  });
});

describe('the keys', () => {
  it('deletes and copies the chosen figure, and the canvas never sees the press', () => {
    open(pair());
    fireEvent.keyDown(el('pose-panel'), { key: 'd', metaKey: true });
    expect(scene().figures.map((f) => f.kind)).toEqual(['person', 'dog', 'dog']);
    fireEvent.keyDown(document.body, { key: 'd', ctrlKey: true });
    expect(scene().figures).toHaveLength(4);
    fireEvent.keyDown(document.body, { key: 'Delete' });
    fireEvent.keyDown(document.body, { key: 'Backspace', repeat: true });
    expect(scene().figures).toHaveLength(3);
    fireEvent.keyDown(document.body, { key: 'Backspace' });
    expect(scene().figures).toHaveLength(2);
    expect(canvasKeys).not.toHaveBeenCalled();
  });

  it('keeps them from the canvas with no figure chosen, and does nothing', () => {
    open(pair());
    act(() => session().selectPoseFigure(null));
    fireEvent.keyDown(document.body, { key: 'Delete' });
    fireEvent.keyDown(document.body, { key: 'd', metaKey: true });
    expect(steps()).toBe(0);
    expect(canvasKeys).not.toHaveBeenCalled();
  });

  it('leaves them to a box being typed in and to another part of the page', () => {
    open(pair());
    fireEvent.keyDown(el('pose-width'), { key: 'Backspace' });
    act(() => useUIStore.setState({ activeRegion: 'agent' }));
    fireEvent.keyDown(document.body, { key: 'Delete' });
    expect(steps()).toBe(0);
    expect(canvasKeys).toHaveBeenCalledTimes(2);
  });

  it('closes on Escape and on Exit', () => {
    open();
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(session().panelKind).toBeNull();
    act(() => session().openPosePanel('n1', freshScene()));
    press('pose-exit');
    expect(session().panelKind).toBeNull();
  });
});

it('hands over the picture as it stands, once while it is being made', async () => {
  let done = (): void => {};
  onCreate.mockImplementation(() => new Promise<void>((resolve) => { done = resolve; }));
  open(pair());
  press('pose-ratio-3:4');
  press('pose-create');
  press('pose-create');
  expect(onCreate.mock.calls).toEqual([['n1', scene()]]);
  await act(async () => done());
  press('pose-create');
  expect(onCreate).toHaveBeenCalledTimes(2);
});
