// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/** The panorama viewer, state by state (inner#1696, design section 8). */

import * as React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

interface SceneOptions { url: string; onReady: () => void; onFailed: () => void }
const h = vi.hoisted(() => ({
  options: undefined as SceneOptions | undefined,
  scene: { draw: vi.fn(), shoot: vi.fn(), dispose: vi.fn() },
  create: vi.fn(),
  error: vi.fn(),
}));
vi.mock('@web/spaces/canvas/panorama/panorama-scene', () => ({ createPanoramaScene: h.create }));
vi.mock('@web/lib/toast', () => ({ toast: { error: h.error, warning: vi.fn() } }));

import { EditRightProvider } from '@web/lib/edit-right';
import { PanoramaViewer } from '@web/spaces/canvas/panorama/PanoramaViewer';

const onSave = vi.fn();
const onClose = vi.fn();
/**
 * The viewer of the room.
 * @param canSave - Whether the person may save.
 * @returns It.
 */
const viewer = (canSave = true): React.JSX.Element => <PanoramaViewer src='https://a.test/room.png' name='Room' canSave={canSave} onSave={onSave} onClose={onClose} />;
/** Open the viewer. */
const open = async (canSave = true): Promise<ReturnType<typeof render>> => {
  const view = render(viewer(canSave));
  await waitFor(() => expect(h.create).toHaveBeenCalled());
  return view;
};
const one = (): HTMLElement => screen.getByTestId('panorama-save-view');
const around = (): HTMLElement => screen.getByTestId('panorama-save-around');
const canvas = (): HTMLElement => screen.getByTestId('panorama-canvas');

beforeEach(() => {
  vi.clearAllMocks();
  h.create.mockImplementation((_canvas: HTMLCanvasElement, options: SceneOptions) => {
    h.options = options;
    return h.scene;
  });
  h.scene.shoot.mockImplementation((views: unknown[]) => views.map(() => Promise.resolve(new Blob())));
  onSave.mockResolvedValue(undefined);
});

describe('while the picture loads', () => {
  it('shows the wait, takes no save, and reads the picture in a way its pixels can be read back', async () => {
    await open();
    expect(screen.getByTestId('panorama-loading')).toBeInTheDocument();
    expect(one()).toBeDisabled();
    expect(around()).toBeDisabled();
    expect(h.options?.url).toBe('https://a.test/room.png?cors=1');
  });

  it('holds a solid placeholder for the picture, telling already how to look around', async () => {
    await open();
    const placeholder = screen.getByTestId('panorama-loading');
    expect(placeholder).toHaveClass('skeleton-shimmer');
    expect(placeholder.parentElement?.className).toContain('bg-');
    expect(screen.getByText('Drag to look around, scroll to zoom')).toBeInTheDocument();
  });

  it('says so when the picture cannot be shown, no longer tells how to look around, and closes as ever', async () => {
    await open();
    act(() => h.options?.onFailed());
    expect(screen.queryByText('Drag to look around, scroll to zoom')).toBeNull();
    expect(screen.getByTestId('panorama-error').parentElement?.className).not.toContain('bg-');
    expect(screen.getByTestId('panorama-error')).toHaveTextContent('Can\'t load this file');
    expect(screen.queryByTestId('panorama-loading')).toBeNull();
    expect(one()).toBeDisabled();
    fireEvent.click(screen.getByTestId('media-fullscreen-close'));
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('stays failed when the picture arrives after all', async () => {
    await open();
    act(() => h.options?.onFailed());
    act(() => h.options?.onReady());
    expect(screen.getByTestId('panorama-error')).toBeInTheDocument();
    expect(one()).toBeDisabled();
  });

  it('says so when the browser cannot draw at all', async () => {
    h.create.mockImplementation(() => { throw new Error('no WebGL'); });
    await open();
    expect(await screen.findByTestId('panorama-error')).toBeInTheDocument();
  });
});

describe('looking around', () => {
  beforeEach(async () => {
    await open();
    act(() => h.options?.onReady());
    Object.defineProperty(canvas(), 'clientWidth', { value: 1000, configurable: true });
    h.scene.draw.mockClear();
  });

  it('turns with a drag and stops with the button up', () => {
    fireEvent.pointerDown(canvas(), { clientX: 500, clientY: 300, button: 0, pointerId: 1 });
    fireEvent.pointerMove(canvas(), { clientX: 400, clientY: 300, pointerId: 1 });
    expect(h.scene.draw).toHaveBeenLastCalledWith({ yaw: 9, pitch: 0, fov: 90 });
    fireEvent.pointerUp(canvas(), { pointerId: 1 });
    h.scene.draw.mockClear();
    fireEvent.pointerMove(canvas(), { clientX: 0, clientY: 0, pointerId: 1 });
    expect(h.scene.draw).not.toHaveBeenCalled();
  });

  it('zooms with the wheel, and a pinch does not zoom the page', () => {
    fireEvent.wheel(canvas(), { deltaY: 100 });
    expect(h.scene.draw).toHaveBeenLastCalledWith({ yaw: 0, pitch: 0, fov: 95 });
    expect(fireEvent.wheel(canvas(), { deltaY: -1, ctrlKey: true })).toBe(false);
    expect(h.scene.draw).toHaveBeenLastCalledWith({ yaw: 0, pitch: 0, fov: 94.5 });
  });

  it('gives up its drawing when the browser takes it away', () => {
    act(() => h.options?.onFailed());
    expect(screen.getByTestId('panorama-error')).toBeInTheDocument();
    expect(around()).toBeDisabled();
  });
});

describe('saving', () => {
  it('hands over the view shown at the press, holds both buttons until it is done, then takes another', async () => {
    let finish = (): void => undefined;
    onSave.mockReturnValue(new Promise<void>((resolve) => { finish = resolve; }));
    await open();
    act(() => h.options?.onReady());
    fireEvent.wheel(canvas(), { deltaY: 100 });
    fireEvent.click(one());

    expect(h.scene.shoot).toHaveBeenCalledWith([{ yaw: 0, pitch: 0, fov: 95 }]);
    expect(onSave.mock.calls[0][0]).toHaveLength(1);
    expect(one()).toHaveAttribute('aria-busy', 'true');
    expect(around()).toBeDisabled();
    fireEvent.click(one());
    expect(onSave).toHaveBeenCalledOnce();

    await act(async () => finish());
    expect(one()).not.toHaveAttribute('aria-busy');
    expect(around()).toBeEnabled();
  });

  it('hands over four views for all around', async () => {
    await open();
    act(() => h.options?.onReady());
    await act(async () => { fireEvent.click(around()); });
    expect(onSave.mock.calls[0][0]).toHaveLength(4);
  });

  it('says so when the view cannot be drawn at the press', async () => {
    h.scene.shoot.mockImplementation(() => { throw new Error('context lost'); });
    await open();
    act(() => h.options?.onReady());
    fireEvent.click(one());
    expect(h.error).toHaveBeenCalledOnce();
    expect(onSave).not.toHaveBeenCalled();
    expect(one()).toBeEnabled();
  });

  it('offers no save to someone who may only read, or no longer edits', async () => {
    const { rerender } = await open(false);
    expect(screen.queryByTestId('panorama-save-view')).toBeNull();
    rerender(viewer());
    expect(one()).toBeInTheDocument();
  });
});

it('stays open without its saves once the person may no longer edit', async () => {
  const { rerender } = render(<EditRightProvider value>{viewer()}</EditRightProvider>);
  await waitFor(() => expect(h.create).toHaveBeenCalled());

  rerender(<EditRightProvider value={false}>{viewer(false)}</EditRightProvider>);

  expect(canvas()).toBeInTheDocument();
  expect(screen.queryByTestId('panorama-save-view')).toBeNull();
  expect(onClose).not.toHaveBeenCalled();
});

it('takes no save after its Space was hidden until the picture is there again', async () => {
  const { rerender } = render(<React.Activity mode='visible'>{viewer()}</React.Activity>);
  await waitFor(() => expect(h.create).toHaveBeenCalledOnce());
  act(() => h.options?.onReady());
  expect(one()).toBeEnabled();

  await act(async () => rerender(<React.Activity mode='hidden'>{viewer()}</React.Activity>));
  await act(async () => rerender(<React.Activity mode='visible'>{viewer()}</React.Activity>));
  await waitFor(() => expect(h.create).toHaveBeenCalledTimes(2));

  expect(one()).toBeDisabled();
  expect(screen.getByTestId('panorama-loading')).toBeInTheDocument();
  act(() => h.options?.onReady());
  expect(one()).toBeEnabled();
});

it('makes no drawing when it closed before its code came', async () => {
  const { unmount } = render(viewer());
  unmount();
  await act(async () => { await vi.dynamicImportSettled(); });
  expect(h.create).not.toHaveBeenCalled();
});

it('frees its drawing as it closes', async () => {
  const { unmount } = await open();
  unmount();
  expect(h.scene.dispose).toHaveBeenCalledOnce();
});
