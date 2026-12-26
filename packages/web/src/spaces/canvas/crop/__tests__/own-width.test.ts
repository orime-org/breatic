// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { describe, expect, it } from 'vitest';

import { ownWidthOf } from '@web/spaces/canvas/crop/crop-source';

/** An element with some properties fixed. */
function el(tag: 'img' | 'video' | 'canvas' | 'audio', props: Record<string, number>): HTMLElement {
  const made = document.createElement(tag);
  for (const [name, value] of Object.entries(props)) Object.defineProperty(made, name, { value });
  return made;
}

describe('ownWidthOf', () => {
  it.each([
    ['an opaque video, played from a smaller file', el('video', { videoWidth: 1920 }), 3840, 3840],
    ['a transparent video, drawn on a canvas', el('canvas', { width: 1080 }), 2160, 2160],
    ['a video whose node records none', el('video', { videoWidth: 1280 }), undefined, 1280],
    ['a transparent video whose node records none', el('canvas', { width: 1080 }), undefined, 1080],
    ['a picture, whatever its node records', el('img', { naturalWidth: 900 }), 500, 900],
    ['a sound', el('audio', {}), undefined, 0],
    ['a video whose player is still loading', null, 3840, 3840],
    ['nothing on screen, with no width recorded', null, undefined, 0],
  ])('reads %s', (_name, shown, recorded, width) => {
    expect(ownWidthOf(shown, recorded)).toBe(width);
  });
});
