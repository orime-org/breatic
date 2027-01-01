// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import * as React from 'react';

import {
  MediaPlayer,
  type MediaPlayerHandle,
} from '@web/spaces/canvas/nodes/_shared/MediaPlayer';
import { RightToLeftRoot, sliderRuns, turnPageRightToLeft } from '@web/test-utils/right-to-left';

const httpRequest = vi.hoisted(() => vi.fn());

vi.mock('@breatic/shared', async (importOriginal) => ({
  ...(await import('@web/test-utils/right-to-left')).withPageDirection(await importOriginal()),
  httpRequest,
}));

beforeAll(() => {
  HTMLMediaElement.prototype.play = vi.fn().mockResolvedValue(undefined);
  HTMLMediaElement.prototype.pause = vi.fn();
});

describe('MediaPlayer', () => {
  it('audio: decorative waveform + play + seek slider + volume; NO fullscreen', () => {
    render(<MediaPlayer modality='audio' src='/a.mp3' />);
    expect(screen.getByTestId('media-element').tagName).toBe('AUDIO');
    expect(screen.getByTestId('waveform')).toBeInTheDocument();
    expect(screen.getByTestId('play-toggle')).toBeInTheDocument();
    // seek now lives in the control row (the waveform is decorative, drag = move node)
    expect(screen.getByTestId('seek')).toBeInTheDocument();
    expect(screen.getByTestId('volume-button')).toBeInTheDocument();
  });

  // inner#2060: the waveform is the shape of the peaks file beside this audio.
  it('audio: the waveform draws the peaks of its own audio', async () => {
    const audio = 'https://resource-dev.breatic.cc/audio/2026-10-21/1792580000000_18f58aed-b802-4243-a8ea-02d377de9679.mp3';
    httpRequest.mockImplementation(async (url: string) =>
      url === `${audio}.peaks.json`
        ? new Response(JSON.stringify({ version: 1, peaks: [0, 255, 51] }), { status: 200 })
        : new Response('Not found', { status: 404 }));
    render(<MediaPlayer modality='audio' src={audio} />);
    await waitFor(() =>
      expect(screen.getAllByTestId('waveform-bar').map((bar) => bar.style.height)).toEqual([
        ...Array(16).fill('0%'), ...Array(16).fill('100%'), ...Array(16).fill('20%'),
      ]));
  });

  // inner#1844: full screen opens from the media's top-right corner, never from the bar.
  it('video: seek slider + volume button, NO fullscreen, NO waveform', () => {
    render(<MediaPlayer modality='video' src='/v.mp4' poster='/p.jpg' />);
    expect(screen.getByTestId('media-element').tagName).toBe('VIDEO');
    expect(screen.getByTestId('seek')).toBeInTheDocument();
    const buttons = within(screen.getByTestId('controls')).getAllByRole('button');
    expect(buttons.map((b) => b.getAttribute('data-testid'))).toEqual(['play-toggle', 'volume-button']);
    expect(screen.queryByTestId('waveform')).not.toBeInTheDocument();
  });

  // #1622: the preview variant (hover preview) drops volume so it can live
  // inside an auto-close HoverCard. INV-7.
  it('audio variant="preview": waveform + play + seek, NO volume', () => {
    render(<MediaPlayer modality='audio' src='/a.mp3' variant='preview' />);
    expect(screen.getByTestId('waveform')).toBeInTheDocument();
    expect(screen.getByTestId('play-toggle')).toBeInTheDocument();
    expect(screen.getByTestId('seek')).toBeInTheDocument();
    expect(screen.queryByTestId('volume-button')).not.toBeInTheDocument();
  });

  it('video variant="preview": play + seek, NO volume', () => {
    render(
      <MediaPlayer modality='video' src='/v.mp4' poster='/p.jpg' variant='preview' />,
    );
    expect(screen.getByTestId('media-element').tagName).toBe('VIDEO');
    expect(screen.getByTestId('play-toggle')).toBeInTheDocument();
    expect(screen.getByTestId('seek')).toBeInTheDocument();
    expect(screen.queryByTestId('volume-button')).not.toBeInTheDocument();
    expect(screen.getByTestId('time-current').className).not.toContain('hidden');
    expect(screen.getByTestId('time-total').className).not.toContain('hidden');
  });

  it('video variant="full": hides the times only below its 16rem container width', () => {
    render(<MediaPlayer modality='video' src='/v.mp4' poster='/p.jpg' />);
    for (const id of ['time-current', 'time-total']) {
      expect(screen.getByTestId(id).className).toContain('hidden');
      expect(screen.getByTestId(id).className).toContain('@min-[16rem]:inline');
    }
  });

  // #1772: pin the metadata-only preload as a contract. The HTML spec leaves
  // the missing-value default to the UA; explicit `metadata` guarantees the
  // duration display + video dimension badge work without downloading the
  // full media file for every node on canvas load.
  it('audio and video preload metadata only, never the full file (#1772)', () => {
    const { unmount } = render(<MediaPlayer modality='audio' src='/a.mp3' />);
    expect(screen.getByTestId('media-element').getAttribute('preload')).toBe(
      'metadata',
    );
    unmount();
    render(<MediaPlayer modality='video' src='/v.mp4' />);
    expect(screen.getByTestId('media-element').getAttribute('preload')).toBe(
      'metadata',
    );
  });

  it('clicking play calls the element play()', async () => {
    const user = userEvent.setup();
    render(<MediaPlayer modality='audio' src='/a.mp3' />);
    const el = screen.getByTestId('media-element') as HTMLAudioElement;
    await user.click(screen.getByTestId('play-toggle'));
    expect(el.play).toHaveBeenCalledTimes(1);
  });

  // Time runs left to right in every language. Outside the canvas (full
  // screen, a hover preview, the document body) nothing around the player says so.
  it.each(['audio', 'video'] as const)('%s: the progress bar starts at the left on a right-to-left page', (modality) => {
    turnPageRightToLeft();
    render(<MediaPlayer modality={modality} src='/clip' />, { wrapper: RightToLeftRoot });
    expect(sliderRuns(screen.getByTestId('seek'))).toEqual({ dir: 'ltr', from: 'left' });
  });

  // --- final layout (acceptance items 12-17) ---

  it('item 12: video controls overlay the video bottom (absolute); audio controls sit below (not absolute)', () => {
    const { unmount } = render(<MediaPlayer modality='video' src='/v.mp4' />);
    expect(screen.getByTestId('controls').className).toContain('absolute');
    unmount();
    render(<MediaPlayer modality='audio' src='/a.mp3' />);
    expect(screen.getByTestId('controls').className).not.toContain('absolute');
  });

  it('item 16: control bar carries `nodrag` so ReactFlow does not hijack slider drags', () => {
    const { unmount } = render(<MediaPlayer modality='video' src='/v.mp4' />);
    expect(screen.getByTestId('controls').className).toContain('nodrag');
    unmount();
    render(<MediaPlayer modality='audio' src='/a.mp3' />);
    expect(screen.getByTestId('controls').className).toContain('nodrag');
  });

  it('item 13: volume button opens a popover with the volume slider (not inline)', async () => {
    const user = userEvent.setup();
    render(<MediaPlayer modality='video' src='/v.mp4' />);
    // closed by default → no inline volume slider eating bar width
    expect(screen.queryByTestId('volume')).not.toBeInTheDocument();
    await user.click(screen.getByTestId('volume-button'));
    expect(screen.getByTestId('volume')).toBeInTheDocument();
  });

  it('item: seek is a div-based Radix slider (role=slider), not a native range input', () => {
    render(<MediaPlayer modality='video' src='/v.mp4' />);
    const seek = screen.getByTestId('seek');
    expect(seek.querySelector('input[type="range"]')).toBeNull();
    expect(seek.querySelector('[role="slider"]')).not.toBeNull();
  });

  it('volume percentage has a fixed-width centered box so the popover does not reflow between 2- and 3-digit values', async () => {
    const user = userEvent.setup();
    render(<MediaPlayer modality='video' src='/v.mp4' />);
    await user.click(screen.getByTestId('volume-button'));
    const pct = screen.getByTestId('volume-pct');
    // fixed-width box that fits the widest value ("100") so 2- vs 3-digit
    // values don't reflow the popover (kept tight — not over-wide).
    expect(pct.className).toContain('w-6');
    expect(pct.className).toContain('text-center');
  });

  // #1616: video surfaces its intrinsic pixel size via onDimensions so the
  // node can render a resolution badge; audio has no pixel size and must not.
  it('video: onLoadedMetadata reports the pixel dimensions via onDimensions (#1616)', () => {
    const onDimensions = vi.fn();
    render(
      <MediaPlayer modality='video' src='/v.mp4' onDimensions={onDimensions} />,
    );
    const v = screen.getByTestId('media-element');
    Object.defineProperty(v, 'videoWidth', { value: 640, configurable: true });
    Object.defineProperty(v, 'videoHeight', { value: 480, configurable: true });
    fireEvent.loadedMetadata(v);
    expect(onDimensions).toHaveBeenCalledWith({ width: 640, height: 480 });
  });

  it('audio: never reports dimensions (no pixel size) (#1616)', () => {
    const onDimensions = vi.fn();
    render(
      <MediaPlayer modality='audio' src='/a.mp3' onDimensions={onDimensions} />,
    );
    fireEvent.loadedMetadata(screen.getByTestId('media-element'));
    expect(onDimensions).not.toHaveBeenCalled();
  });
});

// A video's poster is its cover, and the cover has a preview (at most 576 wide) beside
// it (inner#1320).
describe('MediaPlayer poster', () => {
  const COVER =
    'https://resource-dev.breatic.cc/video/2026-09-30/1_18f58aed-b802-4243-a8ea-02d377de9679_cover.png';

  it('shows the cover preview as the poster', () => {
    render(<MediaPlayer modality='video' src='/v.mp4' poster={COVER} />);

    expect(screen.getByTestId('media-element').getAttribute('poster')).toBe(
      `${COVER}.preview.webp`,
    );
  });
});

// inner#1472: zoomed past the cover preview, the stretched preview is not shown
// while the original cover loads.
describe('MediaPlayer zoomed past its cover preview', () => {
  const COVER =
    'https://resource-dev.breatic.cc/video/2026-09-30/2_18f58aed-b802-4243-a8ea-02d377de9679_cover.png';
  const SIZE = { width: 1920, height: 1080 } as const;
  let probes: { src: string; onload: (() => void) | null; onerror: (() => void) | null }[] = [];

  beforeEach(() => {
    probes = [];
    vi.stubGlobal(
      'Image',
      class {
        src = '';
        onload: (() => void) | null = null;
        onerror: (() => void) | null = null;
        naturalWidth = 0;
        constructor() {
          probes.push(this);
        }
      },
    );
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  /**
   * Settles the off-screen load of one address.
   * @param src - The address.
   * @param ok - Whether it loaded.
   */
  function settle(src: string, ok: boolean): void {
    act(() => {
      for (const probe of probes.filter((p) => p.src === src)) (ok ? probe.onload : probe.onerror)?.();
    });
  }

  /**
   * The player, zoomed past its cover or not.
   * @param fullPoster - Whether the canvas is past the preview.
   * @returns The element.
   */
  function player(fullPoster: boolean): React.JSX.Element {
    return <MediaPlayer modality='video' src='/v.mp4' poster={COVER} size={SIZE} fullPoster={fullPoster} />;
  }

  it('hides the video under the skeleton until the original cover loads', () => {
    const { rerender } = render(player(false));
    fireEvent.loadedData(screen.getByTestId('media-element'));
    expect(screen.queryByTestId('media-skeleton')).toBeNull();

    rerender(player(true));
    expect(screen.getByTestId('media-skeleton')).toBeInTheDocument();
    expect(screen.getByTestId('media-element')).toHaveClass('opacity-0');

    settle(COVER, true);
    expect(screen.queryByTestId('media-skeleton')).toBeNull();
    expect(screen.getByTestId('media-element')).not.toHaveClass('opacity-0');
    expect(screen.getByTestId('media-element').getAttribute('poster')).toBe(COVER);
  });

  it('goes back to the cover preview when the original cover fails', () => {
    const { rerender } = render(player(false));
    fireEvent.loadedData(screen.getByTestId('media-element'));
    rerender(player(true));

    settle(COVER, false);

    expect(screen.queryByTestId('media-skeleton')).toBeNull();
    expect(screen.getByTestId('media-element')).not.toHaveClass('opacity-0');
    expect(screen.getByTestId('media-element').getAttribute('poster')).toBe(`${COVER}.preview.webp`);
  });

  it('leaves a video that has started playing alone, its cover being gone', () => {
    const { rerender } = render(player(false));
    const video = screen.getByTestId('media-element');
    fireEvent.loadedData(video);
    fireEvent.play(video);

    rerender(player(true));

    expect(screen.queryByTestId('media-skeleton')).toBeNull();
    expect(screen.getByTestId('media-element')).not.toHaveClass('opacity-0');
  });
});

// inner#1320: a video node with a known size reserves its box before the
// poster arrives and covers it with the skeleton, as an image node does.
describe('MediaPlayer video with a known size', () => {
  it('reserves the box from the size and shows the skeleton', () => {
    render(<MediaPlayer modality='video' src='/v.mp4' poster='/p.jpg' size={{ width: 1080, height: 3840 }} />);
    const video = screen.getByTestId('media-element');

    expect(video.getAttribute('width')).toBe('1080');
    expect(video.getAttribute('height')).toBe('3840');
    expect(video).toHaveClass('h-auto');
    expect(screen.getByTestId('media-skeleton')).toBeInTheDocument();
    // inner#1472: a half-loaded poster does not show through the skeleton.
    expect(video).toHaveClass('opacity-0');
  });

  it('drops the skeleton once the video has its first frame', () => {
    render(<MediaPlayer modality='video' src='/v.mp4' poster='/p.jpg' size={{ width: 1080, height: 3840 }} />);

    fireEvent.loadedData(screen.getByTestId('media-element'));

    expect(screen.queryByTestId('media-skeleton')).toBeNull();
    expect(screen.getByTestId('media-element')).not.toHaveClass('opacity-0');
  });

  it('reserves nothing and shows no skeleton without a size', () => {
    render(<MediaPlayer modality='video' src='/v.mp4' poster='/p.jpg' variant='preview' />);

    expect(screen.getByTestId('media-element').getAttribute('width')).toBeNull();
    expect(screen.queryByTestId('media-skeleton')).toBeNull();
  });
});

// inner#1844: the full-screen player takes over where the source player was,
// and hands its state back when it closes.
describe('MediaPlayer start and handle', () => {
  beforeEach(() => {
    vi.mocked(HTMLMediaElement.prototype.play).mockClear();
  });

  it('writes the start time, mute and volume at mount, before any metadata', () => {
    render(
      <MediaPlayer
        modality='video'
        src='/v.mp4'
        start={{ time: 12, playing: false, muted: true, volume: 0.4 }}
      />,
    );
    const el = screen.getByTestId('media-element') as HTMLVideoElement;
    expect(el.currentTime).toBe(12);
    expect(el.muted).toBe(true);
    expect(el.volume).toBe(0.4);
    expect(el.play).not.toHaveBeenCalled();
  });

  it('starts playing during mount when the source was playing', () => {
    render(
      <MediaPlayer
        modality='video'
        src='/v.mp4'
        start={{ time: 3, playing: true, muted: false, volume: 1 }}
      />,
    );
    // No loadedmetadata fired: play() rides on the commit of the click.
    expect(HTMLMediaElement.prototype.play).toHaveBeenCalledTimes(1);
  });

  it('read() reports time, playing, mute and volume', () => {
    const handle = React.createRef<MediaPlayerHandle>();
    render(<MediaPlayer ref={handle} modality='video' src='/v.mp4' />);
    const el = screen.getByTestId('media-element') as HTMLVideoElement;
    el.currentTime = 7;
    el.muted = true;
    el.volume = 0.5;
    Object.defineProperty(el, 'paused', { value: false, configurable: true });
    expect(handle.current?.read()).toEqual({ time: 7, playing: true, muted: true, volume: 0.5 });
  });

  it('pause() pauses the element', () => {
    const handle = React.createRef<MediaPlayerHandle>();
    render(<MediaPlayer ref={handle} modality='video' src='/v.mp4' />);
    const el = screen.getByTestId('media-element') as HTMLVideoElement;
    vi.mocked(el.pause).mockClear();
    handle.current?.pause();
    expect(el.pause).toHaveBeenCalledTimes(1);
  });

  it('apply() seeks and sets mute and volume without playing', () => {
    const handle = React.createRef<MediaPlayerHandle>();
    render(<MediaPlayer ref={handle} modality='video' src='/v.mp4' />);
    const el = screen.getByTestId('media-element') as HTMLVideoElement;
    act(() => handle.current?.apply({ time: 9, playing: true, muted: true, volume: 0.2 }));
    expect(el.currentTime).toBe(9);
    expect(el.muted).toBe(true);
    expect(el.volume).toBe(0.2);
    expect(el.play).not.toHaveBeenCalled();
  });
});
