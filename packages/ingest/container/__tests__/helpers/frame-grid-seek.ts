// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Seeking to a grid slot in the original (inner#1306 test plan §65.3 R03, R04; frames-split design §7.16 工具源为原片 row,
 * §7.17 抽帧解码 row, §5.4 估算 row).
 *
 * A recipe reads slot i of the original by seeking (`-copyts -seek_timestamp 1 -noaccurate_seek -ss`) to one frame before
 * the slot's source position, or from the file's start when that position is earlier than the earliest keyframe packet
 * time plus max(largest keyframe interval, 3/23 s); it checks the first decoded frame's slot and backs off by doubling when
 * it landed late. Every slot read alone, and every 7-slot chunk, must be the whole-file decode's slot (the method of the
 * maintainers' frame-grid sample set, its `seek/check.py`). The samples are the ones FFmpeg's CLI seek gets wrong near the
 * start: Xvid with B-frames in AVI (frames 0–12 decode from a non-keyframe after `-ss 0`), an MP4 cut mid-GOP whose first
 * keyframe the edit list discards (-0.36 s), a TS starting at 1.48 s, negative CTS offsets, video starting after audio,
 * open GOPs, keyframe intervals shorter than 3/23 s (`x50g5.avi`, `x60g6.avi`), and single-keyframe files.
 *
 * Each sample has a test file of its own (`frame-grid-seek-*.node.test.ts`), so the CI media job can split the samples
 * across its shards.
 */
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { resolveVideoColorMatrix } from "@ingest/container/physical-video-probe.js";
import { FIXTURES, expectSlot, gridOf, oracleFrames, produce, rawFrames, run, stubContainerFetch, type GridFacts } from "./frame-grid-harness.js";

const SOURCE = "10000000-0000-4000-8000-000000000001";
/** At most this many outputs per planned job (`MINI_TOOL_JOB_MAX_OUTPUTS`). */
const PER_JOB = 8;
/** The chunk length of the sample set's check. */
const CHUNK = 7;

/** The samples and the grid rate the sample set's rate table gives each (the nominal rate; `slides.mp4` 30). */
const SAMPLES: Record<string, [number, number]> = {
  "avi_xvid_bf.avi": [25, 1], "elst.mp4": [25, 1], "ts14.m2t": [25, 1], "negcts.mp4": [25, 1], "vlate.mp4": [25, 1], "opengop.mp4": [25, 1],
  "hevc_open.mp4": [60000, 1001], "avi_h264_12_5.avi": [25, 2],
  "x50g5.avi": [50, 1], "x60g6.avi": [60, 1], "avi_h264_bf.avi": [30000, 1001], "ts_h264.m2t": [30000, 1001], "slides.mp4": [30, 1],
};

/** The describe titles of the two rows of the test plan. */
export const R03 = "R03 a seek near the start of a hard sample (§7.16)";
export const R04 = "R04 keyframes closer than 3/23 s, and a single keyframe (§7.16)";

/** One sample's grid, colour matrix and whole-file decode, and its reads against them. */
export interface SeekSample {
  /** The sample's grid facts, read once before its cases. */
  facts: () => GridFacts;
  /** Read slots one by one with `frame` recipes and expect each to be the oracle's. */
  readFrames: (slots: readonly number[]) => Promise<void>;
  /** Read slot ranges with lossless `chunk_encode` recipes, each CHUNK slots or to the end, and expect every frame to be the oracle's. */
  readChunks: (starts: readonly number[]) => Promise<void>;
  /** Every slot, or for a long sample every tenth plus the last five. */
  slots: () => number[];
  /** Two tilings of the sample, from 0 and from 3, so chunks start at every phase of a GOP. */
  chunkStarts: () => number[];
}

/**
 * Split a list into jobs.
 * @param list - The items.
 * @returns Groups of at most PER_JOB.
 */
function jobs<T>(list: readonly T[]): T[][] {
  return Array.from({ length: Math.ceil(list.length / PER_JOB) }, (_, at) => list.slice(at * PER_JOB, (at + 1) * PER_JOB));
}

/**
 * Read one sample's grid and whole-file decode before its cases, and stub the container's fetch before each.
 * @param name - The sample, a key of SAMPLES.
 * @returns The sample's reads.
 * @throws {Error} When the name is not a known sample.
 */
export function useSeekSample(name: string): SeekSample {
  const fps = SAMPLES[name];
  if (!fps) throw new Error(`unknown frame-grid seek sample ${name}`);
  const path = join(FIXTURES, name);
  let state: { facts: GridFacts; matrix: string; oracle: Buffer[]; dir: string } | undefined;

  beforeAll(async () => {
    const dir = await mkdtemp(join(tmpdir(), "frame-grid-seek-"));
    // The check reads the video only, as `seek/check.py` does: frameCount = V.
    const read = await gridOf(path, { numerator: fps[0], denominator: fps[1] }, false);
    const streams = JSON.parse((await run("ffprobe", ["-v", "error", "-select_streams", "v:0", "-show_streams", "-of", "json", path])).stdout) as { streams: Record<string, unknown>[] };
    state = { facts: read, matrix: resolveVideoColorMatrix(streams.streams[0]!), oracle: await oracleFrames(path, read.grid), dir };
  }, 300_000);
  beforeEach(() => { stubContainerFetch(); });

  /**
   * The state read before the cases.
   * @returns The sample's facts, matrix, oracle and scratch directory.
   * @throws {Error} When called before the sample was read.
   */
  const loaded = (): NonNullable<typeof state> => {
    if (!state) throw new Error(`frame-grid seek sample ${name} was not read`);
    return state;
  };

  return {
    facts: () => loaded().facts,
    readFrames: async (slots) => {
      const { facts: read, matrix, oracle, dir } = loaded();
      for (const group of jobs(slots)) {
        const pngs = await produce({ [SOURCE]: path }, group.map((frameIndex) => ({
          recipe: { kind: "frame", inputId: SOURCE, grid: read.grid, source: read.source, frameIndex,
            target: { width: read.width, height: read.height, colorMatrix: matrix, toneMap: "none", pngBitDepth: 8, alpha: "none" } },
          contentType: "image/png",
        })));
        for (const [at, png] of pngs.entries()) {
          const file = join(dir, `${name}-${group[at]}.png`);
          await writeFile(file, png);
          expectSlot((await rawFrames(file, "rgb24"))[0]!, oracle, group[at]!, `${name} frame ${group[at]}`);
        }
      }
    },
    readChunks: async (starts) => {
      const { facts: read, matrix, oracle, dir } = loaded();
      const end = read.grid.frameCount;
      for (const group of jobs(starts)) {
        const mp4s = await produce({ [SOURCE]: path }, group.map((start) => ({
          recipe: { kind: "chunk_encode", inputId: SOURCE, grid: read.grid, source: read.source, frames: { start, end: Math.min(start + CHUNK, end) },
            target: { width: read.width, height: read.height, displayRect: null, colorMatrix: matrix, toneMap: "none", alpha: "none", crf: 0, preset: "ultrafast" } },
          contentType: "video/mp4",
        })));
        for (const [at, mp4] of mp4s.entries()) {
          const start = group[at]!;
          const file = join(dir, `${name}-chunk-${start}.mp4`);
          await writeFile(file, mp4);
          const frames = await rawFrames(file, "rgb24");
          expect(frames, `${name} chunk from ${start}`).toHaveLength(Math.min(start + CHUNK, end) - start);
          frames.forEach((frame, offset) => expectSlot(frame, oracle, start + offset, `${name} chunk from ${start}, slot ${start + offset}`));
        }
      }
    },
    slots: () => {
      const count = loaded().facts.grid.frameCount;
      const all = Array.from({ length: count }, (_, at) => at);
      return count <= 200 ? all : [...all.filter((slot) => slot % 10 === 0), ...all.slice(-5)];
    },
    chunkStarts: () => {
      const count = loaded().facts.grid.frameCount;
      const starts: number[] = [];
      for (let start = 0; start < count; start += CHUNK) starts.push(start);
      for (let start = 3; start < count; start += CHUNK) starts.push(start);
      return starts;
    },
  };
}

/**
 * The R03 cases of a sample: every slot read alone, and every 7-slot chunk.
 * @param name - The sample.
 * @param sample - Its reads, from useSeekSample.
 */
export function r03Cases(name: string, sample: SeekSample): void {
  it(`R03 ${name}: every slot read alone is the whole-file decode's`, async () => {
    await sample.readFrames(sample.slots());
  }, 600_000);
  it(`R03 ${name}: every 7-slot chunk is the whole-file decode's`, async () => {
    await sample.readChunks(sample.chunkStarts());
  }, 600_000);
}

/**
 * The R04 file of a sample: every slot read alone with every job ending, and every 7-slot chunk.
 * @param name - The sample.
 */
export function r04Sample(name: string): void {
  describe(R04, () => {
    const sample = useSeekSample(name);
    it(`R04 ${name}: every slot read alone is the whole-file decode's, and every job ends`, async () => {
      await sample.readFrames(sample.slots());
    }, 600_000);
    // slides.mp4's chunks took 413 s on a CI runner, and the same suite ran 1.6 times slower on others (its single-slot
    // case 38 s against 60 s), past 600 s.
    it(`R04 ${name}: every 7-slot chunk is the whole-file decode's`, async () => {
      await sample.readChunks(sample.chunkStarts());
    }, 1_200_000);
  });
}

/**
 * The R03 file of a sample with only the two standard cases.
 * @param name - The sample.
 */
export function r03Sample(name: string): void {
  describe(R03, () => {
    r03Cases(name, useSeekSample(name));
  });
}
