// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Whether a container video tool's Run waits on its inputs' presentations (inner#2261): a source whose transparent
 * playback was too large to pack blocks it, then a preparation that failed, then one still running; a source with no
 * presentation for another reason runs as opaque. A transparent HDR result is held to the single-video cap.
 */

import { describe, expect, it } from 'vitest';

import { containerVideoGate, hdrAlphaMaxSeconds } from '@web/spaces/canvas/mini-tool/container-video-gate';

const usable = { url: 'a', state: 'usable' as const, failure: null };

describe('containerVideoGate', () => {
  it('lets every usable input run', () => {
    expect(containerVideoGate([usable, { ...usable, url: 'b' }])).toEqual({ kind: 'ready' });
  });

  it('lets an input with no presentation for another reason run as opaque', () => {
    expect(containerVideoGate([usable, { url: 'b', state: 'unsupported', failure: 'too_long' }])).toEqual({ kind: 'ready' });
  });

  it('blocks on an input whose transparent playback was too large to pack, before any other wait', () => {
    expect(containerVideoGate([{ url: 'a', state: 'waiting-presentation', failure: null }, { url: 'b', state: 'retryable', failure: null },
      { url: 'c', state: 'unsupported', failure: 'packed_over_cap' }])).toEqual({ kind: 'packed' });
  });

  it('blocks on a failed preparation before one still running, naming the input to retry', () => {
    expect(containerVideoGate([{ url: 'a', state: 'unsupported', failure: 'too_long' }, { url: 'b', state: 'waiting-presentation', failure: null },
      { url: 'c', state: 'retryable', failure: null }])).toEqual({ kind: 'retryable', url: 'c' });
  });

  it('blocks while an input is still being prepared, even beside one that runs as opaque', () => {
    expect(containerVideoGate([{ url: 'a', state: 'unsupported', failure: 'too_long' }, { url: 'b', state: 'waiting-presentation', failure: null }]))
      .toEqual({ kind: 'waiting' });
  });
});

describe('hdrAlphaMaxSeconds', () => {
  const limits = { bitsPerPixel: 8, maxBytes: 2_147_483_648 };
  const picture = { width: 1920, height: 1080, fps: { numerator: 30, denominator: 1 } };

  it('is null for a run whose result fits', () => {
    expect(hdrAlphaMaxSeconds(picture, 10, limits)).toBeNull();
  });

  it('is the whole seconds a transparent HDR result may last, once the source is longer', () => {
    expect(hdrAlphaMaxSeconds(picture, 60, limits)).toBe(34);
  });

  it('is null before the limits are known, leaving the server to judge', () => {
    expect(hdrAlphaMaxSeconds(picture, 60, null)).toBeNull();
  });
});
