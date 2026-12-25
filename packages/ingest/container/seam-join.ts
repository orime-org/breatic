// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Laying the repaired middle of a rolled panorama into the picture it was
 * repaired from (inner#1696).
 *
 * The model that repairs a seam redraws the whole picture, so its own left and
 * right edges, the front of the panorama once rolled back, no longer meet.
 * Only the strip about the middle is taken from it. The two pictures are
 * joined as a panorama is stitched, each side on its own: the repaired picture
 * is moved to where its things stand in the kept one, what the light changed
 * by as a whole is left out of the comparison, and the cut runs along the path
 * where the two then agree most, so a thing is there once. Lines crossing the
 * cut are then met up or down, height by height: sideways each side stays one
 * move, or upright things would bend. The detail changes
 * over at the cut; what is left of the light there fades out inside it.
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
/** How far the repair is taken to have moved things, in cells of the search. */
const REACH_ACROSS = 14;
const REACH_DOWN = 5;
/** The most one place says against a move, so a thing only one picture has does not decide it. */
const MOVE_COST_CAP = 40;
/** How far up or down the lines crossing a cut are met past that, in cells, and the finest step they are met by. */
const SETTLE_REACH = 4;
const SETTLE_STEP = 0.25;
/** Every how many rows that is looked at, and how far above, below and beside the cut each look goes. */
const SETTLE_EVERY = 4;
const SETTLE_AROUND = 12;
/** How many rows a look counts for, and how sure of its lines it must be to weigh against staying put. */
const SETTLE_ROWS = 10;
const SETTLE_SURE = 0.02;
/** What a difference in edges weighs against one in colour, so a cut keeps off lines that do not meet. */
const EDGE_WEIGHT = 4;
/** How many rows up and down the light at a cut is taken over. */
const LIGHT_ROWS = 6;
/** The band inside a cut its light fades out over, and half the band the detail changes over in, as shares of the width. */
const LIGHT_BAND = 0.1;
const DETAIL_BAND = 0.0015;

/** Three channels a place, row by row. */
interface Plane {
  width: number;
  height: number;
  data: ArrayLike<number>;
}

/** How one side is joined. */
interface Side {
  /** The cut's column in each row of the search. */
  path: number[];
  /** What the cut runs through, the less the better. */
  cost: number;
  /** Where the repaired picture has what the kept one has here, in cells away; how far down, by row. */
  across: number;
  down: number[];
  /** How much lighter the repaired picture is at the cut, each row, by channel. */
  light: number[][];
}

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
 * Reduce a picture to the search size.
 * @param picture - The picture.
 * @param width - The reduced width.
 * @param height - The reduced height.
 * @returns The mean of each cell.
 */
function reduced(picture: Rgb, width: number, height: number): Plane {
  const sums = new Float32Array(width * height * 3);
  const counts = new Uint32Array(width * height);
  for (let y = 0, i = 0; y < picture.height; y++) {
    const cellRow = Math.floor((y * height) / picture.height) * width;
    for (let x = 0; x < picture.width; x++, i += 3) {
      const cell = cellRow + Math.floor((x * width) / picture.width);
      counts[cell]! += 1;
      for (let c = 0; c < 3; c++) sums[cell * 3 + c]! += picture.data[i + c]!;
    }
  }
  return { width, height, data: sums.map((sum, i) => sum / counts[Math.floor(i / 3)]!) };
}

/**
 * What a picture has between its pixels, its own edge past the edge.
 * @param of - The picture.
 * @param x - How far across.
 * @param y - How far down.
 * @param channel - The channel.
 * @returns The level.
 */
function levelAt(of: Plane, x: number, y: number, channel: number): number {
  const across = Math.min(of.width - 1, Math.max(0, x));
  const down = Math.min(of.height - 1, Math.max(0, y));
  const left = Math.floor(across);
  const above = Math.floor(down);
  const at = (above * of.width + left) * 3 + channel;
  const right = left + 1 < of.width ? 3 : 0;
  const below = above + 1 < of.height ? of.width * 3 : 0;
  const along = across - left;
  const upper = of.data[at]! * (1 - along) + of.data[at + right]! * along;
  const lower = of.data[at + below]! * (1 - along) + of.data[at + below + right]! * along;
  return upper + (lower - upper) * (down - above);
}

/**
 * The middle one of some numbers.
 * @param of - The numbers.
 * @returns The median; 0 for none.
 */
function median(of: readonly number[]): number {
  return Float32Array.from(of).sort()[of.length >> 1] ?? 0;
}

/**
 * Where the repaired picture has what the kept one has between two columns: the move the two agree best at.
 * @param kept - The kept picture, reduced.
 * @param repaired - The repaired one.
 * @param from - The first column.
 * @param to - The column after the last.
 * @returns How far across and down, between cells too.
 */
function moveOf(kept: Plane, repaired: Plane, from: number, to: number): [number, number] {
  const known = new Map<string, number>();
  /**
   * How badly the two agree at a move, whatever the light changed by.
   * @param across - How far across.
   * @param down - How far down.
   * @returns The sum over every other row.
   */
  const costOf = (across: number, down: number): number => {
    const key = `${across},${down}`;
    const held = known.get(key);
    if (held !== undefined) return held;
    let cost = 0;
    for (let c = 0; c < 3; c++) {
      const apart: number[] = [];
      for (let y = REACH_DOWN; y < kept.height - REACH_DOWN; y += 2) {
        for (let x = from; x < to; x++) apart.push(repaired.data[((y + down) * kept.width + x + across) * 3 + c]! - kept.data[(y * kept.width + x) * 3 + c]!);
      }
      const whole = median(apart);
      for (const one of apart) cost += Math.min(MOVE_COST_CAP, Math.abs(one - whole));
    }
    known.set(key, cost);
    return cost;
  };
  let across = 0;
  let down = 0;
  /**
   * Take a move when it is better than the best so far.
   * @param x - How far across.
   * @param y - How far down.
   */
  const tryMove = (x: number, y: number): void => {
    if (costOf(x, y) < costOf(across, down)) [across, down] = [x, y];
  };
  for (let x = -REACH_ACROSS; x <= REACH_ACROSS; x++) tryMove(x, 0);
  for (let y = -REACH_DOWN; y <= REACH_DOWN; y++) tryMove(across, y);
  const found = across;
  for (let x = Math.max(-REACH_ACROSS, found - 3); x <= Math.min(REACH_ACROSS, found + 3); x++) tryMove(x, down);
  /**
   * How far past the best cell the best place lies, from the cells either side of it.
   * @param before - The cost one cell before.
   * @param after - The cost one cell after.
   * @returns From -0.5 to 0.5.
   */
  const past = (before: number, after: number): number => {
    const bend = before + after - 2 * costOf(across, down);
    return bend > 0 ? (before - after) / (2 * bend) : 0;
  };
  return [
    across + (Math.abs(across) < REACH_ACROSS ? past(costOf(across - 1, down), costOf(across + 1, down)) : 0),
    down + (Math.abs(down) < REACH_DOWN ? past(costOf(across, down - 1), costOf(across, down + 1)) : 0),
  ];
}

/**
 * The path from top to bottom through the least of something.
 * @param through - What each cell costs.
 * @param width - Its width.
 * @param height - Its height.
 * @param from - The first column it may use.
 * @param to - The column after the last.
 * @returns Its column in each row, and what it went through.
 */
function cutPath(through: Float32Array, width: number, height: number, from: number, to: number): Pick<Side, "path" | "cost"> {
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
      next[x] = total[best]! + through[y * width + from + x]!;
      back[x] = best;
    }
    total = next;
    cameFrom.push(back);
  }
  const path = new Array<number>(height);
  const cost = Math.min(...total);
  let x = total.indexOf(cost);
  for (let y = height - 1; y >= 0; y--) {
    path[y] = from + x;
    x = cameFrom[y]![x]!;
  }
  return { path, cost };
}

/**
 * Cut one side with the repaired picture moved.
 * @param kept - The kept picture, reduced.
 * @param repaired - The repaired one.
 * @param from - The first column the cut may use.
 * @param to - The column after the last.
 * @param across - How far across the repaired picture has what the kept one has here.
 * @param down - How far down, by row.
 * @returns The side.
 */
function cutSide(kept: Plane, repaired: Plane, from: number, to: number, across: number, down: number[]): Side {
  const { width, height } = kept;
  const difference = Float32Array.from(kept.data, (own, i) => {
    const cell = Math.floor(i / 3);
    const y = Math.floor(cell / width);
    return levelAt(repaired, (cell % width) + across, y + down[y]!, i % 3) - own;
  });
  const whole = [0, 1, 2].map((c) => median(Array.from({ length: height * (to - from) }, (_, i) => difference[(Math.floor(i / (to - from)) * width + from + (i % (to - from))) * 3 + c]!)));
  const apart = new Float32Array(width * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      for (let c = 0; c < 3; c++) {
        const at = (y * width + x) * 3 + c;
        const own = difference[at]!;
        const sideways = x + 1 < width ? difference[at + 3]! - own : 0;
        const downwards = y + 1 < height ? difference[at + width * 3]! - own : 0;
        apart[y * width + x]! += (own - whole[c]!) ** 2 + EDGE_WEIGHT * (sideways ** 2 + downwards ** 2);
      }
    }
  }
  // Each cell takes in its neighbours, so a cut keeps clear of an edge.
  const around = apart.map((_, cell) => {
    const x = cell % width;
    const y = Math.floor(cell / width);
    let sum = 0;
    for (let row = Math.max(0, y - 1); row <= Math.min(height - 1, y + 1); row++) for (let column = Math.max(0, x - 1); column <= Math.min(width - 1, x + 1); column++) sum += apart[row * width + column]!;
    return sum;
  });
  const { path, cost } = cutPath(around, width, height, from, to);
  /**
   * The rows about one.
   * @param of - Something of each row.
   * @param y - The row.
   * @returns What they hold.
   */
  const rowsAbout = <T>(of: readonly T[], y: number): T[] => of.slice(Math.max(0, y - LIGHT_ROWS), y + LIGHT_ROWS + 1);
  const atCut = path.map((x, y) => [0, 1, 2].map((c) => difference[(y * width + x) * 3 + c]!));
  const steady = atCut.map((_, y) => [0, 1, 2].map((c) => median(rowsAbout(atCut, y).map((level) => level[c]!))));
  const light = steady.map((_, y) => [0, 1, 2].map((c) => rowsAbout(steady, y).reduce((sum, level) => sum + level[c]!, 0) / rowsAbout(steady, y).length));
  return { path, cost, across, down, light };
}

/**
 * Meet the lines crossing a cut up or down, height by height.
 * @param kept - The kept picture, reduced.
 * @param repaired - The repaired one.
 * @param side - The side as it is cut.
 * @returns How far down the repaired picture has what the kept one has, by row.
 */
function settledDown(kept: Plane, repaired: Plane, side: Side): number[] {
  const looks: { row: number; by: number; sure: number }[] = [];
  for (let row = 0; row < kept.height; row += SETTLE_EVERY) {
    /**
     * How badly the two agree about the cut here, whatever the light changed by.
     * @param by - How much further down.
     * @returns The mean over the places looked at.
     */
    const costOf = (by: number): number => {
      let cost = 0;
      let places = 0;
      for (let c = 0; c < 3; c++) {
        const apart: number[] = [];
        for (let y = Math.max(0, row - SETTLE_AROUND); y <= Math.min(kept.height - 1, row + SETTLE_AROUND); y++) {
          for (let x = Math.max(0, side.path[y]! - SETTLE_AROUND); x <= Math.min(kept.width - 1, side.path[y]! + SETTLE_AROUND); x++) {
            apart.push(levelAt(repaired, x + side.across, y + side.down[y]! + by, c) - kept.data[(y * kept.width + x) * 3 + c]!);
          }
        }
        const whole = median(apart);
        for (const one of apart) cost += Math.min(MOVE_COST_CAP, Math.abs(one - whole));
        places += apart.length;
      }
      return cost / places;
    };
    let by = 0;
    let least = costOf(0);
    for (let step = 2; step >= SETTLE_STEP; step /= 2) {
      for (const way of [-step, step]) {
        for (let cost = costOf(by + way); cost < least && Math.abs(by + way) <= SETTLE_REACH; cost = costOf(by + way)) {
          by += way;
          least = cost;
        }
      }
    }
    // A plain wall agrees as well a cell away, and says nothing of where its lines are.
    looks.push({ row, by, sure: Math.max(0, Math.min(costOf(by - 1), costOf(by + 1)) - least) });
  }
  return side.down.map((down, y) => {
    let sum = 0;
    let weight = SETTLE_SURE;
    for (const { row, by, sure } of looks) {
      const counts = sure * Math.exp(-(((row - y) / SETTLE_ROWS) ** 2));
      sum += counts * by;
      weight += counts;
    }
    return down + sum / weight;
  });
}

/**
 * Join one side the way the cut runs best: a plain wall says nothing sure of a move, so staying put is tried too.
 * @param kept - The kept picture, reduced.
 * @param repaired - The repaired one.
 * @param from - The first column the cut may use.
 * @param to - The column after the last.
 * @returns The side.
 */
function joinSide(kept: Plane, repaired: Plane, from: number, to: number): Side {
  const [across, down] = moveOf(kept, repaired, from, to);
  const still = cutSide(kept, repaired, from, to, 0, new Array<number>(kept.height).fill(0));
  const moved = cutSide(kept, repaired, from, to, across, new Array<number>(kept.height).fill(down));
  const best = moved.cost < still.cost ? moved : still;
  const settled = cutSide(kept, repaired, from, to, best.across, settledDown(kept, repaired, best));
  return settled.cost < best.cost ? settled : best;
}

/**
 * Where a row of the full picture falls between two rows of the reduced one.
 * @param at - The row.
 * @param size - The full height.
 * @param cells - The reduced height.
 * @returns The two rows and the second's share.
 */
function between(at: number, size: number, cells: number): [number, number, number] {
  const place = Math.min(cells - 1, Math.max(0, ((at + 0.5) * cells) / size - 0.5));
  const first = Math.floor(place);
  return [first, Math.min(cells - 1, first + 1), place - first];
}

/**
 * How much is left of something that fades out over a band, level at both ends.
 * @param along - How far along the band, 0 at its start and 1 at its end.
 * @returns From 1 to 0.
 */
function fading(along: number): number {
  const at = Math.min(1, Math.max(0, along));
  return 1 - at * at * (3 - 2 * at);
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
  const [small, smallRepaired] = [reduced(kept, cellsAcross, cellsDown), reduced(repaired, cellsAcross, cellsDown)];
  const [far, near] = [FARTHEST, NEAREST].map((part) => Math.round(part * cellsAcross)) as [number, number];
  const middle = Math.floor(cellsAcross / 2);
  const start = joinSide(small, smallRepaired, middle - far, middle - near);
  const end = joinSide(small, smallRepaired, middle + near, middle + far);

  const detailBand = Math.max(1, DETAIL_BAND * width);
  const [scale, scaleDown] = [width / cellsAcross, height / cellsDown];
  // One side's move turns into the other's between the cuts, the same in every row, so an upright line stays one.
  const turnsFrom = (Math.max(...start.path) + 1) * scale + detailBand;
  const turnsTo = Math.min(...end.path) * scale - detailBand;
  const data = Uint8Array.from(kept.data);
  for (let y = 0; y < height; y++) {
    const [above, below, down] = between(y, height, cellsDown);
    const [startsAt, endsAt] = [start, end].map(({ path }) => (path[above]! * (1 - down) + path[below]! * down + 0.5) * scale) as [number, number];
    const [startLight, endLight] = [start, end].map(({ light }) => [0, 1, 2].map((c) => light[above]![c]! * (1 - down) + light[below]![c]! * down)) as [number[], number[]];
    const [startDown, endDown] = [start, end].map((side) => side.down[above]! * (1 - down) + side.down[below]! * down) as [number, number];
    // No wider than the strip, so neither side's light is left over at the other's cut.
    const lightBand = Math.min(LIGHT_BAND * width, endsAt - startsAt);
    const last = Math.min(width - 1, Math.floor(endsAt + detailBand));
    for (let x = Math.max(0, Math.ceil(startsAt - detailBand)); x <= last; x++) {
      const shown = Math.min(1, 0.5 + Math.min(x - startsAt, endsAt - x) / (2 * detailBand));
      const [startLeft, endLeft] = [fading((x - startsAt) / lightBand), fading((endsAt - x) / lightBand)];
      const startMove = fading((x - turnsFrom) / (turnsTo - turnsFrom));
      const fromX = x + (start.across * startMove + end.across * (1 - startMove)) * scale;
      const fromY = y + (startDown * startMove + endDown * (1 - startMove)) * scaleDown;
      const at = (y * width + x) * 3;
      for (let c = 0; c < 3; c++) {
        const own = kept.data[at + c]!;
        const drawn = levelAt(repaired, fromX, fromY, c) - startLight[c]! * startLeft - endLight[c]! * endLeft;
        data[at + c] = Math.min(255, Math.max(0, Math.round(own + shown * (drawn - own))));
      }
    }
  }
  return { width, height, data };
}
