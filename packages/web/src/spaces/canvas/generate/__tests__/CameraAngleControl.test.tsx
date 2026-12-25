// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The camera-angle control (inner#830): one pose, three sliders and a sphere,
 * written to the node once per gesture through one exit.
 *
 * The sphere is three.js and loads lazily; here it is a stand-in that records
 * the props it was last drawn with and lets a case drive its drag callbacks.
 */

import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { CameraAngleSphereProps } from '@web/spaces/canvas/generate/camera-angle-sphere-props';

const sphere = vi.hoisted(() => ({ last: null as CameraAngleSphereProps | null }));

vi.mock('@web/spaces/canvas/generate/CameraAngleSphere', () => ({
  default: (props: CameraAngleSphereProps) => {
    sphere.last = props;
    return <div data-testid='fake-sphere' data-azimuth={props.pose.azimuth} data-subject={props.subjectUrl ?? ''} />;
  },
}));

import { CameraAngleControl } from '@web/spaces/canvas/generate/CameraAngleControl';
import { setApart } from '@web/test-utils/own-direction';
import { stubPrototype } from '@web/test-utils/stub-prototype';

import { CAMERA_PARAMS as PARAMS, CAMERA_SPECS } from './camera-angle-specs';


/**
 * Draws the control on a stored pose and waits for the sphere to load.
 * @param stored - What the node holds.
 * @param subjectUrl - The first image the model is sent, if any.
 * @returns The write spy and the rerender handle.
 */
async function draw(
  stored: Record<string, number> = { horizontal_angle: 0, vertical_angle: 0, distance: 1 },
  subjectUrl?: string,
): Promise<{ onChange: ReturnType<typeof vi.fn>; rerender: (next: Record<string, number>) => void; unmount: () => void }> {
  const onChange = vi.fn();
  const view = render(<CameraAngleControl params={PARAMS} specs={CAMERA_SPECS} value={stored} onChange={onChange} subjectUrl={subjectUrl} />);
  await screen.findByTestId('fake-sphere');
  return {
    onChange,
    rerender: (next) =>
      view.rerender(<CameraAngleControl params={PARAMS} specs={CAMERA_SPECS} value={next} onChange={onChange} subjectUrl={subjectUrl} />),
    unmount: view.unmount,
  };
}

/**
 * Lets a pointer drag a Radix slider in jsdom: every element is 200px wide
 * from the left edge, and pointer capture always holds.
 * @returns Undoes the stubs.
 */
function stubPointerSliders(): () => void {
  return stubPrototype(HTMLElement.prototype, {
    getBoundingClientRect: () => ({ left: 0, top: 0, right: 200, bottom: 24, width: 200, height: 24, x: 0, y: 0, toJSON: () => ({}) }),
    setPointerCapture: () => {},
    hasPointerCapture: () => true,
    releasePointerCapture: () => {},
  });
}

/**
 * The control's keyboard surface.
 * @returns The focusable group around the sphere.
 */
const group = (): HTMLElement => screen.getByTestId('generate-camera-angle');

beforeEach(() => {
  sphere.last = null;
});

afterEach(() => {
  vi.useRealTimers();
});

describe('CameraAngleControl', () => {
  it('lays the camera sphere beside its sliders, with no light on it', async () => {
    await draw();
    expect(screen.getByTestId('generate-camera-angle-control')).toHaveAttribute('data-layout', 'beside');
    expect(sphere.last?.tint).toBeUndefined();
  });

  it('names the stored pose and draws the sphere on it', async () => {
    await draw({ horizontal_angle: 90, vertical_angle: 30, distance: 2 });
    expect(screen.getByTestId('generate-camera-angle-pose')).toHaveTextContent('Right · Elevated · Wide shot');
    expect(sphere.last?.pose).toEqual({ azimuth: 90, elevation: 30, distance: 2 });
  });

  it('reads the whole pose, breaking a long one only between its words (inner#2466)', async () => {
    await draw({ horizontal_angle: 90, vertical_angle: 30, distance: 2 });
    const pose = screen.getByTestId('generate-camera-angle-pose');
    expect(pose.textContent).toBe('Right · Elevated · Wide shot');
    expect(pose).not.toHaveClass('truncate');
    expect(pose).not.toHaveClass('whitespace-nowrap');
    const words = [...pose.children];
    expect(words.map((word) => word.textContent)).toEqual(['Right', 'Elevated', 'Wide shot']);
    for (const word of words) expect(word).toHaveClass('whitespace-nowrap');
  });

  it('hands the sphere the first image the model is sent, fetched fresh in CORS mode', async () => {
    await draw(undefined, 'https://resource.test/image/a.png');
    expect(sphere.last?.subjectUrl).toBe('https://resource.test/image/a.png?cors=1');
  });

  it('hands the sphere no picture when no image is sent', async () => {
    await draw();
    expect(sphere.last?.subjectUrl).toBeUndefined();
  });

  it('shows the nearest pose on the sliders while the sphere is dragged, and writes once on release', async () => {
    const { onChange } = await draw();
    act(() => sphere.last?.onDragStart());
    act(() => sphere.last?.onDrag({ azimuth: 100, elevation: 20, distance: 1 }));
    expect(screen.getByTestId('generate-param-horizontal_angle-value')).toHaveTextContent('90');
    expect(screen.getByTestId('generate-param-vertical_angle-value')).toHaveTextContent('30');
    expect(onChange).not.toHaveBeenCalled();
    act(() => sphere.last?.onDragEnd());
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith({ horizontal_angle: 90, vertical_angle: 30, distance: 1 });
  });

  it('writes nothing when a drag ends on the pose already stored', async () => {
    const { onChange } = await draw();
    act(() => sphere.last?.onDragStart());
    act(() => sphere.last?.onDrag({ azimuth: 10, elevation: 5, distance: 1 }));
    act(() => sphere.last?.onDragEnd());
    expect(onChange).not.toHaveBeenCalled();
  });

  it('steps one pose per arrow or plus/minus key, writing all three values each time', async () => {
    const { onChange } = await draw();
    // Each press steps from the pose the one before it wrote, before any re-render.
    fireEvent.keyDown(group(), { key: 'ArrowRight' });
    expect(onChange).toHaveBeenLastCalledWith({ horizontal_angle: 45, vertical_angle: 0, distance: 1 });
    fireEvent.keyDown(group(), { key: 'ArrowLeft' });
    expect(onChange).toHaveBeenLastCalledWith({ horizontal_angle: 0, vertical_angle: 0, distance: 1 });
    fireEvent.keyDown(group(), { key: 'ArrowLeft' });
    expect(onChange).toHaveBeenLastCalledWith({ horizontal_angle: 315, vertical_angle: 0, distance: 1 });
    fireEvent.keyDown(group(), { key: 'ArrowUp' });
    expect(onChange).toHaveBeenLastCalledWith({ horizontal_angle: 315, vertical_angle: 30, distance: 1 });
    fireEvent.keyDown(group(), { key: '-' });
    expect(onChange).toHaveBeenLastCalledWith({ horizontal_angle: 315, vertical_angle: 30, distance: 2 });
    fireEvent.keyDown(group(), { key: '+' });
    expect(onChange).toHaveBeenLastCalledWith({ horizontal_angle: 315, vertical_angle: 30, distance: 1 });
    expect(onChange).toHaveBeenCalledTimes(6);
  });

  it('moves one distance step per wheel gesture however many events it sends, writing it as the step is taken', async () => {
    // From the close-up there are two steps to go, so a gesture that took more than one would show.
    const { onChange } = await draw({ horizontal_angle: 0, vertical_angle: 0, distance: 0 });
    vi.useFakeTimers();
    for (let i = 0; i < 20; i += 1) fireEvent.wheel(group(), { deltaY: 8 });
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith({ horizontal_angle: 0, vertical_angle: 0, distance: 1 });
    act(() => vi.advanceTimersByTime(300));
    expect(onChange).toHaveBeenCalledTimes(1);
  });

  it('takes the next step only once the wheel has settled', async () => {
    const { onChange, rerender } = await draw();
    vi.useFakeTimers();
    fireEvent.wheel(group(), { deltaY: -60 });
    rerender({ horizontal_angle: 0, vertical_angle: 0, distance: 0 });
    fireEvent.wheel(group(), { deltaY: 60 });
    expect(onChange).toHaveBeenCalledTimes(1);
    act(() => vi.advanceTimersByTime(150));
    fireEvent.wheel(group(), { deltaY: 60 });
    expect(onChange).toHaveBeenCalledTimes(2);
    expect(onChange).toHaveBeenLastCalledWith({ horizontal_angle: 0, vertical_angle: 0, distance: 1 });
  });

  // inner#2441: a slider that runs both ways around zero fills from zero, as model ranges do.
  it('fills the vertical angle from level, and the horizontal angle from its start', async () => {
    await draw({ horizontal_angle: 45, vertical_angle: 0, distance: 1 });
    const fill = screen.getByTestId('generate-param-vertical_angle-slider').querySelector<HTMLElement>('[data-slot="slider-origin-fill"]');
    expect(fill?.style.width).toBe('0%');
    expect(screen.getByTestId('generate-param-horizontal_angle-slider').querySelector('[data-slot="slider-origin-fill"]')).toBeNull();
  });

  it('reads each angle beside its slider as degrees and the name of the step', async () => {
    await draw({ horizontal_angle: 45, vertical_angle: 30, distance: 2 });
    expect(screen.getByTestId('generate-param-horizontal_angle-value')).toHaveTextContent('45° Front right');
    expect(screen.getByTestId('generate-param-vertical_angle-value')).toHaveTextContent('30° Elevated');
    expect(screen.getByTestId('generate-param-distance-value')).toHaveTextContent('Wide shot');
  });

  it('leaves no wheel timer running once it is gone, however many gestures came before', async () => {
    const { unmount } = await draw();
    vi.useFakeTimers();
    fireEvent.wheel(group(), { deltaY: 60 });
    act(() => vi.advanceTimersByTime(150));
    fireEvent.wheel(group(), { deltaY: -60 });
    unmount();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('keeps the page from zooming when a pinch lands on the sphere', async () => {
    await draw();
    const event = new WheelEvent('wheel', { deltaY: 4, ctrlKey: true, cancelable: true, bubbles: true });
    group().dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
  });

  it('writes a held arrow key once when pressed and once when let go, following each repeat on screen', async () => {
    const { onChange, rerender } = await draw();
    fireEvent.keyDown(group(), { key: 'ArrowRight' });
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenLastCalledWith({ horizontal_angle: 45, vertical_angle: 0, distance: 1 });
    rerender({ horizontal_angle: 45, vertical_angle: 0, distance: 1 });
    for (let i = 0; i < 3; i += 1) fireEvent.keyDown(group(), { key: 'ArrowRight', repeat: true });
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('generate-camera-angle-pose')).toHaveTextContent('Back · Eye level');
    expect(sphere.last?.pose.azimuth).toBe(180);
    fireEvent.keyUp(group(), { key: 'ArrowRight' });
    expect(onChange).toHaveBeenCalledTimes(2);
    expect(onChange).toHaveBeenLastCalledWith({ horizontal_angle: 180, vertical_angle: 0, distance: 1 });
  });

  it('writes a held key where it reached when focus leaves before the key is let go', async () => {
    const { onChange, rerender } = await draw();
    fireEvent.keyDown(group(), { key: 'ArrowRight' });
    rerender({ horizontal_angle: 45, vertical_angle: 0, distance: 1 });
    fireEvent.keyDown(group(), { key: 'ArrowRight', repeat: true });
    fireEvent.keyDown(group(), { key: 'ArrowRight', repeat: true });
    fireEvent.blur(group());
    expect(onChange).toHaveBeenCalledTimes(2);
    expect(onChange).toHaveBeenLastCalledWith({ horizontal_angle: 135, vertical_angle: 0, distance: 1 });
  });

  it('hands a held key over to a drag, writing once on release with the wheel step taken during it', async () => {
    const { onChange, rerender } = await draw();
    fireEvent.keyDown(group(), { key: 'ArrowRight' });
    rerender({ horizontal_angle: 45, vertical_angle: 0, distance: 1 });
    fireEvent.keyDown(group(), { key: 'ArrowRight', repeat: true });
    fireEvent.keyDown(group(), { key: 'ArrowRight', repeat: true });
    act(() => sphere.last?.onDragStart());
    expect(sphere.last?.pose.azimuth).toBe(135);
    act(() => sphere.last?.onDrag({ azimuth: 180, elevation: 30, distance: 1 }));
    fireEvent.wheel(group(), { deltaY: 60 });
    fireEvent.keyUp(group(), { key: 'ArrowRight' });
    expect(onChange).toHaveBeenCalledTimes(1);
    act(() => sphere.last?.onDragEnd());
    expect(onChange).toHaveBeenCalledTimes(2);
    expect(onChange).toHaveBeenLastCalledWith({ horizontal_angle: 180, vertical_angle: 30, distance: 2 });
  });

  it('starts a slider press from the pose a held key just wrote in the same event', async () => {
    const restore = stubPointerSliders();
    try {
      const { onChange, rerender } = await draw();
      act(() => group().focus());
      fireEvent.keyDown(group(), { key: 'ArrowUp' });
      rerender({ horizontal_angle: 0, vertical_angle: 30, distance: 1 });
      fireEvent.keyDown(group(), { key: 'ArrowUp', repeat: true });
      const slider = screen.getByTestId('generate-param-horizontal_angle-slider');
      fireEvent.pointerDown(slider, { pointerId: 1, button: 0, clientX: 57 });
      expect(onChange).toHaveBeenLastCalledWith({ horizontal_angle: 0, vertical_angle: 60, distance: 1 });
      expect(sphere.last?.pose).toEqual({ azimuth: 90, elevation: 60, distance: 1 });
      fireEvent.pointerUp(slider, { pointerId: 1, clientX: 57 });
      fireEvent.lostPointerCapture(slider, { pointerId: 1 });
      expect(onChange).toHaveBeenLastCalledWith({ horizontal_angle: 90, vertical_angle: 60, distance: 1 });
      expect(onChange).toHaveBeenCalledTimes(3);
    } finally {
      restore();
    }
  });

  it.each([
    ['Control+=', { key: '=', ctrlKey: true }],
    ['Meta+=', { key: '=', metaKey: true }],
    ['Control+-', { key: '-', ctrlKey: true }],
    ['Alt+ArrowLeft', { key: 'ArrowLeft', altKey: true }],
  ])('leaves %s to the browser', async (_name, key) => {
    const { onChange } = await draw();
    const allowed = fireEvent.keyDown(group(), key);
    expect(allowed).toBe(true);
    expect(onChange).not.toHaveBeenCalled();
  });

  it('ends a held key at a Cmd, Ctrl or Alt press, writing where the repeats reached', async () => {
    const { onChange, rerender } = await draw();
    fireEvent.keyDown(group(), { key: 'ArrowRight' });
    rerender({ horizontal_angle: 45, vertical_angle: 0, distance: 1 });
    fireEvent.keyDown(group(), { key: 'ArrowRight', repeat: true });
    fireEvent.keyDown(group(), { key: 'ArrowRight', repeat: true });
    fireEvent.keyDown(group(), { key: 'Meta', metaKey: true });
    expect(onChange).toHaveBeenCalledTimes(2);
    expect(onChange).toHaveBeenLastCalledWith({ horizontal_angle: 135, vertical_angle: 0, distance: 1 });
  });

  it('keeps holding a key when another key such as Shift is let go', async () => {
    const { onChange, rerender } = await draw();
    fireEvent.keyDown(group(), { key: 'ArrowRight' });
    rerender({ horizontal_angle: 45, vertical_angle: 0, distance: 1 });
    fireEvent.keyDown(group(), { key: 'ArrowRight', repeat: true });
    fireEvent.keyUp(group(), { key: 'Shift' });
    fireEvent.keyDown(group(), { key: 'ArrowRight', repeat: true });
    fireEvent.keyUp(group(), { key: 'ArrowRight' });
    expect(onChange).toHaveBeenCalledTimes(2);
    expect(onChange).toHaveBeenLastCalledWith({ horizontal_angle: 135, vertical_angle: 0, distance: 1 });
  });

  it('folds a wheel step into a held key, written when the key is let go', async () => {
    const { onChange, rerender } = await draw();
    vi.useFakeTimers();
    fireEvent.keyDown(group(), { key: 'ArrowRight' });
    rerender({ horizontal_angle: 45, vertical_angle: 0, distance: 1 });
    fireEvent.keyDown(group(), { key: 'ArrowRight', repeat: true });
    fireEvent.wheel(group(), { deltaY: 60 });
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(sphere.last?.pose).toEqual({ azimuth: 90, elevation: 0, distance: 2 });
    fireEvent.keyUp(group(), { key: 'ArrowRight' });
    expect(onChange).toHaveBeenCalledTimes(2);
    expect(onChange).toHaveBeenLastCalledWith({ horizontal_angle: 90, vertical_angle: 0, distance: 2 });
  });

  it('folds a wheel step into a slider drag that ends where it began, written once when the drag ends', async () => {
    const restore = stubPointerSliders();
    try {
      const { onChange } = await draw();
      const slider = screen.getByTestId('generate-param-horizontal_angle-slider');
      fireEvent.pointerDown(slider, { pointerId: 1, button: 0, clientX: 57 });
      fireEvent.wheel(group(), { deltaY: 60 });
      expect(onChange).not.toHaveBeenCalled();
      fireEvent.pointerMove(slider, { pointerId: 1, clientX: 0 });
      fireEvent.pointerUp(slider, { pointerId: 1, clientX: 0 });
      fireEvent.lostPointerCapture(slider, { pointerId: 1 });
      expect(onChange).toHaveBeenCalledTimes(1);
      expect(onChange).toHaveBeenCalledWith({ horizontal_angle: 0, vertical_angle: 0, distance: 2 });
    } finally {
      restore();
    }
  });

  it('folds a wheel step into a slider drag that moves, written once with the slider', async () => {
    const restore = stubPointerSliders();
    try {
      const { onChange } = await draw();
      const slider = screen.getByTestId('generate-param-horizontal_angle-slider');
      fireEvent.pointerDown(slider, { pointerId: 1, button: 0, clientX: 57 });
      fireEvent.wheel(group(), { deltaY: 60 });
      fireEvent.pointerUp(slider, { pointerId: 1, clientX: 57 });
      fireEvent.lostPointerCapture(slider, { pointerId: 1 });
      expect(onChange).toHaveBeenCalledTimes(1);
      expect(onChange).toHaveBeenCalledWith({ horizontal_angle: 90, vertical_angle: 0, distance: 2 });
    } finally {
      restore();
    }
  });

  it('keeps a sphere drag going when a held slider key it took over is flushed late', async () => {
    const { onChange, rerender } = await draw();
    const thumb = screen.getAllByRole('slider')[0]!;
    fireEvent.keyDown(thumb, { key: 'ArrowRight' });
    rerender({ horizontal_angle: 45, vertical_angle: 0, distance: 1 });
    fireEvent.keyDown(thumb, { key: 'ArrowRight', repeat: true });
    act(() => sphere.last?.onDragStart());
    fireEvent.blur(thumb);
    act(() => sphere.last?.onDrag({ azimuth: 180, elevation: 30, distance: 1 }));
    expect(sphere.last?.pose.azimuth).toBe(180);
    act(() => sphere.last?.onDragEnd());
    expect(onChange).toHaveBeenCalledTimes(2);
    expect(onChange).toHaveBeenLastCalledWith({ horizontal_angle: 180, vertical_angle: 30, distance: 1 });
  });

  it('follows a collaborator after a single arrow key on a slider', async () => {
    const { onChange, rerender } = await draw();
    const thumb = screen.getAllByRole('slider')[0]!;
    fireEvent.keyDown(thumb, { key: 'ArrowRight' });
    fireEvent.keyUp(thumb, { key: 'ArrowRight' });
    expect(onChange).toHaveBeenLastCalledWith({ horizontal_angle: 45, vertical_angle: 0, distance: 1 });
    rerender({ horizontal_angle: 180, vertical_angle: 0, distance: 1 });
    expect(screen.getByTestId('generate-camera-angle-pose')).toHaveTextContent('Back · Eye level');
    expect(sphere.last?.pose.azimuth).toBe(180);
  });

  it('keeps one step per wheel gesture when a key is pressed during its momentum', async () => {
    const { onChange, rerender } = await draw();
    vi.useFakeTimers();
    fireEvent.wheel(group(), { deltaY: 60 });
    rerender({ horizontal_angle: 0, vertical_angle: 0, distance: 2 });
    fireEvent.keyDown(group(), { key: 'ArrowRight' });
    rerender({ horizontal_angle: 45, vertical_angle: 0, distance: 2 });
    fireEvent.wheel(group(), { deltaY: -60 });
    expect(onChange).toHaveBeenCalledTimes(2);
    expect(onChange).toHaveBeenLastCalledWith({ horizontal_angle: 45, vertical_angle: 0, distance: 2 });
  });

  it('takes a wheel step during a drag once the wheel has settled since the last step', async () => {
    const { onChange, rerender } = await draw();
    vi.useFakeTimers();
    fireEvent.wheel(group(), { deltaY: 60 });
    rerender({ horizontal_angle: 0, vertical_angle: 0, distance: 2 });
    act(() => vi.advanceTimersByTime(50));
    act(() => sphere.last?.onDragStart());
    act(() => sphere.last?.onDrag({ azimuth: 90, elevation: 0, distance: 2 }));
    act(() => vi.advanceTimersByTime(150));
    fireEvent.wheel(group(), { deltaY: -60 });
    act(() => sphere.last?.onDragEnd());
    expect(onChange).toHaveBeenCalledTimes(2);
    expect(onChange).toHaveBeenLastCalledWith({ horizontal_angle: 90, vertical_angle: 0, distance: 1 });
  });

  it('follows a collaborator after a slider is dragged away and back to where it was', async () => {
    const restore = stubPointerSliders();
    try {
      const { onChange, rerender } = await draw();
      const slider = screen.getByTestId('generate-param-distance-slider');
      fireEvent.pointerDown(slider, { pointerId: 1, button: 0, clientX: 200 });
      fireEvent.pointerMove(slider, { pointerId: 1, clientX: 100 });
      fireEvent.pointerUp(slider, { pointerId: 1, clientX: 100 });
      fireEvent.lostPointerCapture(slider, { pointerId: 1 });
      expect(onChange).not.toHaveBeenCalled();
      rerender({ horizontal_angle: 0, vertical_angle: 0, distance: 0 });
      expect(screen.getByTestId('generate-camera-angle-pose')).toHaveTextContent('Close-up');
      expect(sphere.last?.pose.distance).toBe(0);
      expect(screen.getByTestId('generate-param-distance-value')).toHaveTextContent('Close-up');
    } finally {
      restore();
    }
  });

  it('writes a wheel step taken during a drag together with the angle on release', async () => {
    const { onChange } = await draw();
    act(() => sphere.last?.onDragStart());
    act(() => sphere.last?.onDrag({ azimuth: 180, elevation: 0, distance: 1 }));
    fireEvent.wheel(group(), { deltaY: 60 });
    act(() => sphere.last?.onDragEnd());
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith({ horizontal_angle: 180, vertical_angle: 0, distance: 2 });
  });

  it('resets to the front, at eye level, at the medium distance, writing only when that changes something', async () => {
    const { onChange, rerender } = await draw({ horizontal_angle: 135, vertical_angle: 60, distance: 0 });
    fireEvent.click(screen.getByTestId('generate-camera-angle-reset'));
    expect(onChange).toHaveBeenCalledWith({ horizontal_angle: 0, vertical_angle: 0, distance: 1 });
    rerender({ horizontal_angle: 0, vertical_angle: 0, distance: 1 });
    fireEvent.click(screen.getByTestId('generate-camera-angle-reset'));
    expect(onChange).toHaveBeenCalledTimes(1);
  });

  it('writes all three values when a slider stop is clicked', async () => {
    const { onChange } = await draw({ horizontal_angle: 0, vertical_angle: 30, distance: 2 });
    fireEvent.click(screen.getByTestId('generate-param-horizontal_angle-stop-270'));
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith({ horizontal_angle: 270, vertical_angle: 30, distance: 2 });
  });

  it('follows a collaborator who changes the stored pose', async () => {
    const { rerender } = await draw();
    rerender({ horizontal_angle: 225, vertical_angle: -30, distance: 0 });
    expect(sphere.last?.pose).toEqual({ azimuth: 225, elevation: -30, distance: 0 });
    expect(screen.getByTestId('generate-camera-angle-pose')).toHaveTextContent('Back left · Low angle · Close-up');
  });

  it('says the 3D view could not load when the sphere reports it cannot draw, and keeps the sliders', async () => {
    const { onChange } = await draw();
    act(() => sphere.last?.onUnavailable());
    expect(screen.getByTestId('generate-camera-angle-unavailable')).toHaveTextContent(
      'The 3D view could not load. Refresh the page to use it.',
    );
    fireEvent.click(screen.getByTestId('generate-param-distance-stop-0'));
    expect(onChange).toHaveBeenCalledWith({ horizontal_angle: 0, vertical_angle: 0, distance: 0 });
  });

  it('sets each angle apart from the words that name it (inner#2466)', async () => {
    await draw({ horizontal_angle: 90, vertical_angle: -30, distance: 1 });
    expect(screen.getByTestId('generate-param-vertical_angle-value').textContent).toBe('-30° Low angle');
    expect(setApart(screen.getByTestId('generate-camera-angle-control'))).toEqual(expect.arrayContaining(['90°', '-30°']));
  });
});
