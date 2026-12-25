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
 * The grain of a wall, the same at every run.
 * @param of - Which picture's.
 * @param x - The column.
 * @param y - The row.
 * @returns A level between -2 and 2.
 */
function grain(of: number, x: number, y: number): number {
  let bits = Math.imul(x * 374761393 + y * 668265263 + of * 144665, 1274126177);
  bits = Math.imul(bits ^ (bits >>> 13), 1274126177);
  return (((bits ^ (bits >>> 16)) >>> 0) / 2 ** 32 - 0.5) * 4;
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

/**
 * The biggest step between two neighbours.
 * @param levels - The levels of a row.
 * @returns The step.
 */
function biggestStep(levels: readonly number[]): number {
  return Math.max(...levels.slice(1).map((level, x) => Math.abs(level - levels[x]!)));
}

/** The seam the first picture has in its middle: two walls that do not meet. */
const SEAMED = picture((x) => (x < WIDTH / 2 ? 100 : 160));

describe("laying a repaired middle into the picture it was repaired from", () => {
  it("closes the seam with the repaired middle and keeps the rest, edges to the pixel", () => {
    // The repair closed the seam and left its own two edges apart, as a model that redraws the whole picture does.
    const repaired = picture((x) => 90 + Math.round((x / WIDTH) * 80));

    const joined = joinRepaired(SEAMED, repaired);

    for (const y of [0, 300, HEIGHT - 1]) {
      const out = row(joined, y);
      const fifth = WIDTH / 5;
      expect(out.slice(0, fifth)).toEqual(row(SEAMED, y).slice(0, fifth));
      expect(out.slice(-fifth)).toEqual(row(SEAMED, y).slice(-fifth));
      expect(biggestStep(out)).toBeLessThanOrEqual(2);
    }
  });

  it("leaves no step where the two meet, though the repair changed the light", () => {
    const kept = picture(() => 120);
    const joined = joinRepaired(kept, picture(() => 132));

    expect(biggestStep(row(joined, 300))).toBeLessThanOrEqual(1);
  });

  // The repaired picture draws what stands beside the seam a little further along, in a light of its own.
  describe.each([["left", -1], ["right", 1]] as const)("on the %s", (_side, side) => {
    /**
     * A column as far from the middle on the side under test.
     * @param from - How far from the middle.
     * @returns The column.
     */
    const out = (from: number): number => WIDTH / 2 + side * from;

    it.each([0, 40, -40])("cuts round a thing the repair moved, so it is there once and whole, the light changed by %i", (light) => {
      // Four posts one above the other, side by side over the whole stretch a cut may run in: a straight one meets one.
      const posts = [70, 138, 206, 274].map((from, i) => ({ middle: out(from), top: 30 + i * 150 }));
      /**
       * A wall with the posts on it.
       * @param moved - How far to the right they stand.
       * @param wallLevel - The level of the wall.
       * @returns The picture.
       */
      const wall = (moved: number, wallLevel: number): Rgb =>
        picture((x, y) => wallLevel - (posts.some(({ middle, top }) => y >= top && y < top + 60 && Math.abs(x - middle - moved) < 30) ? 40 : 0));

      const joined = joinRepaired(wall(0, 120), wall(64, 120 + light));

      for (const { top } of posts) {
        for (const y of [top + 2, top + 30, top + 57]) {
          // By its two sides, since its level follows the light: one fall into it and one rise out, its width apart.
          const levels = row(joined, y);
          const steps = levels.flatMap((level, x) => (x > 0 && Math.abs(level - levels[x - 1]!) > 15 ? [x] : []));
          expect(steps, `row ${y}`).toHaveLength(2);
          expect(Math.abs(steps[1]! - steps[0]! - 59), `row ${y}`).toBeLessThanOrEqual(1);
        }
      }
    });

    it("joins lines the repair drew a little higher, none of them stepping at the cut", () => {
      /**
       * Level lines over the whole width, as a boarded ceiling has.
       * @param raised - How far up they are.
       * @returns The picture.
       */
      const boards = (raised: number): Rgb => picture((_x, y) => ((y + raised) % 60 < 8 ? 40 : 160));

      const joined = joinRepaired(boards(0), boards(12));

      // One line, followed from the edge kept to the middle: it moves by no more than a pixel from one column to the next.
      const levels = Array.from({ length: WIDTH / 2 }, (_, i) => {
        const x = side < 0 ? i : WIDTH - 1 - i;
        const dark = Array.from({ length: 60 }, (_v, y) => y + 270).filter((y) => joined.data[(y * WIDTH + x) * 3]! < 100);
        return dark.reduce((sum, y) => sum + y, 0) / dark.length;
      });
      expect(biggestStep(levels)).toBeLessThanOrEqual(1);
    });

    it("joins lines raised by more the lower they are, and keeps an upright post straight", () => {
      /**
       * Level lines a repair draws higher the further down they are, and a post nearer the middle than a cut may run.
       * @param raised - How far up the lowest line is.
       * @returns The picture.
       */
      const boards = (raised: number): Rgb =>
        picture((x, y) => (Math.abs(x - out(30)) < 8 ? 20 : (y + raised * (y / HEIGHT)) % 60 < 8 ? 60 : 160));

      const joined = joinRepaired(boards(0), boards(24));

      for (const line of [120, 240, 360, 480]) {
        const levels = Array.from({ length: 290 }, (_, i) => {
          const x = out(330 - i);
          const dark = Array.from({ length: 44 }, (_v, y) => y + line - 18).filter((y) => joined.data[(y * WIDTH + x) * 3]! < 110);
          return dark.reduce((sum, y) => sum + y, 0) / dark.length;
        });
        expect(biggestStep(levels), `line ${line}`).toBeLessThanOrEqual(2);
      }
      const posts = Array.from({ length: HEIGHT }, (_, y) => {
        const dark = row(joined, y).map((level, x) => (level < 40 ? x : -1)).filter((x) => x >= 0);
        return dark.reduce((sum, x) => sum + x, 0) / dark.length;
      });
      expect(Math.max(...posts) - Math.min(...posts)).toBeLessThanOrEqual(1);
    });

    it("spreads nothing of what only the repair drew over the wall kept beside it", () => {
      // Dark things the first picture has not, a narrow gap of wall between each two for a cut to run through.
      const drawn = (x: number): boolean => { const from = side * (x - WIDTH / 2); return from > 50 && from < 290 && (from - 50) % 80 < 36; };

      const joined = joinRepaired(picture(() => 120), picture((x) => (drawn(x) ? 20 : 120)));

      // Every place is the wall or one of the things, but the few their edges change over in.
      expect(row(joined, 300).filter((level) => level > 22 && level < 118).length).toBeLessThan(8);
    });

    it("joins lines raised by another amount at every height, none of them stepping at the cut", () => {
      const lines = [60, 130, 200, 270, 340, 410, 480, 550];
      const raised = [0, 8, 0, 8, 0, 8, 0, 8];
      /**
       * Fine level lines, each drawn by the repair where it likes.
       * @param at - The height of each.
       * @returns The picture.
       */
      const rails = (at: readonly number[]): Rgb => picture((_x, y) => (at.includes(y) ? 140 : 160));

      const joined = joinRepaired(rails(lines), rails(lines.map((line, i) => line - raised[i]!)));

      for (const line of lines) {
        const levels = Array.from({ length: 290 }, (_, i) => {
          // The line's middle, by how dark each place about it is: one between two rows is drawn over both.
          const dark = Array.from({ length: 41 }, (_v, y) => ({ y: y + line - 20, by: 160 - joined.data[((y + line - 20) * WIDTH + out(330 - i)) * 3]! }));
          return dark.reduce((sum, { y, by }) => sum + y * by, 0) / dark.reduce((sum, { by }) => sum + by, 0);
        });
        expect(biggestStep(levels), `line ${line}`).toBeLessThanOrEqual(1);
      }
    });

    it.each([[0.35, HEIGHT], [0.5, 200]])("keeps an edge slanted by %d on a grainy wall straight, a level line every %i rows", (slant, apart) => {
      /**
       * How far from the middle the edge is.
       * @param y - The row.
       * @returns The distance.
       */
      const edge = (y: number): number => 170 + (y - HEIGHT / 2) * slant;
      /**
       * A wall, lighter past the edge, with the level lines on it.
       * @param of - Which picture's grain it has.
       * @returns The picture.
       */
      const wall = (of: number): Rgb =>
        picture((x, y) => {
          const past = Math.max(0, Math.min(1, ((x - WIDTH / 2) * side - edge(y) + 1) / 2));
          return Math.round(150 + past * 40 - (y % apart < 5 ? 50 : 0) + grain(of, x >> 1, y >> 1));
        });

      const joined = joinRepaired(wall(5), wall(6));

      const off = Array.from({ length: 520 }, (_, i) => i + 40).filter((y) => y % apart > 16 && y % apart < apart - 12 && edge(y) > 60 && edge(y) < 290).map((y) => {
        // How much of the stretch about the edge is past it says where the edge is.
        const past = Array.from({ length: 41 }, (_v, i) => (joined.data[(y * WIDTH + Math.round(out(edge(y))) - 20 + i) * 3]! - 150) / 40);
        return Math.abs(past.reduce((sum, level) => sum + level, 0) - 20.5);
      });
      expect(Math.max(...off)).toBeLessThan(2);
    });

    it("bends a slanted edge little where the level lines beside it pull the rows apart", () => {
      /**
       * How far from the middle the edge is.
       * @param y - The row.
       * @returns The distance.
       */
      const edge = (y: number): number => 90 + (y - HEIGHT / 2) * 0.6;
      /**
       * A wall, lighter past the edge, with a level line every 70 rows.
       * @param raised - How far up every other line is drawn.
       * @returns The picture.
       */
      const wall = (raised: number): Rgb =>
        picture((x, y) => {
          if (y % 140 < 3 || (y + 70 + raised) % 140 < 3) return 60;
          return Math.round(120 + Math.max(0, Math.min(1, (x - WIDTH / 2) * side - edge(y) + 0.5)) * 50);
        });

      const joined = joinRepaired(wall(0), wall(6));

      // How far the edge is off its place by row, but on the lines and past the reach of a cut.
      const off = Array.from({ length: HEIGHT }, (_, y) => {
        if (y % 70 < 4 || y % 70 > 61 || edge(y) < 30 || edge(y) > 300) return NaN;
        // How much of the stretch about the edge is past it says where the edge is.
        const past = Array.from({ length: 41 }, (_v, i) => (joined.data[(y * WIDTH + out(Math.round(edge(y))) - 20 + i) * 3]! - 120) / 50);
        return past.reduce((sum, level) => sum + level, 0) - 20.5 + edge(y) - Math.round(edge(y));
      });
      const changes = off.slice(8).map((at, i) => Math.abs(at - off[i]!)).filter((change) => !Number.isNaN(change));
      expect(changes.length).toBeGreaterThan(200);
      expect(Math.max(...changes)).toBeLessThan(1.3);
    });

    it("joins slanted lines the repair drew further along, none of them stepping at the cut", () => {
      const posts = [70, 138, 206, 274].map((from, i) => ({ from, top: 30 + i * 150 }));
      /**
       * Slanted lines and a few posts.
       * @param moved - How far to the right they are drawn.
       * @returns The picture.
       */
      const rails = (moved: number): Rgb =>
        picture((x, y) => {
          const from = side * (x - moved - WIDTH / 2);
          if (posts.some((post) => Math.abs(from - post.from) < 12 && y >= post.top && y < post.top + 60)) return 40;
          return (y + from / 2 + HEIGHT) % 100 < 6 ? 100 : 160;
        });

      const joined = joinRepaired(rails(0), rails(12));

      for (const line of [200, 300, 400, 500, 600]) {
        // How far each column's middle of the line is off where the first picture has it, but beside a post.
        const off = Array.from({ length: 270 }, (_, i) => 330 - i).map((from) => {
          const middle = line + 2.5 - from / 2;
          if (posts.some((post) => Math.abs(from - post.from) < 50 && middle > post.top - 25 && middle < post.top + 85)) return null;
          const dark = Array.from({ length: 45 }, (_v, i) => i - 22).map((y) => ({ y, by: Math.max(0, 150 - joined.data[((Math.round(middle) + y) * WIDTH + out(from)) * 3]!) }));
          return Math.round(middle) - middle + dark.reduce((sum, { y, by }) => sum + y * by, 0) / dark.reduce((sum, { by }) => sum + by, 0);
        });
        const steps = off.flatMap((at, i) => (i > 0 && at !== null && off[i - 1] != null ? [Math.abs(at - off[i - 1]!)] : []));
        expect(steps.length, `line ${line}`).toBeGreaterThan(100);
        expect(Math.max(...steps), `line ${line}`).toBeLessThanOrEqual(1);
      }
    });

    it("joins lines the repair raised by more the nearer the middle they are, as much as they are raised at the cut", () => {
      /**
       * Level lines over the whole width.
       * @param raised - How far up they are 40 pixels from the middle; nothing at 330.
       * @returns The picture.
       */
      const boards = (raised: number): Rgb =>
        picture((x, y) => ((y + raised * Math.max(0, Math.min(1, (330 - Math.abs(x - WIDTH / 2)) / 290))) % 60 < 6 ? 60 : 160));

      const joined = joinRepaired(boards(0), boards(16));

      for (const line of [120, 240, 360, 480]) {
        const levels = Array.from({ length: 290 }, (_, i) => {
          const x = out(330 - i);
          const dark = Array.from({ length: 50 }, (_v, y) => y + line - 25).map((y) => ({ y, by: 160 - joined.data[(y * WIDTH + x) * 3]! }));
          return dark.reduce((sum, { y, by }) => sum + y * by, 0) / dark.reduce((sum, { by }) => sum + by, 0);
        });
        // Over a few columns, as wide as the two pictures change over in.
        const steps = levels.slice(8).map((level, i) => Math.abs(level - levels[i]!));
        expect(Math.max(...steps), `line ${line}`).toBeLessThan(2);
      }
    });

    it("changes the detail over within a few pixels, so what the two draw differently is not there twice", () => {
      // Fine stripes where the repair drew a plain wall: no move lines the two up, and a wide band shows them fading out.
      const stripes = picture((x) => (x % 8 < 4 ? 60 : 180));
      const joined = joinRepaired(stripes, picture(() => 120));

      const levels = row(joined, 300);
      const between = Array.from({ length: 330 }, (_, i) => out(i)).filter((x) => {
        const plain = Math.abs(levels[x]! - levels[x - 1]!) <= 2 || Math.abs(levels[x]! - levels[x + 1]!) <= 2;
        return levels[x] !== row(stripes, 300)[x] && !plain;
      });
      expect(between.length).toBeLessThanOrEqual(6);
    });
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
