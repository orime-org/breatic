// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Laying the repaired middle of a rolled panorama into the picture it was
 * repaired from (inner#1696).
 *
 * The model that repairs a seam redraws the whole picture, so its own left and
 * right edges, the front of the panorama once rolled back, no longer meet.
 * Only the strip about the middle is taken from it. The two pictures are
 * joined as a panorama is stitched: each side is cut along the path where they
 * agree most, so a thing the repair moved is there once, and the difference in
 * light is spread over a wide band while the detail changes over at the cut.
 */

/** 8-bit RGB pixels, row by row. */
export interface Rgb {
  width: number;
  height: number;
  data: Uint8Array;
}

/** The size the cuts are searched at, and the most a picture is reduced to. */
const SEARCH_WIDTH = 512;
const SEARCH_HEIGHT = 256;
/** How near the middle and how far from it a cut may run, as shares of the width. */
const NEAREST = 0.04;
const FARTHEST = 0.25;
/** Half the band the light changes over in, less than `NEAREST` so the middle is the repaired picture alone. */
const LIGHT_BAND = 0.033;
/** Half the band the detail changes over in. */
const DETAIL_BAND = 0.0015;
/** What one step of a cut costs where the pictures agree, so it takes no detour for noise. */
const STEP_COST = 20;

/**
 * Read the PPM vips writes.
 * @param bytes - The file.
 * @returns Its pixels, or null when it is not 8-bit RGB of the size it states.
 */
export function readPpm(bytes: Buffer): Rgb | null {
  const header = /^P6\s(?:#[^\n]*\n|\s)*(\d+)\s+(\d+)\s+255\s/u.exec(bytes.toString("latin1", 0, 512));
  if (header === null) return null;
  const width = Number(header[1]);
  const height = Number(header[2]);
  const data = new Uint8Array(bytes.subarray(header[0].length));
  return data.length === width * height * 3 ? { width, height, data } : null;
}

/**
 * Write pixels as a PPM, which vips reads.
 * @param picture - The pixels.
 * @returns The file.
 */
export function writePpm(picture: Rgb): Buffer {
  return Buffer.concat([Buffer.from(`P6\n${picture.width} ${picture.height}\n255\n`), picture.data]);
}

/**
 * How far the repaired picture is from the kept one, reduced to the search size.
 * @param kept - The kept picture.
 * @param repaired - The repaired one, of the same size.
 * @param width - The reduced width.
 * @param height - The reduced height.
 * @returns The mean difference of each cell, three channels a cell.
 */
function reducedDifference(kept: Rgb, repaired: Rgb, width: number, height: number): Float32Array {
  const sums = new Float32Array(width * height * 3);
  const counts = new Uint32Array(width * height);
  for (let y = 0, i = 0; y < kept.height; y++) {
    const cellRow = Math.floor((y * height) / kept.height) * width;
    for (let x = 0; x < kept.width; x++, i += 3) {
      const cell = cellRow + Math.floor((x * width) / kept.width);
      counts[cell]! += 1;
      for (let c = 0; c < 3; c++) sums[cell * 3 + c]! += repaired.data[i + c]! - kept.data[i + c]!;
    }
  }
  return sums.map((sum, i) => sum / counts[Math.floor(i / 3)]!);
}

/**
 * The path from top to bottom where the pictures agree most.
 * @param apart - How far apart they are, each cell taking in its neighbours so a cut keeps clear of an edge.
 * @param width - Its width.
 * @param height - Its height.
 * @param from - The first column it may use.
 * @param to - The column after the last.
 * @returns Its column in each row.
 */
function cutPath(apart: Float32Array, width: number, height: number, from: number, to: number): number[] {
  const span = to - from;
  const cameFrom: Uint16Array[] = [];
  let total = new Float64Array(span);
  for (let y = 0; y < height; y++) {
    const next = new Float64Array(span);
    const back = new Uint16Array(span);
    for (let x = 0; x < span; x++) {
      let best = x;
      if (x > 0 && total[x - 1]! < total[best]!) best = x - 1;
      if (x < span - 1 && total[x + 1]! < total[best]!) best = x + 1;
      const at = (y * width + from + x) * 3;
      next[x] = total[best]! + STEP_COST + apart[at]! ** 2 + apart[at + 1]! ** 2 + apart[at + 2]! ** 2;
      back[x] = best;
    }
    total = next;
    cameFrom.push(back);
  }
  const path = new Array<number>(height);
  let x = total.indexOf(Math.min(...total));
  for (let y = height - 1; y >= 0; y--) {
    path[y] = from + x;
    x = cameFrom[y]![x]!;
  }
  return path;
}

/**
 * Average each cell with those around it.
 * @param of - The cells, three channels each.
 * @param width - Its width.
 * @param height - Its height.
 * @param radius - How far each cell is averaged over.
 * @param passes - How many times over; one leaves corners a plain wall shows.
 * @returns The averaged cells.
 */
function smoothed(of: Float32Array, width: number, height: number, radius: number, passes: number): Float32Array {
  let current = of;
  const ways = [[width, 3, height, width * 3], [height, width * 3, width, 3]] as const;
  for (const [count, stride, lines, lineStride] of Array.from({ length: passes }, () => ways).flat()) {
    const next = new Float32Array(current.length);
    for (let line = 0; line < lines; line++) {
      for (let c = 0; c < 3; c++) {
        const start = line * lineStride + c;
        let sum = 0;
        let held = 0;
        for (let k = -radius; k < count; k++) {
          if (k + radius < count) { sum += current[start + (k + radius) * stride]!; held++; }
          if (k - radius - 1 >= 0) { sum -= current[start + (k - radius - 1) * stride]!; held--; }
          if (k >= 0) next[start + k * stride] = sum / held;
        }
      }
    }
    current = next;
  }
  return current;
}

/**
 * Where a place on the full picture falls between two cells of the reduced one.
 * @param at - The pixel.
 * @param size - The full size.
 * @param reduced - The reduced size.
 * @returns The two cells and the second's share.
 */
function between(at: number, size: number, reduced: number): [number, number, number] {
  const place = Math.min(reduced - 1, Math.max(0, ((at + 0.5) * reduced) / size - 0.5));
  const first = Math.floor(place);
  return [first, Math.min(reduced - 1, first + 1), place - first];
}

/**
 * How much of the repaired picture shows at a distance inside a cut.
 * @param inside - The distance, negative outside it.
 * @param half - Half the band it changes over in.
 * @returns From 0 to 1.
 */
function share(inside: number, half: number): number {
  return Math.min(1, Math.max(0, 0.5 + inside / (2 * half)));
}

/**
 * Lay the repaired middle into the kept picture.
 * @param kept - The picture the repair was made from, its seam in the middle.
 * @param repaired - The repaired picture, of the same size.
 * @returns The kept picture with the strip about its middle taken from the repaired one.
 */
export function joinRepaired(kept: Rgb, repaired: Rgb): Rgb {
  const { width, height } = kept;
  const cellsAcross = Math.min(SEARCH_WIDTH, width);
  const cellsDown = Math.min(SEARCH_HEIGHT, height);
  const difference = reducedDifference(kept, repaired, cellsAcross, cellsDown);
  const [far, near] = [FARTHEST, NEAREST].map((part) => Math.round(part * cellsAcross)) as [number, number];
  const middle = Math.floor(cellsAcross / 2);
  const apart = smoothed(difference.map(Math.abs), cellsAcross, cellsDown, 1, 1);
  const start = cutPath(apart, cellsAcross, cellsDown, middle - far, middle - near);
  const end = cutPath(apart, cellsAcross, cellsDown, middle + near, middle + far);
  const light = smoothed(difference, cellsAcross, cellsDown, Math.round(cellsAcross / 60), 2);

  const lightBand = LIGHT_BAND * width;
  const detailBand = Math.max(1, DETAIL_BAND * width);
  const scale = width / cellsAcross;
  const across = Array.from({ length: width }, (_, x) => between(x, width, cellsAcross));
  const data = Uint8Array.from(kept.data);
  for (let y = 0; y < height; y++) {
    const [above, below, down] = between(y, height, cellsDown);
    const startsAt = (start[above]! * (1 - down) + start[below]! * down + 0.5) * scale;
    const endsAt = (end[above]! * (1 - down) + end[below]! * down + 0.5) * scale;
    const last = Math.min(width - 1, Math.floor(endsAt + lightBand));
    for (let x = Math.max(0, Math.ceil(startsAt - lightBand)); x <= last; x++) {
      const inside = Math.min(x - startsAt, endsAt - x);
      const detail = share(inside, detailBand);
      const lit = share(inside, lightBand) - detail;
      const [left, right, along] = across[x]!;
      const at = (y * width + x) * 3;
      for (let c = 0; c < 3; c++) {
        const own = kept.data[at + c]!;
        const change =
          lit === 0 ? 0
            : (light[(above * cellsAcross + left) * 3 + c]! * (1 - along) + light[(above * cellsAcross + right) * 3 + c]! * along) * (1 - down) +
              (light[(below * cellsAcross + left) * 3 + c]! * (1 - along) + light[(below * cellsAcross + right) * 3 + c]! * along) * down;
        data[at + c] = Math.min(255, Math.max(0, Math.round(own + detail * (repaired.data[at + c]! - own) + lit * change)));
      }
    }
  }
  return { width, height, data };
}
