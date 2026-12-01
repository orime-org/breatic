// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * inner#2047 transitions preview (execution design §13.5 preview row): inside the overlap the composite is drawn from each
 * lane's picture. A lane with a presentation is a container the video renderer fills: a native carrier puts its `<video>`
 * there, an alpha-packed one its unpacked `<canvas>`. Either is the lane's picture, so a native clip is drawn too.
 *
 * `pictureOf`, exported from the preview module, is the name this test chose.
 */

import { describe, expect, it } from 'vitest';
import { pictureOf } from '../video/VideoTimelinePreview';

describe('the picture a transitions lane draws from', () => {
  it('is the video a native renderer put in the lane container', () => {
    const lane = document.createElement('div');
    const video = document.createElement('video');
    lane.append(video);
    expect(pictureOf(lane)).toBe(video);
  });

  it('is the unpacked canvas of an alpha-packed renderer, ahead of its hidden carrier video', () => {
    const lane = document.createElement('div');
    const root = document.createElement('div');
    const carrier = document.createElement('video');
    const canvas = document.createElement('canvas');
    root.append(carrier, canvas);
    lane.append(root);
    expect(pictureOf(lane)).toBe(canvas);
  });

  it('is the lane itself when the lane is the media element, and nothing when there is no lane', () => {
    const video = document.createElement('video');
    expect(pictureOf(video)).toBe(video);
    expect(pictureOf(undefined)).toBeNull();
  });
});
