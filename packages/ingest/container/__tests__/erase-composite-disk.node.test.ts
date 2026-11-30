// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The erase composite's disk on 4K media (inner#1306 execution design §12.5 擦除合成 row, §12.7 容器测试 row; frames-split
 * design §5.4).
 *
 * The Bria eraser returns at most 150 frames (5 s at 30 fps, §10.1) at the source's size, so a 4K range is 150 result
 * frames of 3840x2160. The composite runs on standard-4 (`classes.MiniToolContainerStd4.disk_gb` 20 GB, of which
 * `presentation.max_edit_bytes` leaves 16 GB to a job beside the image and its records). A chunk decodes only the result
 * frames it uses (by slot, [lowest, highest]) and counts the result's frames with ffprobe instead of decoding the whole
 * result to raw 4:4:4 (3840 × 2160 × 3 bytes × 150 frames ≈ 3.7 GB) on every chunk. Each job runs through `runPlanJob` with
 * real FFmpeg; the run directory is the only one under a temporary root this file's `tmpdir` names, measured while the job
 * runs.
 */
import type { Dirent } from 'node:fs';
import type * as os from 'node:os';
import { mkdtemp, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { run, runJob, stubContainerFetch } from './helpers/frame-grid-harness.js';
import { cocoCounts } from './helpers/coco-counts.js';

const box = vi.hoisted(() => ({ root: undefined as string | undefined }));
vi.mock('node:os', async (original) => {
  const actual = await original<typeof os>();
  return { ...actual, tmpdir: () => box.root ?? actual.tmpdir() };
});

const SOURCE = '10000000-0000-4000-8000-000000000001';
const RESULT = '10000000-0000-4000-8000-0000000000e0';
const RLE = '10000000-0000-4000-8000-0000000000d0';
const [WIDTH, HEIGHT, FRAMES] = [3840, 2160, 150];
/** One decoded 4:4:4 result frame at 4K, in bytes. */
const FRAME_444_BYTES = WIDTH * HEIGHT * 3;
/** The standard-4 disk a job may fill: 20 GB less the 4 GB working margin (`config/mini-tools.yaml` max_edit_bytes). */
const STANDARD_4_JOB_DISK = 16_000_000_000;
const GRID = { fps: { numerator: 30, denominator: 1 }, gridStart: { numerator: 0, denominator: 1 }, frameCount: FRAMES, realFrameCount: FRAMES };
const ORIGINAL = { kind: 'original', keyframes: { earliestKeyframeTime: 0, maxKeyframeInterval: 1, allKeyframes: false } };
const TARGET = { width: WIDTH, height: HEIGHT, displayRect: null, colorMatrix: 'bt709', toneMap: 'none', alpha: 'none', crf: 23, preset: 'ultrafast' };

let dir: string;
const files = { source: '', result: '', rle: '' };

beforeAll(async () => {
  dir = await mkdtemp(join((await vi.importActual<typeof os>('node:os')).tmpdir(), 'erase-composite-disk-'));
  const encode = ['-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '23', '-g', '30', '-bf', '0', '-pix_fmt', 'yuv420p',
    '-x264-params', 'colorprim=bt709:transfer=bt709:colormatrix=bt709', '-video_track_timescale', '30'];
  files.source = join(dir, 'source-4k.mp4');
  files.result = join(dir, 'result-4k.mp4');
  files.rle = join(dir, 'rle-4k.json');
  await run('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-nostdin', '-y', '-f', 'lavfi', '-i', `testsrc2=s=${WIDTH}x${HEIGHT}:r=30`, '-frames:v', String(FRAMES), ...encode, files.source]);
  await run('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-nostdin', '-y', '-f', 'lavfi', '-i', `color=c=0x305070:s=${WIDTH}x${HEIGHT}:r=30`, '-frames:v', String(FRAMES), ...encode, files.result]);
  // The left half of every frame is the tracked object.
  const counts = cocoCounts(WIDTH, HEIGHT, (x) => x < WIDTH / 2);
  await writeFile(files.rle, JSON.stringify(Array.from({ length: FRAMES }, () => counts)));
}, 600_000);
afterAll(async () => { await rm(dir, { recursive: true, force: true }); });
beforeEach(() => { stubContainerFetch(); });

/**
 * The bytes of every file under a directory; a file removed while it is read counts as gone.
 * @param root - The directory.
 * @returns Their sum.
 */
async function sizeOf(root: string): Promise<number> {
  let total = 0;
  let entries: Dirent[];
  try { entries = await readdir(root, { withFileTypes: true }); } catch { return 0; }
  for (const entry of entries) {
    const path = join(root, entry.name);
    if (entry.isDirectory()) total += await sizeOf(path);
    else total += await stat(path).then((facts) => facts.size, () => 0);
  }
  return total;
}

/**
 * Run one erase composite chunk of the 4K range and measure the run directory's peak while it runs.
 * @param frames - The chunk's grid frames.
 * @returns Its report, the bytes written and the peak disk in bytes.
 */
async function composite(frames: { start: number; end: number }): Promise<{ ok: boolean; reason?: string; bytes: Uint8Array | undefined; peak: number }> {
  const root = await mkdtemp(join(dir, 'run-root-'));
  let peak = 0;
  const timer = setInterval(() => { void sizeOf(root).then((size) => { peak = Math.max(peak, size); }); }, 25);
  box.root = root;
  try {
    const { report, bytes } = await runJob({ [SOURCE]: files.source, [RESULT]: files.result, [RLE]: files.rle }, [{
      recipe: { kind: 'model_composite', mode: 'erase', inputId: SOURCE, grid: GRID, source: ORIGINAL, frames, target: TARGET,
        result: RESULT, rle: RLE, range: { startFrame: 0, frameCount: FRAMES }, model: { mode: 'frames', rate: 30, frameCount: FRAMES },
        matte: { dilate: 2, feather: 2 }, rleSize: { width: WIDTH, height: HEIGHT } },
      contentType: 'video/mp4',
    }]);
    return { ok: report.ok, ...(report.reason === undefined ? {} : { reason: report.reason }), bytes: bytes[0], peak: Math.max(peak, await sizeOf(root)) };
  } finally {
    clearInterval(timer);
    box.root = undefined;
  }
}

/**
 * The video packets of an output.
 * @param bytes - The output.
 * @param name - A file name to keep it under.
 * @returns How many video packets it holds.
 */
async function packetCount(bytes: Uint8Array, name: string): Promise<number> {
  const path = join(dir, name);
  await writeFile(path, bytes);
  const { stdout } = await run('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-count_packets', '-show_entries', 'stream=nb_read_packets', '-of', 'csv=p=0', path]);
  return Number(stdout.trim());
}

describe('a 4K erase composite chunk fits the standard-4 disk (§12.5 擦除合成, §12.7)', () => {
  it('DC01 a chunk over the whole 150-frame 4K range completes within the 16 GB a standard-4 job may fill', async () => {
    const { ok, reason, bytes, peak } = await composite({ start: 0, end: FRAMES });
    expect([ok, reason], JSON.stringify(vi.mocked(console.error).mock.calls.slice(-3))).toEqual([true, undefined]);
    expect(await packetCount(bytes!, 'whole.mp4')).toBe(FRAMES);
    expect(peak, 'the run directory was measured').toBeGreaterThan(0);
    expect(peak, `peak ${peak} bytes`).toBeLessThanOrEqual(STANDARD_4_JOB_DISK);
  }, 600_000);

  it('DC02 a 15-frame chunk inside the range never holds the whole result decoded: its disk stays under 150 raw 4:4:4 frames', async () => {
    const { ok, reason, bytes, peak } = await composite({ start: 60, end: 75 });
    expect([ok, reason], JSON.stringify(vi.mocked(console.error).mock.calls.slice(-3))).toEqual([true, undefined]);
    expect(await packetCount(bytes!, 'part.mp4')).toBe(15);
    expect(peak, 'the run directory was measured').toBeGreaterThan(0);
    expect(peak, `peak ${peak} bytes against ${FRAMES * FRAME_444_BYTES} for the whole result decoded`).toBeLessThan(FRAMES * FRAME_444_BYTES);
  }, 600_000);
});
