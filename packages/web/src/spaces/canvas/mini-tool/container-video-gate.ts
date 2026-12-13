// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Whether a container video tool's Run waits on its inputs' presentations (inner#2261). Its output follows its inputs'
 * transparency, which only a selected presentation version tells, so Run waits while one is being prepared or its
 * preparation failed. A source whose presentation cannot be made for another reason is shown opaque on the canvas and
 * runs as opaque; one whose transparent playback was too large to pack cannot keep its alpha and is refused.
 */

import { proresAlphaMaxSeconds } from '@breatic/shared/mini-tools';

import type { VideoToolPanelState } from '@web/spaces/canvas/video-presentation/use-canvas-video-bindings';

/** One input's presentation as the panel read it. */
export interface ContainerVideoInputState {
  url: string;
  state: VideoToolPanelState;
  /** The preparation's failure code, null without one. */
  failure: string | null;
}

/** What Run does: run, or wait for the first reason found. */
export type ContainerVideoGate = { kind: 'ready' } | { kind: 'packed' } | { kind: 'retryable'; url: string } | { kind: 'waiting' };

/**
 * The gate of a container video tool's Run over its inputs, the first blocking reason in this order: a source too large
 * to pack, a failed preparation, one still being prepared.
 * @param inputs - The source, then a join's clips.
 * @returns The gate.
 * @throws {never} Never.
 */
export function containerVideoGate(inputs: readonly ContainerVideoInputState[]): ContainerVideoGate {
  if (inputs.some((input) => input.state === 'unsupported' && input.failure === 'packed_over_cap')) return { kind: 'packed' };
  const failed = inputs.find((input) => input.state === 'retryable');
  if (failed !== undefined) return { kind: 'retryable', url: failed.url };
  return inputs.some((input) => input.state === 'waiting-presentation') ? { kind: 'waiting' } : { kind: 'ready' };
}

/** The ProRes size facts the canvas limits carry. */
export interface ProresAlphaLimits {
  bitsPerPixel: number;
  maxBytes: number;
}

/**
 * The whole seconds a transparent HDR result may last when the source is longer, as admission refuses it.
 * @param picture - The source's display size and frame rate.
 * @param picture.width - Its width.
 * @param picture.height - Its height.
 * @param picture.fps - Its frame rate.
 * @param picture.fps.numerator - Frames.
 * @param picture.fps.denominator - Per so many seconds.
 * @param seconds - The source's length.
 * @param limits - The canvas limits' ProRes facts, null before they load.
 * @returns The most seconds, or null when the result fits or the limits are not known.
 * @throws {never} Never.
 */
export function hdrAlphaMaxSeconds(picture: { width: number; height: number; fps: { numerator: number; denominator: number } },
  seconds: number, limits: ProresAlphaLimits | null): number | null {
  if (limits === null) return null;
  const max = proresAlphaMaxSeconds({ width: picture.width, height: picture.height, fps: picture.fps.numerator / picture.fps.denominator },
    limits.bitsPerPixel, limits.maxBytes);
  return seconds > max ? Math.floor(max) : null;
}
