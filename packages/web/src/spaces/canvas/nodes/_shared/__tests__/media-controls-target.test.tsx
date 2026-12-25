// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { MediaPlayer } from '@web/spaces/canvas/nodes/_shared/MediaPlayer';
import { RightToLeftRoot, sliderRuns, turnPageRightToLeft } from '@web/test-utils/right-to-left';

vi.mock('@breatic/shared', async (importOriginal) =>
  (await import('@web/test-utils/right-to-left')).withPageDirection(await importOriginal()));

afterEach(() => vi.restoreAllMocks());

describe('a document video controls target', () => {
  it('moves the same controls and media between targets and parks them while closed', () => {
    const first = document.createElement('div');
    const next = document.createElement('div');
    document.body.append(first, next);
    const { rerender, unmount } = render(<MediaPlayer modality='video' src='/clip.mp4' videoControls={{ destination: first, surface: 'popover' }} />);
    const media = screen.getByTestId('media-element');
    const controls = screen.getByTestId('controls');
    const seek = screen.getByTestId('seek');
    expect(first.contains(controls)).toBe(true);
    rerender(<MediaPlayer modality='video' src='/clip.mp4' videoControls={{ destination: next, surface: 'popover' }} />);
    expect(next.contains(controls)).toBe(true);
    expect(screen.getByTestId('seek')).toBe(seek);
    expect(screen.getByTestId('media-element')).toBe(media);
    rerender(<MediaPlayer modality='video' src='/clip.mp4' videoControls={{ destination: null, surface: 'popover' }} />);
    expect(controls.closest('[inert]')).not.toBeNull();
    expect(first.contains(controls)).toBe(false);
    expect(next.contains(controls)).toBe(false);
    unmount();
    first.remove(); next.remove();
  });

  it('reads the current seek geometry after a target changes width during a pointer gesture', () => {
    const target = document.createElement('div');
    document.body.appendChild(target);
    const activity = vi.fn();
    const { unmount } = render(<MediaPlayer modality='video' src='/clip.mp4' duration={100} videoControls={{ destination: target, surface: 'popover', onSeekingChange: activity }} />);
    const seek = screen.getByTestId('seek');
    const media = screen.getByTestId('media-element') as HTMLVideoElement;
    const rect = vi.spyOn(seek, 'getBoundingClientRect').mockReturnValue(new DOMRect(100, 0, 200, 24));
    fireEvent.pointerDown(seek, { pointerId: 3, clientX: 160, button: 0 });
    expect(media.currentTime).toBeCloseTo(30);
    rect.mockReturnValue(new DOMRect(40, 0, 80, 24));
    fireEvent.pointerMove(seek, { pointerId: 3, clientX: 100 });
    expect(media.currentTime).toBeCloseTo(75);
    fireEvent.pointerUp(seek, { pointerId: 3, clientX: 100 });
    expect(media.currentTime).toBeCloseTo(75);
    expect(activity.mock.calls.map(([active]) => active)).toEqual([true, false]);
    unmount(); target.remove();
  });

  // The controls leave the player's element for a target that runs with the
  // page, so the direction has to travel with the controls.
  it('seeks from the left in a target on a right-to-left page', () => {
    turnPageRightToLeft();
    // jsdom does not work out `direction` from `dir`, as a browser's own stylesheet does.
    const browser = document.createElement('style');
    browser.textContent = ':dir(rtl) { direction: rtl; }';
    const target = document.createElement('div');
    document.body.append(browser, target);
    render(<MediaPlayer modality='video' src='/clip.mp4' duration={100} videoControls={{ destination: target, surface: 'popover' }} />, { wrapper: RightToLeftRoot });
    expect(getComputedStyle(target).direction).toBe('rtl');
    const seek = screen.getByTestId('seek');
    vi.spyOn(seek, 'getBoundingClientRect').mockReturnValue(new DOMRect(100, 0, 200, 24));
    fireEvent.pointerDown(seek, { pointerId: 3, clientX: 160, button: 0 });
    fireEvent.pointerUp(seek, { pointerId: 3, clientX: 160 });
    expect({ ...sliderRuns(seek), time: screen.getByTestId<HTMLVideoElement>('media-element').currentTime }).toEqual({ dir: 'ltr', from: 'left', time: 30 });
  });

  it('restores the same focused seek after an intermediate parked transfer', () => {
    const first = document.createElement('div');
    const next = document.createElement('div');
    document.body.append(first, next);
    const { rerender, unmount } = render(<MediaPlayer modality='video' src='/clip.mp4' videoControls={{ destination: first, surface: 'video', preserveFocus: true }} />);
    const thumb = screen.getByRole('slider', { name: 'Seek' });
    thumb.focus();
    rerender(<MediaPlayer modality='video' src='/clip.mp4' videoControls={{ destination: null, surface: 'popover', preserveFocus: true }} />);
    rerender(<MediaPlayer modality='video' src='/clip.mp4' videoControls={{ destination: next, surface: 'popover', preserveFocus: true }} />);
    expect(screen.getByRole('slider', { name: 'Seek' })).toBe(thumb);
    expect(thumb).toHaveFocus();
    unmount(); first.remove(); next.remove();
  });

});
