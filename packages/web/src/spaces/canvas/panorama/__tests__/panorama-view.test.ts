// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/** The panorama viewer's geometry (inner#1696). */

import { describe, expect, it } from 'vitest';

import { START_VIEW, aroundViews, dragged, isPanorama, lookingAt, verticalFov, zoomed } from '@web/spaces/canvas/panorama/panorama-view';

describe('which pictures are panoramas', () => {
  it('takes twice as wide as high, within one percent either way', () => {
    expect([[2048, 1024], [2688, 1344], [2020, 1000], [1980, 1000]].map(([w, h]) => isPanorama(w, h))).toEqual([true, true, true, true]);
    expect([[2021, 1000], [1979, 1000], [1024, 2048], [1920, 1080]].map(([w, h]) => isPanorama(w, h))).toEqual([false, false, false, false]);
  });

  it('takes none whose size is not known', () => {
    expect([isPanorama(undefined, undefined), isPanorama(2048, undefined), isPanorama(0, 0), isPanorama(null, 1024)]).toEqual([false, false, false, false]);
  });
});

describe('turning and zooming', () => {
  it('pulls the scene along with the pointer: a full width dragged turns by the whole angle in view', () => {
    expect(dragged(START_VIEW, 1000, 0, 1000)).toEqual({ yaw: -90, pitch: 0, fov: 90 });
    expect(dragged(START_VIEW, -500, 250, 1000)).toEqual({ yaw: 45, pitch: 22.5, fov: 90 });
  });

  it('stops short of straight up and straight down', () => {
    expect(dragged(START_VIEW, 0, 5000, 1000).pitch).toBe(85);
    expect(dragged(START_VIEW, 0, -5000, 1000).pitch).toBe(-85);
  });

  it('zooms between its closest and its widest', () => {
    expect(zoomed(START_VIEW, 100).fov).toBe(95);
    expect(zoomed(START_VIEW, 99999).fov).toBe(110);
    expect(zoomed(START_VIEW, -99999).fov).toBe(40);
  });
});

describe('the pictures all around', () => {
  it('are four, a quarter turn apart from the current direction, level, each wider than a quarter', () => {
    expect(aroundViews({ yaw: 30, pitch: 40, fov: 60 })).toEqual([30, 120, 210, 300].map((yaw) => ({ yaw, pitch: 0, fov: 115 })));
  });

  it('look ahead, right, behind and left', () => {
    const round = aroundViews(START_VIEW).map(lookingAt).map(({ x, y, z }) => [x, y, z].map((v) => Math.round(v) + 0));
    expect(round).toEqual([[0, 0, -1], [1, 0, 0], [0, 0, 1], [-1, 0, 0]]);
  });

  it('look up with a positive pitch', () => {
    expect(lookingAt({ yaw: 0, pitch: 90, fov: 90 }).y).toBeCloseTo(1);
  });
});

it('gives the height the angle that leaves the width the one asked for', () => {
  expect(verticalFov(90, 1)).toBeCloseTo(90);
  expect(verticalFov(90, 16 / 9)).toBeCloseTo(58.716, 2);
});
