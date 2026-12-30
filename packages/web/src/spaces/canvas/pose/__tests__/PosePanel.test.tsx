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

import { POSE_MAX_FIGURES, setLocale, type PoseFigure, type PoseScene } from '@breatic/shared';

import { toast } from '@web/lib/toast';
import { stubPrototype } from '@web/test-utils/stub-prototype';
import { boxOf, freshScene, groundOf, jointsOf, newFigure } from '@web/spaces/canvas/pose/pose-figure';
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

  it('forgets a drag the browser takes away', () => {
    open();
    const was = scene();
    fireEvent.pointerDown(el('pose-figure-1'), { button: 0, pointerId: 1, clientX: 500, clientY: 500 });
    fireEvent.pointerMove(el('pose-stage'), { pointerId: 1, clientX: 600, clientY: 500 });
    fireEvent.pointerCancel(el('pose-stage'), { pointerId: 1 });
    fireEvent.pointerMove(el('pose-stage'), { pointerId: 1, clientX: 700, clientY: 500 });
    expect(scene()).toEqual(was);
    expect(steps()).toBe(0);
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

  it('offers an animal its own poses and no gender, age or height', () => {
    open(pair());
    expect(screen.queryByTestId('pose-preset-kneel')).toBeNull();
    expect(el('pose-preset-lie')).toBeInTheDocument();
    expect(el('pose-build')).toBeInTheDocument();
    for (const id of ['pose-gender-male', 'pose-age-child', 'pose-height']) expect(screen.queryByTestId(id)).toBeNull();
  });
});

describe('the size of the picture', () => {
  it('takes a ratio or a typed size, which reads as a ratio when it is one', async () => {
    open();
    press('pose-ratio-16:9');
    expect(scene()).toMatchObject({ w: 1024, h: 576 });
    expect(el('pose-ratio-16:9')).toHaveAttribute('aria-pressed', 'true');
    expect(el('pose-width')).toHaveValue('1024');
    fireEvent.focus(el('pose-width'));
    fireEvent.change(el('pose-width'), { target: { value: '99x999' } });
    expect(el('pose-width')).toHaveValue('99999');
    vi.spyOn(document, 'hasFocus').mockReturnValue(true);
    await act(async () => { fireEvent.blur(el('pose-width')); });
    expect(scene()).toMatchObject({ w: 4096, h: 576 });
    expect(el('pose-width')).toHaveValue('4096');
    press('pose-undo');
    expect(el('pose-width')).toHaveValue('1024');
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
