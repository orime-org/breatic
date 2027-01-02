// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Paints a video's frames through the adjust over its player while the panel
 * is open (inner#1615): every frame the player draws, in that draw's own
 * task, and the frame it rests on again as the sliders and the zoom move.
 * Whatever keeps a frame from being painted leaves the video itself showing.
 */

import type { AdjustValue } from '@breatic/shared';

import {
  drawHeldFrame,
  holdVideoFrame,
  releasePreviewBackend,
  type AdjustRuntime,
  type AdjustVideo,
  type PreviewFrame,
} from '@web/spaces/canvas/mini-tool/adjust-export';
import { reportMiniToolFailure } from '@web/spaces/canvas/mini-tool/report-failure';
import type { MediaSurfaceBinding, VideoPresentationSource } from '@web/spaces/canvas/video-presentation/types';

/** How long playback is watched before it is judged to keep up, in milliseconds. */
const PACE_WINDOW_MS = 1000;
/** The share of a window's frames that must be painted: hls.js steps down past 20% dropped (`fpsDroppedMonitoringThreshold`). */
const PACE_FLOOR = 0.8;
/** The most frames a second a preview is held to. */
const PACE_MAX_FPS = 60;
/** Keeping up takes the preview's short side no further down than this. */
const MIN_SHORT_SIDE = 270;

/** A size in pixels. */
interface Size {
  width: number;
  height: number;
}

/** What one preview paints with and onto. */
export interface VideoAdjustPreviewOptions {
  runtime: AdjustRuntime;
  source: VideoPresentationSource;
  binding: MediaSurfaceBinding;
  /** The box the player shows the video in. */
  box: HTMLElement;
  target: HTMLCanvasElement;
  /** Told the source pixels the target spans when it is to be shown or they change, and null when the video itself is. */
  onShown: (frame: Size | null) => void;
}

/** One player's preview. */
export interface VideoAdjustPreview {
  /** Take the sliders and the canvas zoom as they stand. */
  set: (value: AdjustValue, zoom: number) => void;
  dispose: () => void;
}

/**
 * Start painting over one player.
 * @param options - What it paints with and onto.
 * @returns The preview.
 * @throws {never} A draw that fails leaves the video showing.
 */
export function createVideoAdjustPreview(options: VideoAdjustPreviewOptions): VideoAdjustPreview {
  const { runtime, source, binding, box, target, onShown } = options;
  const { element, surface } = binding;
  const { adjustFilters, adjustMatrixOf, grainSeedOf } = runtime[1];
  const { display, plan, playback } = source.presentation;
  const fps = display.fps.numerator / display.fps.denominator;
  const video: AdjustVideo = {
    size: { width: display.width, height: display.height },
    kind: {
      // An HDR video's playback file, and its export, are toned down to BT.709.
      matrix: plan.color.toneMap === 'none' ? adjustMatrixOf(plan.color.matrix) : 'bt709',
      softAlpha: playback.kind === 'alpha-packed',
    },
  };
  const held = document.createElement('canvas');
  /** The frame on the copy; null when the copy is not the frame on screen. */
  let taken: { preview: PreviewFrame; seed: number } | null = null;
  /** The sliders, null while they change nothing. */
  let value: AdjustValue | null = null;
  let zoom = 1;
  let shown: Size | null = null;
  let failed = false;
  let reported = false;
  /** How many times the preview is halved to keep up with playback. */
  let halvings = 0;
  let pace: { at: number; from: number; frames: number } | null = null;
  let pending: number | null = null;

  /**
   * Show the preview or the video itself.
   * @param frame - The source pixels the target spans, or null for the video.
   * @throws {never} Never.
   */
  function show(frame: Size | null): void {
    if (frame?.width === shown?.width && frame?.height === shown?.height) return;
    shown = frame;
    onShown(frame);
  }

  /**
   * Copy the frame the surface shows, at the pixels the node takes on screen and no more than the playback file has.
   * @param mediaTime - The frame's time.
   * @throws {Error} When there is no WebGL to filter it with.
   */
  function take(mediaTime: number): void {
    // The playback file of an odd-sized video is padded to even sides; a transparent one is drawn at the size it is shown.
    const own = playback.kind === 'native' ? playback.displayRect ?? { width: element.videoWidth, height: element.videoHeight } : video.size;
    const most = source.manifest?.colorRect.width ?? own.width;
    const onScreen = Math.max(1, Math.min(box.clientWidth * zoom * (window.devicePixelRatio || 1), most));
    const least = (MIN_SHORT_SIDE * display.width) / Math.min(display.width, display.height);
    const width = Math.min(onScreen, Math.max(onScreen / 2 ** halvings, least));
    const asked = { width, height: (width * display.height) / display.width };
    taken = { preview: holdVideoFrame(runtime, surface, own, video.size, asked, held), seed: grainSeedOf(Math.round(mediaTime * fps)) };
  }

  /**
   * Paint what is on the copy, newly taken when asked for.
   * @param mediaTime - The time of the frame to take first, or null to paint the copy as it is.
   * @throws {never} A failure leaves the video showing until something changes.
   */
  function paint(mediaTime: number | null): void {
    if (value === null) return;
    try {
      if (mediaTime !== null) take(mediaTime);
      if (taken === null) return;
      drawHeldFrame(runtime, held, video, taken.preview, value, taken.seed, target);
      show(taken.preview.frame);
    } catch (err) {
      // Not tried again at every frame: each try may make a WebGL context, and a page has few.
      failed = true;
      // Once a preview: every move of a slider tries again.
      if (!reported) reportMiniToolFailure(err, 'video.adjust', 'preview');
      reported = true;
      show(null);
    }
  }

  /**
   * Paint the frame the player rests on, in the next animation frame; a playing one's next frame brings its own.
   * @throws {never} Never.
   */
  function repaint(): void {
    failed = false;
    pending ??= requestAnimationFrame(() => {
      pending = null;
      if (!element.paused || value === null) return;
      if (taken !== null) paint(null);
      else if (binding.repaint()) paint(binding.getPresentedFrame()?.mediaTime ?? element.currentTime);
    });
  }

  /**
   * Halve the preview when playback leaves it behind.
   * @param mediaTime - The time of the frame just painted.
   * @throws {never} Never.
   */
  function keepPace(mediaTime: number): void {
    const now = performance.now();
    if (pace === null) {
      pace = { at: now, from: mediaTime, frames: 0 };
      return;
    }
    pace.frames++;
    if (now - pace.at < PACE_WINDOW_MS) return;
    const due = (mediaTime - pace.from) * Math.min(fps, PACE_MAX_FPS);
    const size = taken?.preview.size;
    if (pace.frames < PACE_FLOOR * due && size !== undefined && Math.min(size.width, size.height) / 2 >= MIN_SHORT_SIDE) halvings++;
    pace = null;
  }

  /**
   * Paint a frame the player has just drawn, while its pixels are there to read.
   * @param mediaTime - The frame's time.
   * @throws {never} Never.
   */
  function drawn(mediaTime: number): void {
    taken = null;
    if (failed || value === null) {
      // A frame the preview leaves to the video is not one it fell behind on.
      pace = null;
      return;
    }
    paint(mediaTime);
    if (!element.paused) keepPace(mediaTime);
  }

  /**
   * Start counting playback anew: the time across a jump is not the preview's to keep up with.
   * @throws {never} Never.
   */
  function restartPace(): void {
    pace = null;
  }

  /**
   * Playing again: the next frame is painted.
   * @throws {never} Never.
   */
  function played(): void {
    failed = false;
    pace = null;
  }

  /**
   * Paused, or at a seek's end, where a frame from before the jump may have started the count again. At rest the frame is
   * painted at its full size: a frame callback is best-effort, and one lost at a seek's end would leave the frame before
   * it standing, as nothing is drawn after it.
   * @throws {never} Never.
   */
  function rested(): void {
    pace = null;
    if (!element.paused) return;
    halvings = 0;
    taken = null;
    repaint();
  }

  const leave = binding.onDrawn(drawn);
  element.addEventListener('play', played);
  element.addEventListener('pause', rested);
  element.addEventListener('seeking', restartPace);
  element.addEventListener('seeked', rested);
  document.addEventListener('visibilitychange', restartPace);

  return {
    set: (nextValue, nextZoom) => {
      if (nextZoom !== zoom) taken = null;
      zoom = nextZoom;
      value = adjustFilters(nextValue, 0, video.size).length === 0 ? null : nextValue;
      if (value !== null) repaint();
      else show(null);
    },
    dispose: () => {
      leave();
      element.removeEventListener('play', played);
      element.removeEventListener('pause', rested);
      element.removeEventListener('seeking', restartPace);
      element.removeEventListener('seeked', rested);
      document.removeEventListener('visibilitychange', restartPace);
      if (pending !== null) cancelAnimationFrame(pending);
      releasePreviewBackend();
      held.width = 0;
    },
  };
}
