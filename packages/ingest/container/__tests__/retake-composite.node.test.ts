// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The segment retake composite on real media (inner#2262 design §4.2, §4.4).
 *
 * The scene is a gradient that brightens by 3 levels a frame, so a frame's colour says which moment it shows. The source
 * shows the scene; the model's result shows it from the head still's frame to the tail still's, shifted in colour by an
 * amount that changes from its first frame to its last, as the model returns it. Each case runs the planned job owner
 * (`runPlanJob`) with real FFmpeg and reads every output frame back as RGB.
 */
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { run, runJob, stubContainerFetch } from './helpers/frame-grid-harness.js';

vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });

type Rgb = readonly [number, number, number];
type Size = { width: number; height: number };
const SIZE: Size = { width: 64, height: 36 };
const FRAMES = 24;
const id = (tail: string): string => `10000000-0000-4000-8000-0000000000${tail}`;
const [SOURCE, RESULT, HEAD, TAIL] = [id('01'), id('e0'), id('a0'), id('a1')];
const r = (numerator: number, denominator = 1): { numerator: number; denominator: number } => ({ numerator, denominator });
const GRID = { fps: r(24), gridStart: r(0), frameCount: FRAMES, realFrameCount: FRAMES };
const ORIGINAL = { kind: 'original', keyframes: { earliestKeyframeTime: 0, maxKeyframeInterval: 1, allKeyframes: false } };
const TARGET = { ...SIZE, displayRect: null, colorMatrix: 'bt709', toneMap: 'none', alpha: 'none', crf: 0, preset: 'ultrafast' };
/** How far a frame's mean channel may be from the scene: 4:2:0 and the BT.601 to BT.709 conversion, under one frame's 3 levels. */
const CLOSE = 1.5;

/**
 * The scene's colour.
 * @param u - Across, 0 to 1.
 * @param v - Down, 0 to 1.
 * @param t - The grid frame.
 * @returns The RGB.
 */
const scene = (u: number, v: number, t: number): Rgb => [40 + 80 * u + 3 * t, 50 + 70 * v + 3 * t, 60 + 30 * (u + v) + 3 * t];
const HEAD_SHIFT: Rgb = [-10, -6, -8];
const TAIL_SHIFT: Rgb = [-4, -9, -2];

let dir: string;
let source: string;
let made = 0;

/**
 * Encode RGB frames with FFmpeg.
 * @param size - The picture size.
 * @param frames - The frame count.
 * @param colourAt - Each pixel's RGB in a frame.
 * @param output - The encoder arguments and file suffix.
 * @param output.args - The arguments.
 * @param output.suffix - The suffix.
 * @returns The file.
 */
async function encode(size: Size, frames: number, colourAt: (u: number, v: number, frame: number) => Rgb, output: { args: string[]; suffix: string }): Promise<string> {
  const raw = Buffer.alloc(size.width * size.height * 3 * frames);
  let at = 0;
  for (let n = 0; n < frames; n += 1) for (let y = 0; y < size.height; y += 1) for (let x = 0; x < size.width; x += 1) {
    for (const channel of colourAt(x / (size.width - 1), y / (size.height - 1), n)) { raw[at] = Math.min(255, Math.max(0, Math.round(channel))); at += 1; }
  }
  made += 1;
  const path = join(dir, `made-${made}`);
  await writeFile(`${path}.rgb`, raw);
  await run('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-nostdin', '-y', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-s', `${size.width}x${size.height}`, '-framerate', '24',
    '-i', `${path}.rgb`, ...output.args, `${path}${output.suffix}`]);
  return `${path}${output.suffix}`;
}

const X264 = ['-c:v', 'libx264', '-qp', '0', '-g', '12', '-bf', '0', '-pix_fmt', 'yuv420p', '-video_track_timescale', '24'];
/** A still of the scene, as the `frame` recipe writes it. */
const still = (t: number, size: Size = SIZE): Promise<string> => encode(size, 1, (u, v) => scene(u, v, t), { args: ['-frames:v', '1'], suffix: '.png' });
/** The moments a result of `count` frames shows between two grid frames, shifted in colour along the way, untagged as the model returns it. */
const result = (count: number, head: number, last: number, size: Size = SIZE): Promise<string> => encode(size, count, (u, v, n) => {
  const part = n / (count - 1);
  const colour = scene(u, v, head + part * (last - head));
  return [0, 1, 2].map((at) => colour[at]! + HEAD_SHIFT[at]! * (1 - part) + TAIL_SHIFT[at]! * part) as unknown as Rgb;
}, { args: X264, suffix: '.mp4' });

/**
 * Every frame's mean RGB over the whole picture and over its left half.
 * @param path - A BT.709 limited-range video.
 * @returns Per frame, the two means.
 */
async function means(path: string): Promise<{ whole: number[]; left: number[] }[]> {
  const raw = join(dir, `read-${made += 1}.rgb`);
  await run('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-nostdin', '-y', '-i', path, '-vf', 'scale=in_color_matrix=bt709:in_range=tv:flags=accurate_rnd+full_chroma_int,format=rgb24', '-fps_mode', 'passthrough', '-f', 'rawvideo', raw]);
  const bytes = await readFile(raw);
  const frame = SIZE.width * SIZE.height * 3;
  return Array.from({ length: bytes.length / frame }, (_unused, n) => {
    const sum = { whole: [0, 0, 0], left: [0, 0, 0] };
    for (let p = 0; p < frame; p += 1) {
      sum.whole[p % 3]! += bytes[n * frame + p]!;
      if (Math.floor(p / 3) % SIZE.width < SIZE.width / 2) sum.left[p % 3]! += bytes[n * frame + p]!;
    }
    const pixels = SIZE.width * SIZE.height;
    return { whole: sum.whole.map((value) => value / pixels), left: sum.left.map((value) => value / (pixels / 2)) };
  });
}
/** The scene's mean colour at a moment. */
const meanScene = (t: number): number[] => [...scene(0.5, 0.5, t)];

/**
 * The retake composite of a span.
 * @param span - The span's grid frames [start, end).
 * @param span.start - Its first frame.
 * @param span.end - Its end.
 * @param frames - The chunk, the whole grid when absent.
 * @param frames.start - Its first frame.
 * @param frames.end - Its end.
 * @returns The recipe.
 */
function retake(span: { start: number; end: number }, frames = { start: 0, end: FRAMES }): Record<string, unknown> {
  return { kind: 'model_composite', mode: 'retake', inputId: SOURCE, grid: GRID, source: ORIGINAL, frames, target: TARGET, result: RESULT,
    range: { startFrame: span.start, frameCount: span.end - span.start }, head: { inputId: HEAD, frameIndex: Math.max(0, span.start - 1) },
    ...(span.end < FRAMES ? { tail: { inputId: TAIL, frameIndex: span.end } } : {}) };
}

/**
 * Run one composite.
 * @param inputs - Input id to file.
 * @param recipe - The recipe.
 * @returns The report and the stored file.
 */
async function compose(inputs: Record<string, string>, recipe: Record<string, unknown>): Promise<{ ok: boolean; reason?: string; file: string }> {
  const { report, bytes } = await runJob(inputs, [{ recipe, contentType: 'video/mp4' }]);
  const file = join(dir, `out-${made += 1}.mp4`);
  if (bytes[0] !== undefined) await writeFile(file, bytes[0]);
  return { ok: report.ok, ...(report.reason === undefined ? {} : { reason: report.reason }), file };
}

/**
 * Require every frame to show its moment of the scene.
 * @param file - The composite.
 * @param moments - Per frame, the moment.
 * @returns Nothing.
 */
async function shows(file: string, moments: readonly number[]): Promise<void> {
  const read = await means(file);
  expect(read).toHaveLength(moments.length);
  read.forEach(({ whole }, n) => meanScene(moments[n]!).forEach((channel, at) =>
    expect(Math.abs(whole[at]! - channel), `frame ${n} ${'RGB'[at]}: ${whole.map((value) => value.toFixed(1)).join(',')} against ${meanScene(moments[n]!).join(',')}`).toBeLessThan(CLOSE)));
}
const each = (start: number, end: number): number[] => Array.from({ length: end - start }, (_unused, n) => start + n);

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'retake-composite-'));
  source = await encode(SIZE, FRAMES, (u, v, n) => scene(u, v, n), { args: ['-vf', 'scale=out_color_matrix=bt709:out_range=tv', '-colorspace', 'bt709', '-color_range', 'tv', ...X264], suffix: '.mp4' });
});
afterAll(async () => { await rm(dir, { recursive: true, force: true }); });
beforeEach(() => { stubContainerFetch(); });

const SPAN = { start: 5, end: 20 };

describe('model_composite retake (inner#2262 design §4.2, §4.4)', () => {
  it('RC01 the span shows the result frame for frame in the source\'s colour, and the rest shows the source', async () => {
    const { ok, file } = await compose({ [SOURCE]: source, [RESULT]: await result(17, 4, 20), [HEAD]: await still(4), [TAIL]: await still(20) }, retake(SPAN));
    expect(ok).toBe(true);
    await shows(file, each(0, FRAMES));
  });

  it('RC02 a result with half the frames, at another size, is spread evenly over the span', async () => {
    const big = { width: 96, height: 54 };
    const { file } = await compose({ [SOURCE]: source, [RESULT]: await result(9, 4, 20, big), [HEAD]: await still(4), [TAIL]: await still(20) }, retake(SPAN));
    // Grid frame f shows result frame round((f - 4) x 8 / 16), which stands on moment 4 + 2 x that.
    await shows(file, [...each(0, 5), ...each(5, 20).map((f) => 4 + 2 * Math.round((f - 4) / 2)), ...each(20, 24)]);
  });

  it('RC03 a result with twice the frames shows every other one', async () => {
    const { file } = await compose({ [SOURCE]: source, [RESULT]: await result(33, 4, 20), [HEAD]: await still(4), [TAIL]: await still(20) }, retake(SPAN));
    await shows(file, each(0, FRAMES));
  });

  it.each([[{ start: 0, end: 10 }], [{ start: 10, end: 18 }], [{ start: 10, end: FRAMES }], [{ start: 19, end: FRAMES }]])('RC04 chunk %o shows what the whole composite shows there', async (frames) => {
    const inputs = { [SOURCE]: source, [RESULT]: await result(17, 4, 20), [HEAD]: await still(4), [TAIL]: await still(20) };
    const { file } = await compose(inputs, retake(SPAN, frames));
    await shows(file, each(frames.start, frames.end));
  });

  it('RC05 a chunk outside the span never reads the result', async () => {
    const unreadable = join(dir, 'unreadable.mp4');
    await writeFile(unreadable, Buffer.from('not a video'));
    const { ok, file } = await compose({ [SOURCE]: source, [RESULT]: unreadable, [HEAD]: await still(4), [TAIL]: await still(20) }, retake(SPAN, { start: 20, end: FRAMES }));
    expect(ok).toBe(true);
    await shows(file, each(20, FRAMES));
  });

  it('RC06 a span that opens the video shows the result from frame 0', async () => {
    const { file } = await compose({ [SOURCE]: source, [RESULT]: await result(21, 0, 20), [HEAD]: await still(0), [TAIL]: await still(20) }, retake({ start: 0, end: 20 }));
    await shows(file, each(0, FRAMES));
  });

  it('RC07 a span that closes the video is corrected by its head still alone and ends on the result\'s last frame', async () => {
    const shifted = await encode(SIZE, 16, (u, v, n) => scene(u, v, 8 + n).map((channel, at) => channel + HEAD_SHIFT[at]!) as unknown as Rgb, { args: X264, suffix: '.mp4' });
    const { file } = await compose({ [SOURCE]: source, [RESULT]: shifted, [HEAD]: await still(8) }, retake({ start: 9, end: FRAMES }));
    await shows(file, each(0, FRAMES));
  });

  it('RC08 a still whose picture partly differs from its result frame does not bend the colour of the rest', async () => {
    const changed = await encode(SIZE, 17, (u, v, n) => (n === 0 && u > 0.8 ? [255, 255, 255] : scene(u, v, 4 + n).map((channel, at) => channel + HEAD_SHIFT[at]!) as unknown as Rgb), { args: X264, suffix: '.mp4' });
    const { file } = await compose({ [SOURCE]: source, [RESULT]: changed, [HEAD]: await still(4), [TAIL]: await still(20) }, retake(SPAN));
    const [read, whole] = [await means(file), await means(source)];
    for (const n of each(6, 20)) read[n]!.left.forEach((channel, at) => expect(Math.abs(channel - whole[n]!.left[at]!), `frame ${n} ${'RGB'[at]}`).toBeLessThan(CLOSE));
  });

  it('RC09 a result whose last frame is another picture keeps its own colour there', async () => {
    const other: Rgb = [200, 30, 30];
    const strayed = await encode(SIZE, 17, (u, v, n) => (n < 8 ? scene(u, v, 4 + n) : other), { args: X264, suffix: '.mp4' });
    const { file } = await compose({ [SOURCE]: source, [RESULT]: strayed, [HEAD]: await still(4), [TAIL]: await still(20) }, retake(SPAN));
    (await means(file))[19]!.whole.forEach((channel, at) => expect(Math.abs(channel - other[at]!), `frame 19 ${'RGB'[at]}`).toBeLessThan(4));
  });

  it('RC10 a flat picture is brought back by its offset alone', async () => {
    const grey = (level: number) => (): Rgb => [level, level, level];
    const flat = await encode(SIZE, FRAMES, grey(120), { args: ['-vf', 'scale=out_color_matrix=bt709:out_range=tv', '-colorspace', 'bt709', '-color_range', 'tv', ...X264], suffix: '.mp4' });
    const stills = await encode(SIZE, 1, grey(120), { args: ['-frames:v', '1'], suffix: '.png' });
    const { file } = await compose({ [SOURCE]: flat, [RESULT]: await encode(SIZE, 17, grey(112), { args: X264, suffix: '.mp4' }), [HEAD]: stills, [TAIL]: stills }, retake(SPAN));
    for (const { whole } of await means(file)) whole.forEach((channel) => expect(Math.abs(channel - 120)).toBeLessThan(CLOSE));
  });

  it('RC12 a result whose blue is brighter than RGB holds is still brought back to its still', async () => {
    // Every pixel of the result is Y 245, Cb 244, Cr 66, which shows 155, 255, 255; its stills are 163, 255, 255.
    const blue = join(dir, 'blue.mp4');
    await run('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', `color=black:s=${SIZE.width}x${SIZE.height}:r=24,format=yuv420p,geq=lum=245:cb=244:cr=66,setparams=colorspace=bt709:range=tv`, '-frames:v', '17', ...X264, blue]);
    const stills = await encode(SIZE, 1, () => [163, 255, 255], { args: ['-frames:v', '1'], suffix: '.png' });
    const { file } = await compose({ [SOURCE]: source, [RESULT]: blue, [HEAD]: stills, [TAIL]: stills }, retake(SPAN));
    for (const { whole } of (await means(file)).slice(SPAN.start, SPAN.end)) expect(Math.abs(whole[0]! - 163), whole.join(',')).toBeLessThan(CLOSE);
  });

  it('RC11 a result of one frame fails with model_output_mismatch', async () => {
    const single = await encode(SIZE, 1, (u, v) => scene(u, v, 4), { args: X264, suffix: '.mp4' });
    expect(await compose({ [SOURCE]: source, [RESULT]: single, [HEAD]: await still(4), [TAIL]: await still(20) }, retake(SPAN))).toMatchObject({ ok: false, reason: 'model_output_mismatch' });
  });
});
