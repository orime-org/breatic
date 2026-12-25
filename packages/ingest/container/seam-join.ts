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
 * cut are then met up or down where it really runs, the whole cut worked out at
 * once: a line takes its neighbours along and a plain wall follows the lines
 * about it. Sideways each side stays one move, or upright things would bend.
 * The detail changes over at the cut; what is left of the light there fades out
 * inside it.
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
/** How far up or down the lines crossing a cut are met past that, in cells, and into how many steps a cell is cut. */
const MEET_REACH = 5;
const MEET_STEPS = 5.65;
/** How far beside the cut, and above and below a row, its lines are looked at, in cells. */
const MEET_BESIDE = 3.5;
const MEET_ABOUT = 3.3;
/** How strong the edges of a row are when it counts in full, and the share under which it says nothing. */
const MEET_EDGE = 6;
const MEET_LEAST = 0.05;
/** What it costs to stand elsewhere than the row above, by the step squared, how many steps at most, and to move at all. */
const BEND_COST = 0.1;
const BEND_MOST = 4;
const MOVED_COST = 0.0004;
/** The width up to which edges are taken over a pixel each way; a wider picture's are taken over as much more. */
const EDGE_WIDTH = 1448;
/** How little the cost about a place may bend for it to say where between two places the best one lies. */
const FLAT = 1e-4;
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

/** A picture's level lines at its full size, one number a pixel. */
interface Lines {
  width: number;
  height: number;
  levels: Float32Array;
}

/** What a side is joined from. */
interface Searched {
  small: Plane;
  lines: Lines;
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
 * How far past the best place looked at the best one lies, from the cost of the places either side of it.
 * @param before - The cost one place before.
 * @param least - Its own cost.
 * @param after - The cost one place after.
 * @returns From -0.5 to 0.5.
 */
function pastLeast(before: number, least: number, after: number): number {
  const bend = before + after - 2 * least;
  return bend > FLAT ? Math.max(-0.5, Math.min(0.5, (before - after) / (2 * bend))) : 0;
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
  return [
    across + (Math.abs(across) < REACH_ACROSS ? pastLeast(costOf(across - 1, down), costOf(across, down), costOf(across + 1, down)) : 0),
    down + (Math.abs(down) < REACH_DOWN ? pastLeast(costOf(across, down - 1), costOf(across, down), costOf(across, down + 1)) : 0),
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
 * How much lighter a picture gets downwards at each place, at its full size: its level lines, whatever its light.
 * @param picture - The picture.
 * @returns The level of each pixel; 0 along the picture's own border.
 */
function linesOf(picture: Rgb): Lines {
  const { width, height, data } = picture;
  const by = Math.max(1, Math.round(width / EDGE_WIDTH));
  const grey = new Float32Array(width * height);
  for (let i = 0; i < grey.length; i++) grey[i] = data[i * 3]! * 0.3 + data[i * 3 + 1]! * 0.59 + data[i * 3 + 2]! * 0.11;
  const levels = new Float32Array(width * height);
  for (let y = by; y < height - by; y++) {
    for (let x = by; x < width - by; x++) {
      let change = 0;
      for (const beside of [-by, 0, by]) change += grey[(y + by) * width + x + beside]! - grey[(y - by) * width + x + beside]!;
      levels[y * width + x] = change / 3;
    }
  }
  return { width, height, levels };
}

/**
 * Meet the lines crossing a cut up or down, the whole cut at once: the moves that agree best with the lines at each
 * row while bending least from one row to the next.
 * @param kept - The kept picture's lines.
 * @param repaired - The repaired one's.
 * @param side - The side as it is cut.
 * @returns How far down the repaired picture has what the kept one has, by row.
 */
function metDown(kept: Lines, repaired: Lines, side: Side): number[] {
  const { width, height } = kept;
  const rows = side.down.length;
  const [across, down] = [width / Math.min(SEARCH_WIDTH, width), height / rows];
  const step = down / MEET_STEPS;
  const reach = Math.round(MEET_REACH * MEET_STEPS);
  const [beside, about] = [Math.round(MEET_BESIDE * across), Math.round(MEET_ABOUT * down)];
  const stride = Math.max(1, Math.round(across / 3));
  /**
   * The lines about a place.
   * @param of - The picture's.
   * @param x - Its column.
   * @param y - Its row, which may lie between two.
   * @returns The levels, 0 past the picture.
   */
  const linesAbout = (of: Lines, x: number, y: number): number[] => {
    const levels: number[] = [];
    const top = Math.floor(y);
    const part = y - top;
    for (let row = top - about; row <= top + about; row++) {
      for (let column = x - beside; column <= x + beside; column += stride) {
        // The last row holds no lines, so leaving it out loses nothing.
        const inside = row >= 0 && column >= 0 && row < height - 1 && column < width;
        levels.push(inside ? of.levels[row * width + column]! * (1 - part) + of.levels[(row + 1) * width + column]! * part : 0);
      }
    }
    return levels;
  };
  const costs = side.path.map((cell, row) => {
    const x = Math.round((cell + 0.5) * across);
    const y = Math.round((row + 0.5) * down);
    const own = linesAbout(kept, x, y);
    const strength = own.reduce((sum, level) => sum + level * level, 0);
    const counts = Math.min(1, Math.sqrt(strength / own.length) / MEET_EDGE);
    return Float64Array.from({ length: 2 * reach + 1 }, (_, move) => {
      const moved = MOVED_COST * Math.abs(move - reach);
      if (counts <= MEET_LEAST) return moved;
      const drawn = linesAbout(repaired, x + Math.round(side.across * across), y + side.down[row]! * down + (move - reach) * step);
      let alike = 0;
      let drawnStrength = 0;
      for (let i = 0; i < own.length; i++) {
        alike += own[i]! * drawn[i]!;
        drawnStrength += drawn[i]! * drawn[i]!;
      }
      // Squared, so a likeness that is only partly there says little; the places counted are added to both, so faint
      // noise is not taken for a line.
      const likeness = Math.max(0, alike / Math.sqrt((strength + own.length) * (drawnStrength + own.length)));
      return moved + counts * (1 - likeness ** 2);
    });
  });

  let total = costs[0]!;
  const cameFrom: Uint16Array[] = [];
  for (const cost of costs.slice(1)) {
    const back = new Uint16Array(cost.length);
    total = cost.map((own, move) => {
      let least = Infinity;
      for (let from = Math.max(0, move - BEND_MOST); from <= Math.min(cost.length - 1, move + BEND_MOST); from++) {
        const through = total[from]! + BEND_COST * (move - from) ** 2;
        if (through < least) [least, back[move]] = [through, from];
      }
      return own + least;
    });
    cameFrom.push(back);
  }
  const moves = new Array<number>(rows);
  let move = total.indexOf(Math.min(...total));
  for (let row = rows - 1; row >= 0; row--) {
    const cost = costs[row]!;
    moves[row] = move + (move > 0 && move < cost.length - 1 ? pastLeast(cost[move - 1]!, cost[move]!, cost[move + 1]!) : 0);
    if (row > 0) move = cameFrom[row - 1]![move]!;
  }
  return side.down.map((whole, row) => {
    const near = moves.slice(Math.max(0, row - 2), row + 3);
    return whole + (near.reduce((sum, one) => sum + one, 0) / near.length - reach) / MEET_STEPS;
  });
}

/**
 * Join one side the way the cut runs best: a plain wall says nothing sure of a move, so staying put is tried too.
 * @param kept - The kept picture, reduced, and its lines.
 * @param repaired - The repaired one's.
 * @param from - The first column the cut may use.
 * @param to - The column after the last.
 * @returns The side.
 */
function joinSide(kept: Searched, repaired: Searched, from: number, to: number): Side {
  const rows = kept.small.height;
  const [across, down] = moveOf(kept.small, repaired.small, from, to);
  const still = cutSide(kept.small, repaired.small, from, to, 0, new Array<number>(rows).fill(0));
  const moved = cutSide(kept.small, repaired.small, from, to, across, new Array<number>(rows).fill(down));
  const side = moved.cost < still.cost ? moved : still;
  const met = metDown(kept.lines, repaired.lines, side);
  // The cut moves on to where the lines now meet, and they are met again where it then runs, from the side's own even
  // move: from lines already bent, only what they bend further would be paid for.
  const next = cutSide(kept.small, repaired.small, from, to, side.across, met);
  return next.cost < side.cost ? { ...next, down: metDown(kept.lines, repaired.lines, { ...next, down: side.down }) } : { ...side, down: met };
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
  const [own, drawnAnew] = [kept, repaired].map((of) => ({ small: reduced(of, cellsAcross, cellsDown), lines: linesOf(of) })) as [Searched, Searched];
  const [far, near] = [FARTHEST, NEAREST].map((part) => Math.round(part * cellsAcross)) as [number, number];
  const middle = Math.floor(cellsAcross / 2);
  const start = joinSide(own, drawnAnew, middle - far, middle - near);
  const end = joinSide(own, drawnAnew, middle + near, middle + far);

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
