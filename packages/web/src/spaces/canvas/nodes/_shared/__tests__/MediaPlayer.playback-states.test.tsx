// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * inner#2222 design 4.1.1: the player is the one owner of playback. Every cell below is a row and column of its element
 * table: where the element goes, what the pending handoff holds, and what the player pushes to its host.
 */
import * as React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MediaPlayer, type MediaPlaybackState, type MediaPlayerHandle } from '../MediaPlayer';
import type { VideoPresentationSource, VideoRendererCallbacks, VideoRendererLeaving } from '../../../video-presentation/types';
import { readElementState } from '../../../video-presentation/create-video-renderer';
import type * as RendererModule from '../../../video-presentation/create-video-renderer';
import { PRESENTED, presentedBundle, presentedDisplay } from '@web/test-utils/video-presentation';

interface Session { element: HTMLVideoElement; surface: HTMLCanvasElement; callbacks: VideoRendererCallbacks; dispose: ReturnType<typeof vi.fn>; played: ReturnType<typeof vi.fn>; seeks: number[] }
const driver = vi.hoisted(() => ({ sessions: [] as Session[] }));
vi.mock('@web/spaces/canvas/video-presentation/create-video-renderer', async (importOriginal) => ({
  ...(await importOriginal<typeof RendererModule>()),
  createVideoRenderer: vi.fn((host: HTMLElement, _source: VideoPresentationSource, callbacks: VideoRendererCallbacks) => {
    const element = document.createElement('video');
    const surface = document.createElement('canvas');
    // An element that keeps the time and paused state it is given, as a real one does.
    let time = 0;
    let paused = true;
    const seeks: number[] = [];
    Object.defineProperties(element, {
      currentTime: { get: () => time, set: (value: number) => { time = value; seeks.push(value); } },
      paused: { get: () => paused },
      videoWidth: { value: 160 }, videoHeight: { value: 240 },
    });
    const played = vi.fn(() => { paused = false; return Promise.resolve(); });
    element.play = played;
    element.pause = () => { paused = true; };
    host.append(surface);
    const dispose = vi.fn(() => { paused = true; surface.remove(); });
    driver.sessions.push({ element, surface, callbacks, dispose, played, seeks });
    return { dispose };
  }),
}));

const packed = { storageKey: 'packed.mp4', url: 'https://assets.example.test/packed.mp4', etag: '"packed"', size: 8192, sha256: '9'.repeat(64), contentType: 'video/mp4' };
const SRC = 'https://assets.example.test/canonical.webm';
/**
 * An alpha-packed source of one version.
 * @param versionId - The selected version.
 * @returns The source.
 */
function alphaSource(versionId: string = PRESENTED.versionId): VideoPresentationSource {
  return { canonicalURL: SRC, sourceFingerprint: PRESENTED.fingerprint, presentation: presentedBundle(SRC, { sourceFingerprint: PRESENTED.fingerprint, versionId,
    display: presentedDisplay(160, 240, 250),
    playback: { kind: 'alpha-packed', carrier: packed, manifest: { ...packed, storageKey: 'manifest.json', url: 'https://assets.example.test/manifest.json', contentType: 'application/json' } } }),
  manifest: { schemaVersion: 1, packed, packedWidth: 324, packedHeight: 240, colorRect: { x: 0, y: 0, width: 160, height: 240 }, alphaRect: { x: 164, y: 0, width: 160, height: 240 } } };
}

/**
 * Binds a session that has drawn the frame at `time`, playing or not.
 * @param session - The renderer.
 * @param time - The drawn frame's media time.
 * @param playing - Whether it plays.
 */
function bindAt(session: Session, time: number, playing: boolean): void {
  act(() => session.callbacks.ready(session.element, session.surface));
  act(() => {
    session.element.currentTime = time + 0.02;
    session.callbacks.frame(time, session.callbacks.getSeekEpoch());
    if (playing) void session.element.play();
  });
}

/**
 * What the renderer reads off its element before clearing it, then the clearing it does (pause, load).
 * @param session - The renderer.
 * @returns The leaving facts.
 */
function clear(session: Session): VideoRendererLeaving {
  const leaving = readElementState(session.element);
  session.element.pause();
  session.element.currentTime = 0;
  return leaving;
}

let pushed: MediaPlaybackState[];
const onPlayback = (state: MediaPlaybackState): void => { pushed.push(state); };

beforeEach(() => { driver.sessions = []; pushed = []; });
afterEach(() => { vi.restoreAllMocks(); });

describe('the player table: leaving a bound element', () => {
  it('bound x eviction rests the player; on wake the next element starts at the drawn frame, paused', () => {
    render(<MediaPlayer modality='video' src={SRC} videoSource={alphaSource()} onPlayback={onPlayback} />);
    const first = driver.sessions[0]!;
    bindAt(first, 2.5, true);
    act(() => first.callbacks.evicted?.(clear(first)));
    expect(pushed.at(-1)).toMatchObject({ time: 2.5, playing: false });
    fireEvent.pointerEnter(screen.getByTestId('media-player'));
    const next = driver.sessions[1]!;
    act(() => next.callbacks.ready(next.element, next.surface));
    expect(next.seeks.at(-1)).toBe(2.5);
    expect(next.played).not.toHaveBeenCalled();
  });

  it('bound x context loss keeps playing; on restore the next element plays on from the drawn frame', () => {
    render(<MediaPlayer modality='video' src={SRC} videoSource={alphaSource()} onPlayback={onPlayback} />);
    const first = driver.sessions[0]!;
    bindAt(first, 3, true);
    act(() => first.callbacks.contextLost(clear(first)));
    expect(pushed.at(-1)).toMatchObject({ time: 3, playing: true });
    act(() => first.callbacks.contextRestored());
    const next = driver.sessions[1]!;
    act(() => next.callbacks.ready(next.element, next.surface));
    expect(next.seeks.at(-1)).toBe(3);
    expect(next.played).toHaveBeenCalled();
  });

  it('bound x eviction or context loss never pushes the cleared element', () => {
    render(<MediaPlayer modality='video' src={SRC} videoSource={alphaSource()} onPlayback={onPlayback} />);
    const first = driver.sessions[0]!;
    bindAt(first, 3, true);
    let from = pushed.length;
    act(() => first.callbacks.contextLost(clear(first)));
    expect(pushed.slice(from).map((state) => [state.time, state.playing])).toEqual(expect.not.arrayContaining([[0, false]]));
    expect(pushed.at(-1)).toMatchObject({ time: 3, playing: true });
    act(() => first.callbacks.contextRestored());
    const next = driver.sessions[1]!;
    bindAt(next, 4, false);
    from = pushed.length;
    act(() => next.callbacks.evicted?.(clear(next)));
    expect(pushed.slice(from).map((state) => state.time)).not.toContain(0);
    expect(pushed.at(-1)).toMatchObject({ time: 4, playing: false, clock: { element: null } });
  });

  it('bound x context loss: a command sent as the element goes reaches the next element', () => {
    const handle = React.createRef<MediaPlayerHandle>();
    let armed = false;
    const seekOnNews = (state: MediaPlaybackState): void => {
      onPlayback(state);
      if (!armed) return;
      armed = false;
      handle.current!.seek(9);
    };
    render(<MediaPlayer ref={handle} modality='video' src={SRC} videoSource={alphaSource()} onPlayback={seekOnNews} />);
    const first = driver.sessions[0]!;
    bindAt(first, 3, true);
    armed = true;
    act(() => first.callbacks.contextLost(clear(first)));
    expect(armed).toBe(false);
    expect(pushed.at(-1)).toMatchObject({ time: 9, playing: true });
    act(() => first.callbacks.contextRestored());
    const next = driver.sessions[1]!;
    act(() => next.callbacks.ready(next.element, next.surface));
    expect(next.seeks.at(-1)).toBe(9);
    expect(next.played).toHaveBeenCalled();
  });

  it('bound x context loss: a command sent before the player renders again reaches the next element', () => {
    const handle = React.createRef<MediaPlayerHandle>();
    render(<MediaPlayer ref={handle} modality='video' src={SRC} videoSource={alphaSource()} onPlayback={onPlayback} />);
    const first = driver.sessions[0]!;
    bindAt(first, 3, true);
    act(() => {
      first.callbacks.contextLost(clear(first));
      handle.current!.seek(9);
    });
    act(() => first.callbacks.contextRestored());
    const next = driver.sessions[1]!;
    act(() => next.callbacks.ready(next.element, next.surface));
    expect(next.seeks.at(-1)).toBe(9);
  });

  it('bound x version change keeps the place and playing for the new version of the same file', () => {
    const view = render(<MediaPlayer modality='video' src={SRC} videoSource={alphaSource()} onPlayback={onPlayback} />);
    const first = driver.sessions[0]!;
    bindAt(first, 4, true);
    view.rerender(<MediaPlayer modality='video' src={SRC} videoSource={alphaSource('b'.repeat(64))} onPlayback={onPlayback} />);
    const next = driver.sessions[1]!;
    act(() => next.callbacks.ready(next.element, next.surface));
    expect(next.seeks.at(-1)).toBe(4);
    expect(next.played).toHaveBeenCalled();
  });

  it('bound x source gone pushes the original as it enters, never 0 and paused in between', () => {
    const view = render(<MediaPlayer modality='video' src={SRC} videoSource={alphaSource()} onPlayback={onPlayback} />);
    const first = driver.sessions[0]!;
    bindAt(first, 4, true);
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(function (this: HTMLMediaElement) {
      Object.defineProperty(this, 'paused', { value: false, configurable: true });
      return Promise.resolve();
    });
    const from = pushed.length;
    view.rerender(<MediaPlayer modality='video' src={SRC} videoSource={null} onPlayback={onPlayback} />);
    const after = pushed.slice(from);
    expect(after.length).toBeGreaterThan(0);
    expect(after.every((state) => state.clock.element !== null && state.playing)).toBe(true);
  });

  it('bound x read gives the drawn frame, the same time the push gives', () => {
    const handle = React.createRef<MediaPlayerHandle>();
    render(<MediaPlayer ref={handle} modality='video' src={SRC} videoSource={alphaSource()} onPlayback={onPlayback} />);
    bindAt(driver.sessions[0]!, 2.5, false);
    expect(handle.current!.read().time).toBe(2.5);
  });

  it('bound x source gone puts the original at the drawn frame, still playing', () => {
    const view = render(<MediaPlayer modality='video' src={SRC} videoSource={alphaSource()} onPlayback={onPlayback} />);
    const first = driver.sessions[0]!;
    bindAt(first, 1.5, true);
    const seek = vi.spyOn(HTMLMediaElement.prototype, 'currentTime', 'set');
    const play = vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
    view.rerender(<MediaPlayer modality='video' src={SRC} videoSource={null} onPlayback={onPlayback} />);
    const original = view.container.querySelector<HTMLVideoElement>(`video[src="${SRC}"]`)!;
    expect(seek.mock.contexts.includes(original) && seek.mock.calls.some(([time]) => time === 1.5)).toBe(true);
    expect(play.mock.contexts).toContain(original);
  });
});

describe('the player table: a renderer still loading or lost', () => {
  it('loading x eviction rests with playing set to no, so a wake does not start playing', () => {
    render(<MediaPlayer modality='video' src={SRC} videoSource={alphaSource()} start={{ time: 2, playing: true, muted: false, volume: 1 }} onPlayback={onPlayback} />);
    const first = driver.sessions[0]!;
    act(() => first.callbacks.evicted?.({ time: 0, playing: false, volume: 1, muted: false }));
    fireEvent.pointerEnter(screen.getByTestId('media-player'));
    const next = driver.sessions[1]!;
    act(() => next.callbacks.ready(next.element, next.surface));
    expect(next.seeks.at(-1)).toBe(2);
    expect(next.played).not.toHaveBeenCalled();
  });

  it('loading x render failure holds playing as no, so a later element does not start by itself', () => {
    const handle = React.createRef<MediaPlayerHandle>();
    const view = render(<MediaPlayer ref={handle} modality='video' src={SRC} videoSource={alphaSource()} onPlayback={onPlayback} />);
    act(() => handle.current!.play());
    const first = driver.sessions[0]!;
    act(() => first.callbacks.error('media-load-failed'));
    expect(pushed.at(-1)).toMatchObject({ playing: false });
    view.rerender(<MediaPlayer ref={handle} modality='video' src={SRC} videoSource={alphaSource('d'.repeat(64))} onPlayback={onPlayback} />);
    const next = driver.sessions[1]!;
    act(() => next.callbacks.ready(next.element, next.surface));
    expect(next.played).not.toHaveBeenCalled();
  });

  it('loading x source gone hands the place a mount started with to the original', () => {
    const start = { time: 20, playing: false, muted: true, volume: 0.5 };
    const seek = vi.spyOn(HTMLMediaElement.prototype, 'currentTime', 'set');
    const view = render(<MediaPlayer modality='video' src={SRC} videoSource={alphaSource()} start={start} onPlayback={onPlayback} />);
    view.rerender(<MediaPlayer modality='video' src={SRC} videoSource={null} start={start} onPlayback={onPlayback} />);
    const original = view.container.querySelector<HTMLVideoElement>(`video[src="${SRC}"]`)!;
    expect(seek.mock.contexts.includes(original) && seek.mock.calls.some(([time]) => time === 20)).toBe(true);
    expect(original.muted).toBe(true);
  });

  it('lost x eviction still rests the player, so pointing at it rebuilds a renderer', () => {
    render(<MediaPlayer modality='video' src={SRC} videoSource={alphaSource()} onPlayback={onPlayback} />);
    const first = driver.sessions[0]!;
    bindAt(first, 1, false);
    act(() => first.callbacks.contextLost(clear(first)));
    act(() => first.callbacks.evicted?.({ time: 0, playing: false, volume: 1, muted: false }));
    fireEvent.pointerEnter(screen.getByTestId('media-player'));
    expect(driver.sessions).toHaveLength(2);
  });
});

describe('the player table: commands from the host', () => {
  it('asleep x play wakes the player, and the next element plays from the place it holds', () => {
    const handle = React.createRef<MediaPlayerHandle>();
    render(<MediaPlayer ref={handle} modality='video' src={SRC} videoSource={alphaSource()} onPlayback={onPlayback} />);
    const first = driver.sessions[0]!;
    bindAt(first, 5, false);
    act(() => first.callbacks.evicted?.(clear(first)));
    act(() => handle.current!.play());
    const next = driver.sessions[1]!;
    act(() => next.callbacks.ready(next.element, next.surface));
    expect(next.seeks.at(-1)).toBe(5);
    expect(next.played).toHaveBeenCalled();
  });

  it('loading x play is held and played by the element that binds', () => {
    const handle = React.createRef<MediaPlayerHandle>();
    render(<MediaPlayer ref={handle} modality='video' src={SRC} videoSource={alphaSource()} onPlayback={onPlayback} />);
    act(() => handle.current!.play());
    expect(pushed.at(-1)).toMatchObject({ playing: true });
    const first = driver.sessions[0]!;
    act(() => first.callbacks.ready(first.element, first.surface));
    expect(first.played).toHaveBeenCalled();
  });

  it('failed x play is not held: no element will come to carry it out', () => {
    const handle = React.createRef<MediaPlayerHandle>();
    render(<MediaPlayer ref={handle} modality='video' src={SRC} videoSource={alphaSource()} onPlayback={onPlayback} />);
    act(() => driver.sessions[0]!.callbacks.error('media-load-failed'));
    act(() => handle.current!.play());
    expect(pushed.at(-1)).toMatchObject({ playing: false });
  });

  it('inactive x play is not held', () => {
    const handle = React.createRef<MediaPlayerHandle>();
    render(<MediaPlayer ref={handle} modality='video' src={SRC} videoSource={alphaSource()} active={false} onPlayback={onPlayback} />);
    act(() => handle.current!.play());
    expect(pushed.at(-1)).toMatchObject({ playing: false });
  });

  it('a seek with no element is pushed at once and taken by the next element', () => {
    const handle = React.createRef<MediaPlayerHandle>();
    render(<MediaPlayer ref={handle} modality='video' src={SRC} videoSource={alphaSource()} onPlayback={onPlayback} />);
    act(() => handle.current!.seek(6));
    expect(pushed.at(-1)).toMatchObject({ time: 6, playing: false });
    const first = driver.sessions[0]!;
    act(() => first.callbacks.ready(first.element, first.surface));
    expect(first.seeks.at(-1)).toBe(6);
  });

  it('a pause with no element takes back a held play, so the next element stays still', () => {
    const handle = React.createRef<MediaPlayerHandle>();
    render(<MediaPlayer ref={handle} modality='video' src={SRC} videoSource={alphaSource()} onPlayback={onPlayback} />);
    act(() => handle.current!.play());
    act(() => handle.current!.pause());
    expect(pushed.at(-1)).toMatchObject({ playing: false });
    const first = driver.sessions[0]!;
    act(() => first.callbacks.ready(first.element, first.surface));
    expect(first.played).not.toHaveBeenCalled();
  });

  it('an element entering is pushed as it stands, never as the element before it', () => {
    const handle = React.createRef<MediaPlayerHandle>();
    render(<MediaPlayer ref={handle} modality='video' src={SRC} videoSource={alphaSource()} onPlayback={onPlayback} />);
    act(() => handle.current!.seek(7));
    const from = pushed.length;
    const first = driver.sessions[0]!;
    act(() => first.callbacks.ready(first.element, first.surface));
    expect(pushed.slice(from).map((state) => state.time)).not.toContain(0);
  });
});

describe('the player table: frames and the clock', () => {
  it('a frame drawn while playing is followed through the clock, not pushed, and one element keeps one clock', () => {
    render(<MediaPlayer modality='video' src={SRC} videoSource={alphaSource()} onPlayback={onPlayback} />);
    const first = driver.sessions[0]!;
    bindAt(first, 1, true);
    const count = pushed.length;
    const clock = pushed.at(-1)!.clock;
    act(() => {
      first.callbacks.frame(1.1, first.callbacks.getSeekEpoch());
      first.callbacks.frame(1.2, first.callbacks.getSeekEpoch());
    });
    expect(pushed).toHaveLength(count);
    act(() => { first.element.pause(); first.element.dispatchEvent(new Event('pause')); });
    expect(pushed.length).toBeGreaterThan(count);
    expect(pushed.at(-1)!.clock).toBe(clock);
  });

  it('a frame drawn while paused pushes its time', () => {
    render(<MediaPlayer modality='video' src={SRC} videoSource={alphaSource()} onPlayback={onPlayback} />);
    const first = driver.sessions[0]!;
    bindAt(first, 1, false);
    act(() => first.callbacks.frame(3, first.callbacks.getSeekEpoch()));
    expect(pushed.at(-1)).toMatchObject({ time: 3 });
  });
});

describe('the player table: a file change', () => {
  it('starts the new file at 0 and keeps the sound', () => {
    const handle = React.createRef<MediaPlayerHandle>();
    const view = render(<MediaPlayer ref={handle} modality='video' src={SRC} videoSource={alphaSource()} onPlayback={onPlayback} />);
    const first = driver.sessions[0]!;
    bindAt(first, 7, false);
    act(() => handle.current!.setVolume(0.4));
    const other = 'https://assets.example.test/other.webm';
    view.rerender(<MediaPlayer ref={handle} modality='video' src={other} videoSource={{ ...alphaSource('c'.repeat(64)), canonicalURL: other }} onPlayback={onPlayback} />);
    const next = driver.sessions[1]!;
    act(() => next.callbacks.ready(next.element, next.surface));
    expect(next.seeks.at(-1) ?? 0).toBe(0);
    expect(next.element.volume).toBe(0.4);
  });

  it('empties the place on a file change, so coming back to the first file starts it at 0', () => {
    const view = render(<MediaPlayer modality='video' src={SRC} videoSource={alphaSource()} onPlayback={onPlayback} />);
    const first = driver.sessions[0]!;
    bindAt(first, 5, false);
    act(() => first.callbacks.evicted?.(clear(first)));
    const other = 'https://assets.example.test/other.webm';
    view.rerender(<MediaPlayer modality='video' src={other} videoSource={{ ...alphaSource('c'.repeat(64)), canonicalURL: other }} onPlayback={onPlayback} />);
    const shown = driver.sessions[1]!;
    act(() => shown.callbacks.ready(shown.element, shown.surface));
    expect(shown.seeks.at(-1) ?? 0).toBe(0);
    view.rerender(<MediaPlayer modality='video' src={SRC} videoSource={alphaSource()} onPlayback={onPlayback} />);
    fireEvent.pointerEnter(screen.getByTestId('media-player'));
    const back = driver.sessions.at(-1)!;
    act(() => back.callbacks.ready(back.element, back.surface));
    expect(back.seeks.at(-1) ?? 0).toBe(0);
  });
});
