// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The picture adjust's filters (inner#1303 §6.1), run on plain pixel arrays
 * through each filter's 2D path. The WebGL path is checked in the browser.
 */

import { describe, it, expect } from 'vitest';

import { ADJUST_RANGES, defaultAdjustValue, type AdjustValue } from '@breatic/shared';

import { adjustFilters, adjustPixels, chromaWeight, grainSeedOf } from '@web/spaces/canvas/mini-tool/adjust-filters';
import { previewFrame } from '@web/spaces/canvas/mini-tool/adjust-export';

/** A picture's pixels. */
interface Pixels {
  data: Uint8ClampedArray;
  width: number;
  height: number;
}

/**
 * A test picture with gradients and edges in every channel.
 * @param size - Its side in pixels.
 * @returns Its pixels.
 */
function picture(size: number): Pixels {
  const data = new Uint8ClampedArray(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const i = (y * size + x) * 4;
      const u = x / size;
      const v = y / size;
      data[i] = 40 + 170 * u;
      data[i + 1] = ((x * 8) / size) % 2 < 1 ? 70 : 180;
      data[i + 2] = 60 + 150 * v;
      data[i + 3] = 255;
    }
  }
  return { data, width: size, height: size };
}

/**
 * Run the adjust on a copy of a picture.
 * @param source - The picture.
 * @param value - The sliders that move.
 * @param seed - The grain's seed.
 * @param sourceSide - The side of the picture the adjust is for, when this is a smaller draw of it.
 * @returns The adjusted copy.
 */
function adjusted(source: Pixels, value: Partial<AdjustValue>, seed = 7, sourceSide = source.width): Pixels {
  const copy = { ...source, data: new Uint8ClampedArray(source.data) };
  adjustPixels(copy, { ...defaultAdjustValue, ...value }, seed, { width: sourceSide, height: sourceSide });
  return copy;
}

/**
 * The largest difference between two pictures' channels.
 * @param a - One picture.
 * @param b - The other.
 * @returns The difference.
 */
function maxDiff(a: Uint8ClampedArray, b: Uint8ClampedArray): number {
  let most = 0;
  for (let i = 0; i < a.length; i++) most = Math.max(most, Math.abs((a[i] ?? 0) - (b[i] ?? 0)));
  return most;
}

/**
 * A picture shrunk to half its side by averaging each 2×2 block.
 * @param source - The picture.
 * @returns The half-size picture.
 */
function half(source: Pixels): Pixels {
  const width = source.width / 2;
  const data = new Uint8ClampedArray(width * width * 4);
  for (let y = 0; y < width; y++) {
    for (let x = 0; x < width; x++) {
      for (let c = 0; c < 4; c++) {
        let sum = 0;
        for (const [dx, dy] of [[0, 0], [1, 0], [0, 1], [1, 1]] as const) {
          sum += source.data[((y * 2 + dy) * source.width + x * 2 + dx) * 4 + c] ?? 0;
        }
        data[(y * width + x) * 4 + c] = sum / 4;
      }
    }
  }
  return { data, width, height: width };
}

describe('adjustFilters', () => {
  // The page shares one Fabric backend: a program found under another matrix's key would draw with that matrix.
  it('compiles a program of its own for each matrix', () => {
    const size = { width: 8, height: 8 };
    const keys = (['bt601', 'bt709'] as const).flatMap((matrix) => adjustFilters({ ...defaultAdjustValue, hue: 20 }, 1, size, size, size, { matrix })
      .map((filter) => filter.getCacheKey()).filter((key) => key.startsWith('AdjustCodes')));
    expect(new Set(keys).size).toBe(4);
  });
});

describe('adjustPixels', () => {
  it('leaves the picture as it was at zero', () => {
    const source = picture(32);
    expect(maxDiff(adjusted(source, {}).data, source.data)).toBe(0);
  });

  it.each(Object.keys(ADJUST_RANGES) as (keyof AdjustValue)[])('changes the picture at both ends of %s', (field) => {
    const source = picture(32);
    const { min, max } = ADJUST_RANGES[field];
    for (const end of [min, max].filter((value) => value !== 0)) {
      expect(maxDiff(adjusted(source, { [field]: end }).data, source.data), `${field}=${end}`).toBeGreaterThan(0);
    }
  });

  // A radius kept as a share of the width falls under one pixel on a narrow
  // picture (sharpness moved this one by 2 levels); the export reaches at
  // least one of its own pixels, as ffmpeg's smallest unsharp matrix does.
  it.each(['sharpness', 'clarity'] as const)(
    'changes a picture narrower than 512 px clearly at full %s',
    (field) => {
      const source = picture(64);
      expect(maxDiff(adjusted(source, { [field]: 100 }).data, source.data)).toBeGreaterThan(20);
    },
  );

  // ffmpeg lays one cell per source pixel; `x / width * width` comes out a
  // hair under x for some x, which would hand a column its left neighbour's cell.
  it('lays every column of the source its own grain', () => {
    const width = 3000;
    const data = new Uint8ClampedArray(width * 2 * 4).fill(128);
    for (let i = 3; i < data.length; i += 4) data[i] = 255;
    adjustPixels({ data, width, height: 2 }, { ...defaultAdjustValue, grain: 100 }, 7);
    const column = (x: number): string =>
      [0, 1].map((y) => Array.from(data.slice((y * width + x) * 4, (y * width + x) * 4 + 3)).join()).join('|');
    const repeated = Array.from({ length: width - 1 }, (_, x) => x + 1).filter((x) => column(x) === column(x - 1));
    expect(repeated).toEqual([]);
  });

  // A whole-number seed only moves the pattern one cell over, which plays as a texture sliding across the picture; the
  // export's grain is new in every frame.
  it('lays a new grain in every frame of a video, not the last one moved over', () => {
    const side = 48;
    const grain = (frame: number): number[] => {
      const data = new Uint8ClampedArray(side * side * 4).fill(128);
      for (let i = 3; i < data.length; i += 4) data[i] = 255;
      adjustPixels({ data, width: side, height: side }, { ...defaultAdjustValue, grain: 100 }, grainSeedOf(frame));
      return Array.from({ length: side * side }, (_, i) => (data[i * 4 + 1] ?? 0) - 128);
    };
    for (const frame of [0, 1, 299, 54_000]) {
      const [now, next] = [grain(frame), grain(frame + 1)];
      for (let dy = -3; dy <= 3; dy++) {
        for (let dx = -3; dx <= 3; dx++) {
          let both = 0;
          let own = 0;
          for (let y = 4; y < side - 4; y++) {
            for (let x = 4; x < side - 4; x++) {
              const a = now[y * side + x] ?? 0;
              both += a * (next[(y + dy) * side + x + dx] ?? 0);
              own += a * a;
            }
          }
          expect(Math.abs(both / own), `frame ${frame} moved by ${dx},${dy}`).toBeLessThan(0.3);
        }
      }
    }
  });

  it('lays the same grain twice for the same seed', () => {
    const source = picture(32);
    expect(maxDiff(adjusted(source, { grain: 80 }, 11).data, adjusted(source, { grain: 80 }, 11).data)).toBe(0);
  });

  // The result is shown at the preview's size by the browser averaging its
  // pixels, which thins independent grain by the side it shrinks by.
  it.each([2, 4])('lays grain as strong in a preview drawn 1/%i of the source as in the export shown at that size', (k) => {
    const side = 128;
    const grey = (size: number): Pixels => {
      const data = new Uint8ClampedArray(size * size * 4).fill(128);
      for (let i = 3; i < data.length; i += 4) data[i] = 255;
      return { data, width: size, height: size };
    };
    let shown = adjusted(grey(side), { grain: 100 });
    for (let s = k; s > 1; s /= 2) shown = half(shown);
    const preview = adjusted(grey(side / k), { grain: 100 }, 7, side);
    const spread = (pixels: Pixels, channel: number): number => {
      const values = Array.from({ length: pixels.width * pixels.height }, (_, i) => pixels.data[i * 4 + channel] ?? 0);
      const mean = values.reduce((sum, v) => sum + v, 0) / values.length;
      return Math.sqrt(values.reduce((sum, v) => sum + (v - mean) ** 2, 0) / values.length);
    };
    for (let channel = 0; channel < 3; channel++) {
      const ratio = spread(preview, channel) / spread(shown, channel);
      expect(ratio, `channel ${channel}`).toBeGreaterThan(0.8);
      expect(ratio, `channel ${channel}`).toBeLessThan(1.25);
    }
  });

  // Drawn smaller than the source, a tap lands between a subject pixel and a
  // transparent one; the transparent one must add nothing there either.
  it.each([1, 4].flatMap((shrink) => [{ noiseReduction: 100 }, { sharpness: 100 }, { clarity: 100 }].map((value) => ({ shrink, value }))))(
    'keeps a cut-out edge its own colour drawn at 1/$shrink with $value',
    ({ shrink, value }) => {
      const width = 40;
      const data = new Uint8ClampedArray(width * 8 * 4);
      for (let y = 0; y < 8; y++) for (let x = 20; x < width; x++) data.set([200, 60, 40, 255], (y * width + x) * 4);
      const out = { data, width, height: 8 };
      adjustPixels(out, { ...defaultAdjustValue, ...value }, 7, { width: width * shrink, height: 8 * shrink });
      // An inside pixel, out of every kernel's reach of the edge, is what the whole subject turns into.
      const inside = (4 * width + 32) * 4;
      for (let x = 20; x < width; x++) {
        const i = (4 * width + x) * 4;
        const gap = Math.max(...[0, 1, 2].map((k) => Math.abs((out.data[i + k] ?? 0) - (out.data[inside + k] ?? 0))));
        expect(gap, `x=${x}`).toBeLessThanOrEqual(2);
        expect(out.data[i + 3]).toBe(255);
      }
      expect(out.data[(4 * width + 10) * 4 + 3]).toBe(0);
    },
  );

  // Fabric's 2D backend hands the filters a real ImageData, whose width and
  // height are getters on its prototype rather than fields of its own.
  it.each([{ noiseReduction: 100 }, { sharpness: 100 }, { clarity: 100 }])(
    'reads an ImageData-shaped picture the same as a plain one with %o',
    (value) => {
      class Shaped {
        readonly #width: number;
        readonly #height: number;
        constructor(
          readonly data: Uint8ClampedArray,
          width: number,
          height: number,
        ) {
          this.#width = width;
          this.#height = height;
        }
        get width(): number {
          return this.#width;
        }
        get height(): number {
          return this.#height;
        }
      }
      const source = picture(32);
      const shaped = new Shaped(new Uint8ClampedArray(source.data), 32, 32);
      adjustPixels(shaped, { ...defaultAdjustValue, ...value }, 7);
      expect(maxDiff(shaped.data, adjusted(source, value).data)).toBe(0);
    },
  );

  describe('noise reduction', () => {
    /**
     * A picture of two colours side by side.
     * @param width - Its width.
     * @param height - Its height.
     * @param edge - The first column of the right colour.
     * @param colours - The left and right colours.
     * @returns Its pixels.
     */
    const halves = (width: number, height: number, edge: number, colours: readonly [number[], number[]]): Pixels => {
      const data = new Uint8ClampedArray(width * height * 4);
      for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) data.set([...(x < edge ? colours[0] : colours[1]), 255], (y * width + x) * 4);
      return { data, width, height };
    };

    /**
     * A picture shrunk by averaging the area each new pixel covers.
     * @param source - The picture.
     * @param width - The new width.
     * @param height - The new height.
     * @returns The shrunk picture.
     */
    const shrunk = (source: Pixels, width: number, height: number): Pixels => {
      const cover = (p: number, scale: number): [number, number][] => {
        const out: [number, number][] = [];
        for (let i = Math.floor(p * scale); i < (p + 1) * scale; i++) {
          const c = Math.min((p + 1) * scale, i + 1) - Math.max(p * scale, i);
          if (c > 1e-9) out.push([i, c]);
        }
        return out;
      };
      const data = new Uint8ClampedArray(width * height * 4);
      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
          for (let k = 0; k < 4; k++) {
            let sum = 0;
            let area = 0;
            for (const [j, cy] of cover(y, source.height / height)) {
              for (const [i, cx] of cover(x, source.width / width)) {
                sum += cx * cy * (source.data[(j * source.width + i) * 4 + k] ?? 0);
                area += cx * cy;
              }
            }
            data[(y * width + x) * 4 + k] = sum / area;
          }
        }
      }
      return { data, width, height };
    };

    /**
     * A picture with its rows and columns swapped.
     * @param source - The picture.
     * @returns The swapped picture.
     */
    const transposed = (source: Pixels): Pixels => {
      const data = new Uint8ClampedArray(source.data.length);
      for (let y = 0; y < source.height; y++) {
        for (let x = 0; x < source.width; x++) data.set(source.data.slice((y * source.width + x) * 4, (y * source.width + x) * 4 + 4), (x * source.height + y) * 4);
      }
      return { data, width: source.height, height: source.width };
    };

    const BLUE: [number[], number[]] = [[0, 0, 255], [255, 255, 0]];
    const BRICK: [number[], number[]] = [[0xb2, 0x66, 0x4c], [0x33, 0x66, 0xcc]];

    /**
     * A picture drawn onto a canvas that spans `frame` source pixels: each
     * drawn pixel averages the source pixels it covers, and the source's last
     * column and row stand in for the pixels past its edge.
     * @param source - The picture.
     * @param size - The canvas's size.
     * @param frame - The source pixels the canvas spans.
     * @returns The drawn picture.
     */
    const drawnAt = (source: Pixels, size: { width: number; height: number }, frame: { width: number; height: number }): Pixels => {
      const fx = frame.width / size.width;
      const fy = frame.height / size.height;
      const span = (p: number, scale: number): [number, number][] => {
        const out: [number, number][] = [];
        for (let i = Math.floor(p * scale); i < (p + 1) * scale; i++) {
          const c = Math.min((p + 1) * scale, i + 1) - Math.max(p * scale, i);
          if (c > 1e-9) out.push([i, c]);
        }
        return out;
      };
      const data = new Uint8ClampedArray(size.width * size.height * 4);
      for (let y = 0; y < size.height; y++) {
        for (let x = 0; x < size.width; x++) {
          for (let k = 0; k < 4; k++) {
            let sum = 0;
            let area = 0;
            for (const [j, cy] of span(y, fy)) {
              for (const [i, cx] of span(x, fx)) {
                const at = (Math.min(j, source.height - 1) * source.width + Math.min(i, source.width - 1)) * 4 + k;
                sum += cx * cy * (source.data[at] ?? 0);
                area += cx * cy;
              }
            }
            data[(y * size.width + x) * 4 + k] = sum / area;
          }
        }
      }
      return { data, width: size.width, height: size.height };
    };

    const BW: [number[], number[]] = [[0, 0, 0], [255, 255, 255]];

    /**
     * The weight chromaWeight stands for, summed source pixel by source pixel.
     * @param from - The drawn pixel being blurred.
     * @param to - The drawn pixel it takes from.
     * @param step - Drawn pixels per source pixel.
     * @param falloff - The kernel's factor per block.
     * @returns The weight.
     */
    const summed = (from: number, to: number, step: number, falloff: number): number => {
      const covered = (at: number): [number, number][] => {
        const out: [number, number][] = [];
        for (let a = Math.floor(at / step); a < (at + 1) / step; a++) {
          const c = Math.min((at + 1) / step, a + 1) - Math.max(at / step, a);
          if (c > 1e-12) out.push([a, c]);
        }
        return out;
      };
      let sum = 0;
      for (const [a, ca] of covered(from)) {
        for (const [b, cb] of covered(to)) sum += ca * cb * falloff ** Math.abs(Math.floor(a / 2) - Math.floor(b / 2));
      }
      return sum;
    };

    it.each([1, 0.96, 0.72, 0.6, 0.5, 0.288, 0.25, 0.144, 0.125, 0.0625, 0.01])(
      'weighs one drawn pixel in another as the source pixels they cover do, at %s drawn pixels per source pixel',
      (step) => {
        for (const falloff of [0.0005, 0.3, 0.63, 0.97]) {
          for (const from of [0, 3, 17]) {
            for (const apart of [0, 1, 2, 10]) {
              for (const to of [from + apart, from - apart]) {
                const want = summed(from, to, step, falloff);
                expect(chromaWeight(from, to, step, falloff), `${from}->${to} falloff ${falloff}`).toBeCloseTo(want, 6 - Math.ceil(Math.log10(Math.max(1, want))));
              }
            }
          }
        }
      },
    );

    // The preview the layer draws, at the size previewFrame picks, holds the
    // export shrunk to that size: a colour edge carries no fringe the result
    // does not have, wherever it falls, the picture's borders included at low
    // noise reduction. At a shrink of 1 the preview is the export.
    it.each([
      [800, 576, 1],
      [601, 300, 2],
      [512, 128, 4],
      [1024, 128, 8],
      [777, 90, 8],
      [1024, 64, 16],
    ] as const)('draws a %s-wide picture shown %s wide (a shrink of %s) as the export shrunk to its preview', (width, shown, factor) => {
      const height = 32;
      const natural = { width, height };
      const { size, frame } = previewFrame(
        natural,
        { width: shown, height: Math.max(1, Math.round((height * shown) / width)) },
        { width: Infinity, height: Infinity },
      );
      expect(frame.width / size.width).toBe(factor);
      // Every row of the picture is the same, so one row carries the across
      // pass the test is about (the down pass is held by the turned case).
      const row = { width: size.width, height: 1 };
      const rowFrame = { width: frame.width, height: 1 };
      const edges = [1, 2, 3, 4, 7, 8, 9, 16, width - 16, width - 9, width - 4, width - 3, width - 2, width - 1];
      for (let n = 0; n < 6; n++) edges.push(Math.floor(width * 0.3) + 7 * n);
      for (const colours of [BLUE, BRICK, BW]) {
        for (const edge of edges) {
          const inside = edge > 16 && edge < width - 16;
          for (const noiseReduction of inside ? [1, 10, 30, 100] : [1, 10]) {
            const value = { ...defaultAdjustValue, noiseReduction };
            const source = halves(width, 1, edge, colours);
            const preview = drawnAt(source, row, rowFrame);
            adjustPixels(preview, value, 7, source, rowFrame);
            const exported = { ...source, data: new Uint8ClampedArray(source.data) };
            adjustPixels(exported, value, 7, exported);
            const gap = maxDiff(preview.data, drawnAt(exported, row, rowFrame).data);
            const allowed = factor === 1 ? 0 : noiseReduction <= 10 ? 10 : 15;
            expect(gap, `${colours.join('/')} edge ${edge} noise reduction ${noiseReduction}`).toBeLessThanOrEqual(allowed);
          }
        }
      }
    }, 60_000);

    // The down pass weighs the chroma as the across pass does.
    it.each([[1], [0.5]] as const)('adjusts a picture turned on its side as it adjusts the picture, drawn at %s', (scale) => {
      for (const edge of [31, 32]) {
        const source = halves(64, 16, edge, BLUE);
        const drawn = scale === 1 ? source : shrunk(source, 64 * scale, 16 * scale);
        const value = { ...defaultAdjustValue, noiseReduction: 10 };
        const across = { ...drawn, data: new Uint8ClampedArray(drawn.data) };
        adjustPixels(across, value, 7, { width: 64, height: 16 });
        const down = transposed(drawn);
        adjustPixels(down, value, 7, { width: 16, height: 64 });
        expect(maxDiff(transposed(down).data, across.data), `edge ${edge}`).toBeLessThanOrEqual(1);
      }
    });
  });

  // A preview draws the vignette the export shows at that size.
  it('draws the vignette in a preview as the export shown at that size', () => {
    const small = adjusted(picture(64), { vignette: 100 }, 7, 128);
    const large = half(adjusted(picture(128), { vignette: 100 }));
    expect(maxDiff(small.data, large.data)).toBeLessThanOrEqual(6);
  });

  it.each(['sharpness', 'clarity'] as const)('looks the same at two resolutions with %s', (field) => {
    // The small one is a preview of the large: it draws the large picture's effect.
    const small = adjusted(picture(64), { [field]: 80 }, 7, 128);
    const large = half(adjusted(picture(128), { [field]: 80 }));
    // Averaging a sharpened or grainy picture blurs it a little; what has to
    // hold is that the effect is the same size, not that every pixel matches.
    const effectSmall = maxDiff(small.data, picture(64).data);
    const effectLarge = maxDiff(large.data, half(picture(128)).data);
    expect(Math.abs(effectSmall - effectLarge)).toBeLessThan(effectSmall * 0.5);
  });
});
