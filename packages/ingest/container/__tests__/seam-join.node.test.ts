// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Laying the repaired middle of a rolled panorama into the picture it was
 * repaired from (inner#1696).
 */

import { describe, expect, it } from "vitest";

import { joinRepaired, readPpm, writePpm, type Rgb } from "../seam-join.js";

const WIDTH = 1200;
const HEIGHT = 600;

/**
 * A grey picture drawn a pixel at a time.
 * @param grey - The level at a place.
 * @returns The picture.
 */
function picture(grey: (x: number, y: number) => number): Rgb {
  const data = new Uint8Array(WIDTH * HEIGHT * 3);
  for (let y = 0; y < HEIGHT; y++) for (let x = 0; x < WIDTH; x++) data.fill(grey(x, y), (y * WIDTH + x) * 3, (y * WIDTH + x) * 3 + 3);
  return { width: WIDTH, height: HEIGHT, data };
}

/**
 * One row's levels.
 * @param of - The picture.
 * @param y - The row.
 * @returns The red level of each pixel.
 */
function row(of: Rgb, y: number): number[] {
  return Array.from({ length: WIDTH }, (_, x) => of.data[(y * WIDTH + x) * 3]!);
}

/** The seam the first picture has in its middle: two walls that do not meet. */
const SEAMED = picture((x) => (x < WIDTH / 2 ? 100 : 160));

describe("laying a repaired middle into the picture it was repaired from", () => {
  it("takes the middle of the repaired picture and keeps the rest, edges to the pixel", () => {
    // The repair closed the seam and left its own two edges apart, as a model that redraws the whole picture does.
    const repaired = picture((x) => 90 + Math.round((x / WIDTH) * 80));

    const joined = joinRepaired(SEAMED, repaired);

    for (const y of [0, 300, HEIGHT - 1]) {
      const out = row(joined, y);
      const fifth = WIDTH / 5;
      expect(out.slice(0, fifth)).toEqual(row(SEAMED, y).slice(0, fifth));
      expect(out.slice(-fifth)).toEqual(row(SEAMED, y).slice(-fifth));
      expect(out.slice(WIDTH / 2 - 5, WIDTH / 2 + 5)).toEqual(row(repaired, y).slice(WIDTH / 2 - 5, WIDTH / 2 + 5));
    }
  });

  it("leaves no step where the two meet, though the repair changed the light", () => {
    const kept = picture(() => 120);
    const joined = joinRepaired(kept, picture(() => 132));

    const out = row(joined, 300);
    expect(Math.max(...out.slice(1).map((level, x) => Math.abs(level - out[x]!)))).toBeLessThanOrEqual(1);
    expect(out[WIDTH / 2]).toBe(132);
  });

  // The repaired picture draws what stands beside the seam a little further along: a straight cut would show it twice, or halved.
  it("cuts round a thing the repair moved, so it is there once and whole", () => {
    // Four posts one above the other, side by side over the whole stretch a cut may run in: a straight one meets one.
    const posts = [640, 708, 776, 844].map((at, i) => ({ at, top: 30 + i * 150 }));
    /**
     * A wall with the posts on it.
     * @param moved - How far to the right they stand.
     * @returns The picture.
     */
    const wall = (moved: number): Rgb =>
      picture((x, y) => (posts.some(({ at, top }) => y >= top && y < top + 60 && x >= at + moved && x < at + moved + 60) ? 20 : 120));

    const joined = joinRepaired(wall(0), wall(64));

    for (const { top } of posts) {
      for (const y of [top + 2, top + 30, top + 57]) expect(row(joined, y).filter((level) => level < 70).length, `row ${y}`).toBe(60);
    }
  });
});

describe("the pixels vips hands over", () => {
  it("reads a PPM with a comment in its header, and writes one back", () => {
    const pixels = Uint8Array.from([1, 2, 3, 4, 5, 6]);
    const read = readPpm(Buffer.concat([Buffer.from("P6\n#vips2ppm - today\n2 1\n255\n"), pixels]));

    expect(read).toEqual({ width: 2, height: 1, data: pixels });
    expect(readPpm(writePpm(read!))).toEqual(read);
  });

  it.each([["P5\n2 1\n255\n"], ["P6\n2 1\n65535\n"], ["P6\n2 1\n255\n\x01"], [""]])("answers null for %j, which is not 8-bit RGB of its size", (text) => {
    expect(readPpm(Buffer.from(text, "latin1"))).toBeNull();
  });
});
