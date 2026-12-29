// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The transition container recipes on real media and the frame grid (inner#2047; execution design §13.5; frames-split design
 * §4.1, §7.16, §7.17 rows `chunk_encode`, `transition_window`, `stitch` and the transition output profile row; §5.4 chunking,
 * chunk timing and stitching rows): the transition `chunk_encode`, the GL `transition_window` and the transition `stitch`.
 *
 * Each case runs the planned job owner (`runPlanJob`) through the frame-grid harness: every recipe first parses as the worker
 * writes it (the planned job schema admits it), every input except a stitch's chunks is read through the loopback reader from
 * an object the Worker serves with byte ranges (`servedObject`). Every fixture is generated here with FFmpeg, its grid and
 * tool source read with the harness's `gridOf`; every assertion is a fact FFmpeg reads back.
 *
 * Readings this file makes of the recipes (§13.5):
 * - a chunk's and a window's `frames` are output frames on the output grid, whose rate is the first clip's; each clip carries
 *   its own grid and `placement` { startFrame, inFrame }, where startFrame is an output frame and inFrame a frame of that
 *   clip's own grid (the in-point is stored on the clip's grid); output frame k shows the clip grid frame
 *   inFrame + ⌊(k − startFrame) · clip fps / output fps⌋.
 * - a transition chunk's `target` is the clip's own display size, which `transitionFitRect` fits into the profile, and its
 *   `colorMatrix` is that clip's plan matrix; a window clip names its `fit` and its own plan's `colorMatrix`. Both kinds
 *   decode a clip with its own plan matrix and place it in the same rectangle.
 * - the stitch names each clip's grid, placement, output frame count and whether it has audio; a clip's audio starts at its
 *   in-point on its own grid. Every one of the three jobs checks the frames it wrote against its output frames.
 * - a window's progress at output frame k is (k − window.startFrame) ÷ window.frameCount; the window blends with the
 *   `gl-transitions` shaders the browser preview draws with, and its pixels match the shader's within 2/255.
 *
 * The `transition_window` cases need the headless-gl renderer process, which exists only in the `MiniToolContainerGl` image
 * (§13.5 GL container class row). They run when `MINI_TOOL_CONTAINER_GL` is set, which the image test script sets in that
 * image (`GL=1 packages/ingest/scripts/test-container-in-image.sh container/__tests__/transition-recipes.node.test.ts`), and
 * are skipped elsewhere. Every other case runs in the standard image.
 */
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as PlanCommand from '@ingest/container/plan-command.js';
import { gridOf, run, runJob as runPlanned, stubContainerFetch, type GridFacts, type JobOutcome } from './helpers/frame-grid-harness.js';

// When on, every FFmpeg command that writes the job's output file is told to stop after one frame, so a case can check that
// a job refuses an output whose frames are not its output frames.
const hook = vi.hoisted(() => ({ truncate: false }));
vi.mock('@ingest/container/plan-command.js', async (original) => {
  const actual = await original<typeof PlanCommand>();
  /**
   * The arguments as the hook leaves them.
   * @param program - The program.
   * @param args - Its arguments.
   * @returns Them, with `-frames:v 1` before an output file when truncating.
   */
  const cut = (program: string, args: readonly string[]): readonly string[] =>
    (hook.truncate && program === 'ffmpeg' && /\/output-\d+$/u.test(args.at(-1) ?? '') ? [...args.slice(0, -1), '-frames:v', '1', args.at(-1)!] : args);
  return {
    ...actual,
    runPlanCommand: (program: string, args: readonly string[], options: Parameters<typeof actual.runPlanCommand>[2]) => actual.runPlanCommand(program, cut(program, args), options),
    runPlanCommandWithStderr: (program: string, args: readonly string[], options: Parameters<typeof actual.runPlanCommandWithStderr>[2]) =>
      actual.runPlanCommandWithStderr(program, cut(program, args), options),
    startPlanCommand: (program: string, args: readonly string[], options: Parameters<typeof actual.startPlanCommand>[2], pipes: Parameters<typeof actual.startPlanCommand>[3]) =>
      actual.startPlanCommand(program, cut(program, args), options, pipes),
  };
});
vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });

type Exact = { numerator: number; denominator: number };
type Recipe = Record<string, unknown>;
type Rect = { x: number; y: number; width: number; height: number };
type Report = JobOutcome['report'];
interface Stream { codec_type: string; codec_name: string; width?: number; height?: number; pix_fmt?: string; color_primaries?: string; color_transfer?: string; color_space?: string; color_range?: string; time_base: string; sample_rate?: string; duration?: string; channels?: number }
interface Packet { pts_time: string; duration_time: string; flags: string }

const GL = process.env.MINI_TOOL_CONTAINER_GL !== undefined && process.env.MINI_TOOL_CONTAINER_GL !== '';
const GL_SKIP = 'needs the MiniToolContainerGl image (headless-gl renderer); set MINI_TOOL_CONTAINER_GL inside it';

/**
 * An exact rational in lowest terms (the shared exact-time schema compares by value; lowest terms keep it canonical).
 * @param numerator - Its numerator.
 * @param denominator - Its denominator.
 * @returns The exact rational.
 */
function r(numerator: number, denominator = 1): Exact {
  let [a, b] = [Math.abs(numerator), denominator];
  while (b !== 0) [a, b] = [b, a % b];
  const g = a === 0 ? denominator : a;
  return { numerator: numerator / g, denominator: denominator / g };
}

const TARGET = { width: 64, height: 36, displayRect: null, colorMatrix: 'bt709', toneMap: 'none', alpha: 'none', crf: 18, preset: 'medium' };
const PROFILE = { width: 64, height: 36, fps: r(25), timeBase: r(1, 25), pixFmt: 'yuv420p', color: { matrix: 'bt709', range: 'tv', primaries: 'bt709', transfer: 'bt709' }, codec: 'h264', encode: { crf: 18, preset: 'medium' }, alpha: false };
const THIRTY = { ...PROFILE, fps: r(30), timeBase: r(1, 30) };
// A lossless profile, so a pixel comparison measures the decode and the blend and not the encoder's error.
const LOSSLESS = { ...PROFILE, encode: { crf: 0, preset: 'medium' } };
const ALPHA_PROFILE = { ...PROFILE, codec: 'vp9', pixFmt: 'yuva420p', alpha: true };
const CLIP_A = '10000000-0000-4000-8000-0000000000a1';
const CLIP_B = '10000000-0000-4000-8000-0000000000a2';
const CHUNKS = ['10000000-0000-4000-8000-0000000000c0', '10000000-0000-4000-8000-0000000000c1', '10000000-0000-4000-8000-0000000000c2'];
// The transition timeline on the 25 fps output grid: clip A is 40 frames, clip B 40 frames, the window is A's last 10
// frames over B's first 10, so output frames [0, 30) are A, [30, 40) the window, [40, 70) B's frames 10 to 40.
const WINDOW = { startFrame: 30, frameCount: 10 };
// Where each clip sits on that output grid: A from output frame 0, B from output frame 30 (a Cut puts B at 40).
const AT_A = { startFrame: 0, inFrame: 0 };
const AT_B = { startFrame: 30, inFrame: 0 };
const FULL: Rect = { x: 0, y: 0, width: 64, height: 36 };
// The source colour of the BT.601 clip (TM cases), as RGB.
const RED_601 = [200, 40, 60] as const;

let dir: string;
let outputs = 0;
const grids = new Map<string, GridFacts>();

/**
 * Generate one fixture with FFmpeg.
 * @param name - Its file name.
 * @param args - FFmpeg arguments before the output path.
 * @returns Nothing.
 */
async function make(name: string, args: string[]): Promise<void> {
  await run('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-nostdin', '-y', ...args, join(dir, name)]);
}

/**
 * A fixture's grid and tool source, read in `beforeAll`.
 * @param name - The fixture.
 * @returns Its grid and source fields.
 */
function gridOfFixture(name: string): Pick<GridFacts, 'grid' | 'source'> {
  const facts = grids.get(name);
  if (facts === undefined) throw new Error(`No grid read for ${name}`);
  return { grid: facts.grid, source: facts.source };
}

/**
 * A transition `chunk_encode` over output frames [start, end) of one clip placed on the output grid.
 * @param inputId - The clip's input.
 * @param name - The clip's fixture.
 * @param start - The chunk's first output frame.
 * @param end - The output frame after its last.
 * @param options - The clip's placement (A's when absent), the profile (`PROFILE` when absent) and target fields that differ.
 * @param options.placement - Where the clip sits on the output grid.
 * @param options.profile - The transition output profile.
 * @param options.target - Target fields that differ (the clip's display size, its plan matrix).
 * @returns The recipe.
 */
function clipChunk(inputId: string, name: string, start: number, end: number, options: { placement?: Recipe; profile?: Recipe; target?: Recipe } = {}): Recipe {
  return { kind: 'chunk_encode', inputId, ...gridOfFixture(name), frames: { start, end }, target: { ...TARGET, ...options.target },
    profile: options.profile ?? PROFILE, placement: options.placement ?? AT_A };
}

/**
 * A `transition_window` chunk over output frames [start, end) of the window: clip A from output frame 0, clip B from 30.
 * @param transition - The transition type.
 * @param start - The chunk's first output frame.
 * @param end - The frame after its last.
 * @param names - Clip A's and clip B's fixtures.
 * @param clips - Fields of clip A's and clip B's entries that differ (fit, colour matrix).
 * @returns The recipe.
 */
function windowChunk(transition: 'fade' | 'wipeLeft' | 'wipeRight', start: number, end: number, names: [string, string] = ['clip-a.mp4', 'clip-b.mp4'],
  clips: [Recipe, Recipe] = [{}, {}]): Recipe {
  const from = { inputId: CLIP_A, ...gridOfFixture(names[0]), placement: AT_A, colorMatrix: 'bt709', toneMap: 'none', fit: FULL, ...clips[0] };
  const to = { inputId: CLIP_B, ...gridOfFixture(names[1]), placement: AT_B, colorMatrix: 'bt709', toneMap: 'none', fit: FULL, ...clips[1] };
  return { kind: 'transition_window', clips: [from, to], frames: { start, end }, window: WINDOW, transition, profile: PROFILE };
}

/**
 * A transition stitch's clip: its original's grid, its placement, its output frame count and whether it has audio.
 * @param inputId - The clip's input.
 * @param name - The clip's fixture.
 * @param placement - Where it sits on the output grid.
 * @param frameCount - Its output frames.
 * @param audio - Whether its audio plays.
 * @returns The stitch clip.
 */
function stitchClip(inputId: string, name: string, placement: Recipe, frameCount: number, audio: boolean): Recipe {
  return { inputId, grid: gridOfFixture(name).grid, placement, frameCount, audio };
}

/**
 * Run one planned job with one output per recipe through the harness and keep what it wrote on disk.
 * @param inputs - Input id to served file path.
 * @param recipes - One recipe per output.
 * @returns The report, the written output paths in output order and whether each was written.
 */
async function runJob(inputs: Record<string, string>, recipes: Recipe[]): Promise<{ report: Report; files: string[]; stored: boolean[] }> {
  const { report, bytes } = await runPlanned(inputs, recipes.map(recipe => ({ recipe, contentType: 'video/mp4' })));
  const files = await Promise.all(bytes.map(async (value) => {
    outputs += 1;
    const path = join(dir, `out-${outputs}.mp4`);
    if (value !== undefined) await writeFile(path, value);
    return path;
  }));
  return { report, files, stored: bytes.map(value => value !== undefined) };
}

/**
 * Run one job and require it to succeed with every output.
 * @param inputs - Input id to served file path.
 * @param recipes - One recipe per output.
 * @returns The written output paths.
 */
async function produce(inputs: Record<string, string>, recipes: Recipe[]): Promise<string[]> {
  const { report, files } = await runJob(inputs, recipes);
  // The container logs why a job failed; the message carries it so a red case names the missing step.
  expect(report.ok, `${JSON.stringify(report)}; ${JSON.stringify(vi.mocked(console.error).mock.calls.slice(-3))}`).toBe(true);
  expect((report.outputs ?? []).map(output => output.outputIndex)).toEqual(recipes.map((_recipe, index) => index));
  return files;
}

/**
 * The streams and format duration of a file.
 * @param path - The file.
 * @returns Its streams and duration.
 */
async function probe(path: string): Promise<{ streams: Stream[]; duration: number }> {
  const { stdout } = await run('ffprobe', ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', path]);
  const parsed = JSON.parse(stdout) as { streams: Stream[]; format: { duration: string } };
  return { streams: parsed.streams, duration: Number(parsed.format.duration) };
}

/**
 * The video packets of a file in presentation order.
 * @param path - The file.
 * @returns Their pts, duration and flags.
 */
async function packets(path: string): Promise<Packet[]> {
  const { stdout } = await run('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'packet=pts_time,duration_time,flags', '-of', 'json', path]);
  return (JSON.parse(stdout) as { packets: Packet[] }).packets.sort((a, b) => Number(a.pts_time) - Number(b.pts_time));
}

/**
 * The stored Y plane of every stored frame (passthrough: exactly the stored frames, no rate conversion).
 * @param path - The file.
 * @param decoder - Decoder options before the input (libvpx-vp9 to read a VP9 alpha plane).
 * @param plane - The plane, luma when absent.
 * @returns The picture size and one plane per frame.
 */
async function yPlanes(path: string, decoder: string[] = [], plane: 'y' | 'a' = 'y'): Promise<{ width: number; height: number; frames: Buffer[] }> {
  const video = (await probe(path)).streams.find(stream => stream.codec_type === 'video')!;
  const [width, height] = [video.width!, video.height!];
  const { stdout } = await run('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-nostdin', ...decoder, '-i', path, '-fps_mode', 'passthrough', '-vf', `extractplanes=${plane}`, '-f', 'rawvideo', '-'], { encoding: 'buffer', maxBuffer: 1 << 28 });
  const bytes = stdout as unknown as Buffer;
  const size = width * height;
  return { width, height, frames: Array.from({ length: bytes.length / size }, (_unused, frame) => bytes.subarray(frame * size, frame * size + size)) };
}

/**
 * The mean stored luma of every stored frame inside a rectangle.
 * @param path - The file.
 * @param crop - The rectangle, the whole picture when absent.
 * @returns One mean per frame.
 */
async function lumaMeans(path: string, crop?: Rect): Promise<number[]> {
  const { width, height, frames } = await yPlanes(path);
  const area = crop ?? { x: 0, y: 0, width, height };
  return frames.map((plane) => {
    let sum = 0;
    for (let y = area.y; y < area.y + area.height; y += 1) for (let x = area.x; x < area.x + area.width; x += 1) sum += plane[y * width + x]!;
    return sum / (area.width * area.height);
  });
}

/**
 * The mean stored luma of each column of every stored frame.
 * @param path - The file.
 * @returns Per frame, one mean per column.
 */
async function columnMeans(path: string): Promise<number[][]> {
  const { width, height, frames } = await yPlanes(path);
  return frames.map(plane => Array.from({ length: width }, (_unused, x) => {
    let sum = 0;
    for (let y = 0; y < height; y += 1) sum += plane[y * width + x]!;
    return sum / height;
  }));
}

/**
 * Every stored frame as RGB24, converted from the file's own tags with accurate rounding (swscale's fast YUV-to-RGB path is
 * off by up to three).
 * @param path - The file.
 * @param input - Input options (a matrix override for an untagged fixture).
 * @param filter - A filter before the conversion.
 * @returns The picture width and one RGB24 buffer per frame.
 */
async function rgbFrames(path: string, input: string[] = [], filter = ''): Promise<{ width: number; frames: Buffer[] }> {
  const video = (await probe(path)).streams.find(stream => stream.codec_type === 'video')!;
  const { stdout } = await run('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-nostdin', ...input, '-i', path, '-fps_mode', 'passthrough', '-sws_flags', 'accurate_rnd+full_chroma_int',
    ...(filter === '' ? [] : ['-vf', filter]), '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], { encoding: 'buffer', maxBuffer: 1 << 28 });
  const bytes = stdout as unknown as Buffer;
  const size = video.width! * video.height! * 3;
  return { width: video.width!, frames: Array.from({ length: bytes.length / size }, (_unused, frame) => bytes.subarray(frame * size, frame * size + size)) };
}

/**
 * The mean RGB of a rectangle of an RGB24 picture.
 * @param frame - The picture.
 * @param width - Its width.
 * @param rect - The rectangle.
 * @returns The mean of each channel.
 */
function meanRgb(frame: Buffer, width: number, rect: Rect): number[] {
  const sums = [0, 0, 0];
  for (let y = rect.y; y < rect.y + rect.height; y += 1) for (let x = rect.x; x < rect.x + rect.width; x += 1) for (let c = 0; c < 3; c += 1) sums[c]! += frame[(y * width + x) * 3 + c]!;
  return sums.map(sum => sum / (rect.width * rect.height));
}

/**
 * The first audio stream's first channel as 32-bit float samples at 48 kHz: the mono test tones play on both channels of the
 * stitched output at their own level.
 * @param path - The file.
 * @returns Its samples.
 */
async function samples(path: string): Promise<Float32Array> {
  const { stdout } = await run('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-nostdin', '-i', path, '-map', '0:a:0', '-af', 'pan=mono|c0=c0', '-ar', '48000', '-f', 'f32le', '-'], { encoding: 'buffer', maxBuffer: 1 << 28 });
  const bytes = stdout as unknown as Buffer;
  return new Float32Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
}

const BLOCK = 960; // 20 ms at 48 kHz: a whole number of cycles of every test tone (500, 1000 and 1500 Hz).

/**
 * The amplitude of one tone in each 20 ms block, by correlating the samples with that frequency's sine and cosine.
 * @param signal - Samples at 48 kHz.
 * @param frequency - The tone.
 * @returns One amplitude per whole block.
 */
function toneAmplitudes(signal: Float32Array, frequency: number): number[] {
  return Array.from({ length: Math.floor(signal.length / BLOCK) }, (_unused, block) => {
    let [sine, cosine] = [0, 0];
    for (let n = block * BLOCK; n < (block + 1) * BLOCK; n += 1) {
      const phase = 2 * Math.PI * frequency * n / 48000;
      sine += signal[n]! * Math.sin(phase);
      cosine += signal[n]! * Math.cos(phase);
    }
    return 2 * Math.hypot(sine, cosine) / BLOCK;
  });
}

/**
 * The RMS of each 20 ms block.
 * @param signal - Samples at 48 kHz.
 * @returns One RMS per whole block.
 */
function blockRms(signal: Float32Array): number[] {
  return Array.from({ length: Math.floor(signal.length / BLOCK) }, (_unused, block) => {
    let sum = 0;
    for (let n = block * BLOCK; n < (block + 1) * BLOCK; n += 1) sum += signal[n]! ** 2;
    return Math.sqrt(sum / BLOCK);
  });
}

/**
 * The mean of a list.
 * @param list - The values.
 * @returns Their mean.
 */
function average(list: number[]): number {
  return list.reduce((sum, value) => sum + value, 0) / list.length;
}

/**
 * Require the BT.709 limited-range tags every transition output is written with (§4.3, transition output profile row).
 * @param stream - The video stream.
 * @returns Nothing.
 */
function expectBt709(stream: Stream): void {
  expect([stream.color_primaries, stream.color_transfer, stream.color_space, stream.color_range]).toEqual(['bt709', 'bt709', 'bt709', 'tv']);
}

/**
 * The first video stream's codec headers as the stitch compares them (§5.4 stitching row: codec, profile, size, pixel format, extradata).
 * @param path - The file.
 * @returns Them as ffprobe prints them.
 */
async function codecHeaders(path: string): Promise<unknown> {
  const { stdout } = await run('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=codec_name,profile,width,height,pix_fmt,extradata', '-show_data', '-of', 'json', path]);
  return (JSON.parse(stdout) as { streams: unknown[] }).streams;
}

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'transition-recipes-'));
  const tagged = ['-x264-params', 'colorprim=bt709:transfer=bt709:colormatrix=bt709'];
  const h264 = ['-c:v', 'libx264', '-bf', '0', '-pix_fmt', 'yuv420p', ...tagged];
  // Ten frames at 25 fps, each a different grey (stored luma 16 + 20n), keyframes at frames 0 and 5.
  await make('greys.mp4', ['-f', 'lavfi', '-i', "color=c=black:s=64x36:r=25:d=0.4,format=yuv420p,geq=lum='16+20*N':cb=128:cr=128", ...h264, '-g', '5', '-video_track_timescale', '25']);
  // Twenty 30000/1001 fps frames of stored luma 16 + 10n on a 1/30000 clock.
  await make('greys-ntsc.mp4', ['-f', 'lavfi', '-i', "color=c=black:s=64x36:r=30000/1001:d=0.7,format=yuv420p,geq=lum='16+10*N':cb=128:cr=128,trim=end_frame=20",
    ...h264, '-g', '30', '-video_track_timescale', '30000']);
  // 25 fps greys of stored luma 16 + 6n as FFmpeg's default x265 MP4 writes them: media pts from 1024/12800, one whole-media edit.
  await make('greys-x265.mp4', ['-f', 'lavfi', '-i', "color=c=black:s=64x36:r=25:d=1,format=yuv420p,geq=lum='16+6*N':cb=128:cr=128",
    '-c:v', 'libx265', '-x265-params', 'lossless=1:bframes=2:log-level=error', '-g', '25', '-pix_fmt', 'yuv420p']);
  // Thirty 30 fps frames of stored luma 16 + 6n in a lossless VP9 WebM, whose 1 ms clock stores them at 0, 33, 67, 100 ms...
  await make('greys-30.webm', ['-f', 'lavfi', '-i', "color=c=black:s=64x36:r=30:d=1,format=yuv420p,geq=lum='16+6*N':cb=128:cr=128", '-c:v', 'libvpx-vp9', '-lossless', '1', '-pix_fmt', 'yuv420p']);
  // The same greys at 29.97 fps: stored at 0, 33, 67, 100 ms... while frame n truly starts at n · 1001/30000 s.
  await make('greys-2997.webm', ['-f', 'lavfi', '-i', "color=c=black:s=64x36:r=30000/1001,format=yuv420p,geq=lum='16+6*N':cb=128:cr=128", '-frames:v', '30', '-c:v', 'libvpx-vp9', '-lossless', '1', '-pix_fmt', 'yuv420p']);
  // Clip B with stereo sound: the 1500 Hz tone in the left channel only, silence on the right.
  await make('clip-b-stereo.mp4', ['-f', 'lavfi', '-i', 'color=c=0xC0C0C0:s=64x36:r=25:d=1.6', '-f', 'lavfi', '-i', 'sine=f=1500:r=48000:d=1.6',
    '-filter_complex', '[1:a]pan=stereo|c0=c0|c1=0*c0[a]', '-map', '0:v', '-map', '[a]', '-c:v', 'libx264', '-bf', '0', '-pix_fmt', 'yuv420p', '-g', '10', '-video_track_timescale', '25', '-c:a', 'alac', '-shortest']);
  // Clip B's grey with a mono tone, as a meeting recording or a voice-over carries.
  await make('clip-b-mono.mp4', ['-f', 'lavfi', '-i', 'color=c=0xC0C0C0:s=64x36:r=25:d=1.6', '-f', 'lavfi', '-i', 'sine=f=1500:r=48000:d=1.6',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-ac', '1', '-shortest']);
  // A narrower clip: 48x36 white for 2 s, contained in the 64x36 profile with 8-pixel bars.
  await make('clip-narrow.mp4', ['-f', 'lavfi', '-i', 'color=c=white:s=48x36:r=25:d=2', ...h264, '-g', '10']);
  // A transparent clip: 2 s of grey at alpha 64 in a VP9 WebM, which stores its alpha in BlockAdditional.
  await make('clip-alpha.webm', ['-f', 'lavfi', '-i', 'color=c=0x808080:s=64x36:r=25:d=2,format=yuva420p,colorchannelmixer=aa=0.25', '-c:v', 'libvpx-vp9', '-pix_fmt', 'yuva420p']);
  // A cut-out: red up to column 32, transparent black after it; and a clip of nothing but transparent black.
  for (const [name, edge] of [['clip-cut-out.mov', 33], ['clip-clear.mov', 0]] as const) {
    const plane = (level: number): string => `'if(lt(X,${edge}),${level},0)'`;
    await make(name, ['-f', 'lavfi', '-i', `color=c=black:s=64x36:r=25:d=2,format=argb,geq=r=${plane(215)}:g=${plane(26)}:b=${plane(26)}:a=${plane(255)}`, '-c:v', 'qtrle']);
  }
  // The two transition clips: 1.6 s at 25 fps, flat greys 0x404040 and 0xC0C0C0, with 500 Hz and 1500 Hz ALAC tones at 48 kHz.
  for (const [name, grey, tone] of [['clip-a.mp4', '0x404040', 500], ['clip-b.mp4', '0xC0C0C0', 1500]] as const) {
    await make(name, ['-f', 'lavfi', '-i', `color=c=${grey}:s=64x36:r=25:d=1.6`, '-f', 'lavfi', '-i', `sine=f=${tone}:r=48000:d=1.6`,
      ...h264, '-g', '10', '-video_track_timescale', '25', '-c:a', 'alac', '-shortest']);
  }
  // A later clip at another rate (§13.5 in/out row): 2 s at 30 fps, frame n of stored luma 16 + 3n, lossless; its sound is a
  // 1000 Hz tone until 1.1 s and a 1500 Hz tone after, so where its audio starts shows which in-point was read.
  await make('clip-b30.mp4', ['-f', 'lavfi', '-i', "color=c=black:s=64x36:r=30:d=2,format=yuv420p,geq=lum='16+3*N':cb=128:cr=128",
    '-f', 'lavfi', '-i', "aevalsrc='0.25*sin(2*PI*if(lt(t,1.1),1000,1500)*t)':s=48000:d=2",
    '-c:v', 'libx264', '-qp', '0', '-bf', '0', '-pix_fmt', 'yuv420p', ...tagged, '-g', '10', '-video_track_timescale', '30', '-c:a', 'aac', '-b:a', '192k', '-shortest']);
  // A clip whose plan matrix is BT.601 (§13.5 output profile row): one saturated colour converted to YUV with BT.601 and tagged
  // so, losslessly; decoding it with BT.709 moves the colour by more than the tolerances below.
  await make('raw-601.rgb', ['-f', 'lavfi', '-i', `color=c=0x${RED_601.map(c => c.toString(16).padStart(2, '0')).join('')}:s=64x36:r=25:d=1.6,format=rgb24`, '-f', 'rawvideo']);
  await make('clip-601.mp4', ['-f', 'rawvideo', '-pix_fmt', 'rgb24', '-s', '64x36', '-framerate', '25', '-i', join(dir, 'raw-601.rgb'),
    '-vf', 'scale=out_color_matrix=bt601:out_range=tv:flags=accurate_rnd+full_chroma_int', '-c:v', 'libx264', '-qp', '0', '-bf', '0', '-pix_fmt', 'yuv420p',
    '-x264-params', 'colorprim=smpte170m:transfer=smpte170m:colormatrix=smpte170m', '-g', '10', '-video_track_timescale', '25']);
  // Two textured greys for the GL parity cases (§13.5 preview-export parity row): A's luma rises along x and B's along y, both
  // by the frame, so every pixel of a blend tells which frames and which side it took; lossless.
  await make('tex-a.mp4', ['-f', 'lavfi', '-i', "color=c=black:s=64x36:r=25:d=1.6,format=yuv420p,geq=lum='16+3*X+N':cb=128:cr=128", ...h264, '-qp', '0', '-g', '10', '-video_track_timescale', '25']);
  await make('tex-b.mp4', ['-f', 'lavfi', '-i', "color=c=black:s=64x36:r=25:d=1.6,format=yuv420p,geq=lum='16+5*Y+N':cb=128:cr=128", ...h264, '-qp', '0', '-g', '10', '-video_track_timescale', '25']);
  // Y 245, Cb 244, Cr 66: a blue brighter than RGB holds, shown as 155, 255, 255.
  await make('clip-blue.mp4', ['-f', 'lavfi', '-i', 'color=c=black:s=64x36:r=25:d=1.6,format=yuv420p,geq=lum=245:cb=244:cr=66', ...h264, '-qp', '0', '-g', '10', '-video_track_timescale', '25']);
  // The same in 4:4:4 BT.601, whose blue leaves RGB further out.
  await make('clip-blue-601.mp4', ['-f', 'lavfi', '-i', 'color=c=black:s=64x36:r=25:d=1.6,format=yuv444p,geq=lum=250:cb=254:cr=66', '-c:v', 'libx264', '-qp', '0', '-bf', '0', '-g', '10',
    '-colorspace', 'smpte170m', '-color_range', 'tv', '-video_track_timescale', '25']);
  for (const [name, fps] of [['greys.mp4', [25, 1]], ['greys-ntsc.mp4', [30000, 1001]], ['greys-x265.mp4', [25, 1]], ['greys-30.webm', [30, 1]],
    ['greys-2997.webm', [30000, 1001]], ['clip-a.mp4', [25, 1]], ['clip-b.mp4', [25, 1]], ['clip-b-mono.mp4', [25, 1]], ['clip-b-stereo.mp4', [25, 1]],
    ['clip-narrow.mp4', [25, 1]], ['clip-alpha.webm', [25, 1]], ['clip-cut-out.mov', [25, 1]], ['clip-clear.mov', [25, 1]], ['clip-b30.mp4', [30, 1]], ['clip-601.mp4', [25, 1]], ['clip-blue.mp4', [25, 1]], ['clip-blue-601.mp4', [25, 1]], ['tex-a.mp4', [25, 1]],
    ['tex-b.mp4', [25, 1]]] as const) grids.set(name, await gridOf(join(dir, name), { numerator: fps[0], denominator: fps[1] }));
}, 180_000);
afterAll(async () => { await rm(dir, { recursive: true, force: true }); });

beforeEach(() => {
  hook.truncate = false;
  stubContainerFetch();
});

describe('chunk_encode on the transition profile (§7.17 chunk_encode row; transition output profile row: the first clip sets the rate)', () => {
  it('CR01 a clip at a lower rate than the profile gives one frame per output frame of its chunk, none cut off', async () => {
    // Clip A is 25 fps; its 30 grid frames (1.2 s) on a 30 fps profile are 36 output frames.
    const [file] = await produce({ [CLIP_A]: join(dir, 'clip-a.mp4') }, [clipChunk(CLIP_A, 'clip-a.mp4', 0, 36, { profile: THIRTY })]);
    const frames = await packets(file!);
    expect(frames).toHaveLength(36);
    expect(Number(frames.at(-1)!.pts_time) + Number(frames.at(-1)!.duration_time)).toBeCloseTo(1.2, 3);
  });

  it('CR08 a 30 fps chunk of an x265 clip whose media starts at 2/25 s shows at each output frame the clip grid frame covering it', async () => {
    // Output frames 16..23 at k/30 s show clip grid frames ⌊k · 25 / 30⌋; the grid starts at the clip's first frame.
    const [file] = await produce({ [CLIP_A]: join(dir, 'greys-x265.mp4') }, [clipChunk(CLIP_A, 'greys-x265.mp4', 16, 24, { profile: THIRTY })]);
    const shown = (await lumaMeans(file!)).map((mean) => Math.round((mean - 16) / 6));
    expect(shown).toEqual([13, 14, 15, 15, 16, 17, 18, 19]);
  });
});

describe('frame times a source stores rounded to its clock (§4.1 source frame placement row: fps round=near)', () => {
  it('CR09 a 30 fps WebM on its own 30 fps grid shows every frame once: a frame stored at 67 ms takes the slot at 66.67 ms', async () => {
    const [file] = await produce({ [CLIP_A]: join(dir, 'greys-30.webm') }, [clipChunk(CLIP_A, 'greys-30.webm', 0, 30, { profile: THIRTY })]);
    expect((await lumaMeans(file!)).map((mean) => Math.round((mean - 16) / 6))).toEqual(Array.from({ length: 30 }, (_unused, n) => n));
  });

  it('CR10 a 29.97 fps WebM on a 30 fps profile shows at each output frame the grid frame covering it', async () => {
    const [file] = await produce({ [CLIP_A]: join(dir, 'greys-2997.webm') }, [clipChunk(CLIP_A, 'greys-2997.webm', 0, 30, { profile: THIRTY })]);
    expect((await lumaMeans(file!)).map((mean) => Math.round((mean - 16) / 6))).toEqual(Array.from({ length: 30 }, (_unused, k) => Math.floor((k * 1000) / 1001)));
  });
});

describe('the last frame of a transition chunk (§7.17 chunk_encode row: every grid frame is kept)', () => {
  // greys.mp4: ten 25 fps frames of stored luma 16 + 20n, so frame 9 is 196 and frame 8 is 176.
  it.each([
    ['on its own rate', PROFILE, 10],
    ['on a faster profile', THIRTY, 12],
  ])('CR02 a chunk %s ends on the clip\'s last frame, not a repeat of the one before', async (_name, profile, frames) => {
    const [file] = await produce({ [CLIP_A]: join(dir, 'greys.mp4') }, [clipChunk(CLIP_A, 'greys.mp4', 0, frames, { profile })]);
    const means = await lumaMeans(file!);
    expect(means).toHaveLength(frames);
    expect(Math.abs(means.at(-1)! - 196)).toBeLessThan(4);
  });
});

describe('a chunk that starts inside a clip frame (§7.17 transition output profile row: output frame k shows the clip frame covering k / fps)', () => {
  // greys.mp4: ten 25 fps frames of stored luma 16 + 20n. On a 30 fps profile, output frame k shows frame ⌊k · 25 / 30⌋.
  it('CR03 a 25 fps clip split at output frame 5 of a 30 fps profile shows, chunk after chunk, the frames one window would', async () => {
    // Output frame 5 is at 1/6 s, inside frame 4 (0.16 to 0.2 s): the second chunk starts there, not at frame 4's start.
    const [first, second] = await produce({ [CLIP_A]: join(dir, 'greys.mp4') },
      [clipChunk(CLIP_A, 'greys.mp4', 0, 5, { profile: THIRTY }), clipChunk(CLIP_A, 'greys.mp4', 5, 12, { profile: THIRTY })]);
    const shown = [...await lumaMeans(first!), ...await lumaMeans(second!)];
    expect(shown).toHaveLength(12);
    shown.forEach((value, k) => expect(Math.abs(value - (16 + 20 * Math.floor((k * 25) / 30))), `output frame ${k}`).toBeLessThan(4));
  });

  // greys-ntsc.mp4: twenty 30000/1001 fps frames of stored luma 16 + 10n on a 1/30000 clock; frame n starts at n · 1001 ticks.
  it('CR04 a 29.97 fps clip split at output frame 7 of its own 29.97 fps profile shows every frame once, none repeated', async () => {
    const ntsc = { ...PROFILE, fps: r(30000, 1001), timeBase: r(1001, 30000) };
    const [first, second] = await produce({ [CLIP_A]: join(dir, 'greys-ntsc.mp4') },
      [clipChunk(CLIP_A, 'greys-ntsc.mp4', 0, 7, { profile: ntsc }), clipChunk(CLIP_A, 'greys-ntsc.mp4', 7, 20, { profile: ntsc })]);
    const shown = [...await lumaMeans(first!), ...await lumaMeans(second!)];
    expect(shown).toHaveLength(20);
    shown.forEach((value, k) => expect(Math.abs(value - (16 + 10 * k)), `output frame ${k}`).toBeLessThan(4));
  });
});


// §13.5 in/out row: each clip's in-point is a frame of that clip's own grid. Clip B here is 30 fps on the 25 fps output grid
// with its in-point at its own grid frame 30 (1.0 s); read as an output frame it would be 1.2 s. Clip A fills output frames
// [0, 40) and B follows with a Cut from output frame 40 for 25 output frames (its grid frames 30 to 60).
describe('a later clip at another rate entering at a non-zero in-point (§13.5 in/out row; frames-split §7.16)', () => {
  const AT_B30 = { startFrame: 40, inFrame: 30 };

  it('TI01 the later clip\'s chunk shows at output frame k its own grid frame inFrame + ⌊(k − startFrame) · 30 / 25⌋', async () => {
    const [file] = await produce({ [CLIP_B]: join(dir, 'clip-b30.mp4') }, [clipChunk(CLIP_B, 'clip-b30.mp4', 40, 65, { placement: AT_B30 })]);
    const shown = (await lumaMeans(file!)).map((mean) => Math.round((mean - 16) / 3));
    expect(shown).toEqual(Array.from({ length: 25 }, (_unused, j) => 30 + Math.floor((j * 30) / 25)));
  });

  it('TI02 the stitch starts the later clip\'s audio at its in-point on its own grid (1.0 s of it), not at the same number of output frames', async () => {
    const inputs = { [CLIP_A]: join(dir, 'clip-a.mp4'), [CLIP_B]: join(dir, 'clip-b30.mp4') };
    const [a, b] = await produce(inputs, [clipChunk(CLIP_A, 'clip-a.mp4', 0, 40), clipChunk(CLIP_B, 'clip-b30.mp4', 40, 65, { placement: AT_B30 })]);
    const [file] = await produce({ ...inputs, [CHUNKS[0]!]: a!, [CHUNKS[1]!]: b! }, [{
      kind: 'stitch', chunks: [{ inputId: CHUNKS[0], frames: { start: 0, end: 40 } }, { inputId: CHUNKS[1], frames: { start: 40, end: 65 } }],
      clips: [stitchClip(CLIP_A, 'clip-a.mp4', AT_A, 40, true), stitchClip(CLIP_B, 'clip-b30.mp4', AT_B30, 25, true)], crossfade: null, profile: PROFILE,
    }]);
    expect(await packets(file!)).toHaveLength(65);
    const source = await samples(join(dir, 'clip-b30.mp4'));
    // The clip's own tone levels, away from its 1.1 s change and its encoder's onset and tail.
    const [low, high] = [average(toneAmplitudes(source, 1000).slice(5, 50)), average(toneAmplitudes(source, 1500).slice(60, 95))];
    const signal = await samples(file!);
    const [ampLow, ampHigh] = [toneAmplitudes(signal, 1000), toneAmplitudes(signal, 1500)];
    // Output 1.6 s is the clip's 1.0 s: its 1000 Hz tone plays for 0.1 s (blocks 80 to 84) before the 1500 Hz tone. Read at
    // 1.2 s of the clip, the 1500 Hz tone would start at once.
    for (let block = 81; block <= 83; block += 1) {
      expect(Math.abs(ampLow[block]! / low - 1), `the clip's 1000 Hz tone at block ${block}`).toBeLessThan(0.15);
      expect(ampHigh[block]! / high, `no 1500 Hz tone yet at block ${block}`).toBeLessThan(0.1);
    }
    for (let block = 87; block <= 126; block += 1) expect(Math.abs(ampHigh[block]! / high - 1), `the clip's 1500 Hz tone at block ${block}`).toBeLessThan(0.15);
  });
});

// §13.5 output profile and placement row: a transition chunk's target is the clip's own display size, which transitionFitRect
// fits into the profile, so a clip of another shape keeps its shape in its encode chunks as it does in the window.
describe('a clip whose shape differs from the profile\'s (§13.5 output profile and placement row; frames-split §7.17)', () => {
  it.each([['opaque', PROFILE], ['transparent', ALPHA_PROFILE]] as const)('TF01 a narrower later clip\'s %s encode chunk is fitted with bars, not stretched to the profile', async (_name, profile) => {
    // The later clip's 48x36 display fits at (8, 0) in the 64x36 profile: columns 0-7 and 56-63 are bars, 8-55 the clip.
    const chunk = clipChunk(CLIP_B, 'clip-narrow.mp4', 40, 42, { profile, placement: AT_B, target: { width: 48, height: 36 } });
    const [file] = await produce({ [CLIP_B]: join(dir, 'clip-narrow.mp4') }, [chunk]);
    const { stdout } = await run('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-nostdin', ...(profile.alpha ? ['-c:v', 'libvpx-vp9'] : []), '-i', file!, '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgba', '-'], { encoding: 'buffer', maxBuffer: 1 << 24 });
    const pixels = stdout as unknown as Buffer;
    expect(pixels.length).toBe(64 * 36 * 4);
    // A bar is black when opaque and clear when transparent; the clip's columns are white and, when transparent, opaque.
    const bar = (x: number): number => (profile.alpha ? pixels[(18 * 64 + x) * 4 + 3]! : pixels[(18 * 64 + x) * 4]!);
    const row = Array.from({ length: 64 }, (_unused, x) => (bar(x) < 20 ? 'bar' : pixels[(18 * 64 + x) * 4]! > 235 ? 'clip' : 'edge'));
    const inner = row.slice(1, 7).concat(row.slice(57, 63));
    expect(inner.every(value => value === 'bar'), JSON.stringify(row)).toBe(true);
    expect(row.slice(9, 55).every(value => value === 'clip'), JSON.stringify(row)).toBe(true);
  });

  it('TW12 on an odd transparent frame with an odd offset the encode chunk places the clip exactly where the window does', async () => {
    const transparent = { ...ALPHA_PROFILE, width: 63, height: 36 };
    // The clip's 48x36 display fits at x = ⌊(63 − 48) / 2⌋ = 7 in the 63x36 profile, where a window's fit { x: 7, width: 48 } puts it.
    const [file] = await produce({ [CLIP_A]: join(dir, 'clip-narrow.mp4') }, [clipChunk(CLIP_A, 'clip-narrow.mp4', 30, 32, { profile: transparent, target: { width: 48, height: 36 } })]);
    const { stdout } = await run('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-nostdin', '-c:v', 'libvpx-vp9', '-i', file!, '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgba', '-'], { encoding: 'buffer', maxBuffer: 1 << 24 });
    const pixels = stdout as unknown as Buffer;
    expect(pixels.length).toBe(63 * 36 * 4);
    const alpha = (x: number): number => pixels[(18 * 63 + x) * 4 + 3]!;
    expect([alpha(6), alpha(7), alpha(54), alpha(55)]).toEqual([0, 255, 255, 0]);
  });
});

// A transparent pixel holds a colour nobody sees; an encode chunk keeps it out of the clip's edge, and a fade out of the clip.
describe('a cut-out through a transition on a transparent profile (inner#1615)', () => {
  const LOSSLESS_ALPHA = { ...ALPHA_PROFILE, encode: { crf: 4, preset: 'medium' } };

  /**
   * One row of a WebM's first frame.
   * @param file - The file.
   * @returns Each pixel's red, green, blue and alpha.
   */
  async function row(file: string): Promise<number[][]> {
    const { stdout } = await run('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-nostdin', '-c:v', 'libvpx-vp9', '-i', file, '-frames:v', '1', '-vf', 'scale=in_color_matrix=bt709:in_range=tv:flags=neighbor,format=rgba,crop=64:2:0:18',
      '-f', 'rawvideo', '-'], { encoding: 'buffer', maxBuffer: 1 << 24 });
    const pixels = stdout as unknown as Buffer;
    return Array.from({ length: 64 }, (_unused, x) => [...pixels.subarray(x * 4, x * 4 + 4)]);
  }

  it.each([['at its own size', FULL], ['fitted smaller, on an odd column', { x: 7, y: 0, width: 50, height: 28 }]])('TA01 an encode chunk keeps its edge %s', async (_name, fit) => {
    const profile = fit === FULL ? LOSSLESS_ALPHA : { ...LOSSLESS_ALPHA, height: 28 };
    const [file] = await produce({ [CLIP_A]: join(dir, 'clip-cut-out.mov') }, [clipChunk(CLIP_A, 'clip-cut-out.mov', 0, 2, { profile, target: { width: 64, height: 36 } })]);
    const seen = (await row(file!)).filter((pixel) => pixel[3]! > 64);
    expect(seen.length).toBeGreaterThan(20);
    for (const pixel of seen) expect(Math.max(...[215, 26, 26].map((value, at) => Math.abs(value - pixel[at]!))), JSON.stringify(seen)).toBeLessThanOrEqual(16);
  });

  it.skipIf(!GL)(`TA02 a fade into nothing leaves its colour and halves its alpha [${GL_SKIP}]`, async () => {
    const recipe = { ...windowChunk('fade', 35, 36, ['clip-cut-out.mov', 'clip-clear.mov']), profile: LOSSLESS_ALPHA };
    const [file] = await produce({ [CLIP_A]: join(dir, 'clip-cut-out.mov'), [CLIP_B]: join(dir, 'clip-clear.mov') }, [recipe]);
    const seen = (await row(file!)).slice(0, 32);
    for (const pixel of seen) {
      expect(Math.abs(pixel[3]! - 128), JSON.stringify(seen)).toBeLessThanOrEqual(4);
      expect(Math.max(...[215, 26, 26].map((value, at) => Math.abs(value - pixel[at]!))), JSON.stringify(seen)).toBeLessThanOrEqual(16);
    }
  });
});

// §13.5 output profile and placement row: the encode chunk and the window both decode a clip with its own plan matrix; the
// output is BT.709. A BT.601 clip therefore keeps its colour in both.
describe('a clip whose plan matrix is not BT.709 (§13.5 output profile and placement row)', () => {
  const MIDDLE: Rect = { x: 16, y: 8, width: 32, height: 20 };

  it('TM00 (guard) the BT.601 fixture is its colour under BT.601 and visibly another under BT.709', async () => {
    const right = await rgbFrames(join(dir, 'clip-601.mp4'));
    const wrong = await rgbFrames(join(dir, 'clip-601.mp4'), [], 'scale=in_color_matrix=bt709:flags=accurate_rnd+full_chroma_int,format=rgb24');
    meanRgb(right.frames[0]!, right.width, MIDDLE).forEach((channel, at) => expect(Math.abs(channel - RED_601[at]!)).toBeLessThan(3));
    expect(Math.max(...meanRgb(wrong.frames[0]!, wrong.width, MIDDLE).map((channel, at) => Math.abs(channel - RED_601[at]!)))).toBeGreaterThan(10);
  });

  it('TM01 the encode chunk of a BT.601 clip shows its colour on the BT.709 output', async () => {
    const [file] = await produce({ [CLIP_B]: join(dir, 'clip-601.mp4') }, [clipChunk(CLIP_B, 'clip-601.mp4', 40, 44, { placement: AT_B, profile: LOSSLESS, target: { colorMatrix: 'bt601' } })]);
    expectBt709((await probe(file!)).streams.find(stream => stream.codec_type === 'video')!);
    const { width, frames } = await rgbFrames(file!);
    expect(frames).toHaveLength(4);
    frames.forEach((frame, j) => meanRgb(frame, width, MIDDLE).forEach((channel, at) => expect(Math.abs(channel - RED_601[at]!), `frame ${j} ${'RGB'[at]}`).toBeLessThan(6)));
  });

  it.skipIf(!GL)(`TM02 the window shows a BT.601 clip in the colour its encode chunk shows [${GL_SKIP}]`, async () => {
    const inputs = { [CLIP_A]: join(dir, 'clip-a.mp4'), [CLIP_B]: join(dir, 'clip-601.mp4') };
    // wipeRight at output frame 39 (progress 0.9) shows clip B over columns 0..57.
    const window = { ...windowChunk('wipeRight', 39, 40, ['clip-a.mp4', 'clip-601.mp4'], [{}, { colorMatrix: 'bt601' }]), profile: LOSSLESS };
    const [shown] = await produce(inputs, [window]);
    const [chunk] = await produce(inputs, [clipChunk(CLIP_B, 'clip-601.mp4', 40, 41, { placement: AT_B, profile: LOSSLESS, target: { colorMatrix: 'bt601' } })]);
    const area: Rect = { x: 8, y: 8, width: 32, height: 20 };
    const [inWindow, inChunk] = await Promise.all([rgbFrames(shown!), rgbFrames(chunk!)]);
    const [w, c] = [meanRgb(inWindow.frames[0]!, inWindow.width, area), meanRgb(inChunk.frames[0]!, inChunk.width, area)];
    w.forEach((channel, at) => expect(Math.abs(channel - RED_601[at]!), `window ${'RGB'[at]}`).toBeLessThan(6));
    w.forEach((channel, at) => expect(Math.abs(channel - c[at]!), `window against chunk ${'RGB'[at]}`).toBeLessThan(3));
  });
});

// §13.5 chunking and jobs row: the encode chunk, the window and the stitch each check the frames they wrote against their
// output frames, and an output that is not refuses the job without storing it.
describe('every transition job checks the frames it wrote (§13.5 chunking and jobs row)', () => {
  it('TK01 an encode chunk whose written frames are fewer than its output frames fails and stores nothing', async () => {
    hook.truncate = true;
    const { report, stored } = await runJob({ [CLIP_A]: join(dir, 'clip-a.mp4') }, [clipChunk(CLIP_A, 'clip-a.mp4', 0, 10)]);
    expect([report.ok, report.outputs, stored]).toEqual([false, [], [false]]);
  });

  it.skipIf(!GL)(`TK02 a window chunk whose written frames are fewer than its output frames fails and stores nothing [${GL_SKIP}]`, async () => {
    hook.truncate = true;
    const { report, stored } = await runJob({ [CLIP_A]: join(dir, 'clip-a.mp4'), [CLIP_B]: join(dir, 'clip-b.mp4') }, [windowChunk('fade', 30, 40)]);
    expect([report.ok, report.outputs, stored]).toEqual([false, [], [false]]);
  });

  it('TK03 a transition stitch whose chunks hold fewer frames than their output frames fails and stores nothing', async () => {
    const inputs = { [CLIP_A]: join(dir, 'clip-a.mp4'), [CLIP_B]: join(dir, 'clip-b.mp4') };
    // The first chunk holds clip A's output frames [0, 30) but is stitched as [0, 40).
    const [short, b] = await produce(inputs, [clipChunk(CLIP_A, 'clip-a.mp4', 0, 30), clipChunk(CLIP_B, 'clip-b.mp4', 40, 80, { placement: { startFrame: 40, inFrame: 0 } })]);
    const { report, stored } = await runJob({ ...inputs, [CHUNKS[0]!]: short!, [CHUNKS[1]!]: b! }, [{
      kind: 'stitch', chunks: [{ inputId: CHUNKS[0], frames: { start: 0, end: 40 } }, { inputId: CHUNKS[1], frames: { start: 40, end: 80 } }],
      clips: [stitchClip(CLIP_A, 'clip-a.mp4', AT_A, 40, true), stitchClip(CLIP_B, 'clip-b.mp4', { startFrame: 40, inFrame: 0 }, 40, true)], crossfade: null, profile: PROFILE,
    }]);
    expect([report.ok, report.outputs, stored]).toEqual([false, [], [false]]);
  });
});

describe('transition_window (§7.17 transition_window and transition output profile rows; §5.4 chunking and stitching rows) — MiniToolContainerGl only', () => {
  const inputs = (): Record<string, string> => ({ [CLIP_A]: join(dir, 'clip-a.mp4'), [CLIP_B]: join(dir, 'clip-b.mp4') });

  /**
   * The two clips' flat greys as stored.
   * @returns Clip A's and clip B's first-frame luma.
   */
  async function greys(): Promise<[number, number]> {
    return [(await lumaMeans(join(dir, 'clip-a.mp4')))[0]!, (await lumaMeans(join(dir, 'clip-b.mp4')))[0]!];
  }

  it.skipIf(!GL)(`TW01 fade: output frame k is A mixed into B at progress (k - startFrame) / frameCount [${GL_SKIP}]`, async () => {
    const [file] = await produce(inputs(), [windowChunk('fade', 30, 40)]);
    const [a, b] = await greys();
    const means = await lumaMeans(file!);
    expect(means).toHaveLength(10);
    means.forEach((mean, i) => expect(Math.abs(mean - (a + (b - a) * i / 10)), `frame ${30 + i}`).toBeLessThan(3));
  });

  /**
   * Require each column away from the wipe edge to be clip A's or clip B's grey, as the gl-transitions shader decides per pixel centre.
   * @param file - The window chunk.
   * @param isB - Whether a column centre (x + 0.5) / width shows B at a progress.
   * @returns Nothing.
   */
  async function expectWipe(file: string, isB: (centre: number, progress: number) => boolean): Promise<void> {
    const [a, b] = await greys();
    const frames = await columnMeans(file);
    expect(frames).toHaveLength(10);
    frames.forEach((columns, i) => {
      const progress = i / 10;
      const sides = columns.map((_mean, x) => isB((x + 0.5) / columns.length, progress));
      columns.forEach((mean, x) => {
        const nearEdge = sides.slice(Math.max(0, x - 2), x + 3).some(side => side !== sides[x]);
        if (!nearEdge) expect(Math.abs(mean - (sides[x] ? b : a)), `frame ${30 + i} column ${x}`).toBeLessThan(6);
      });
    });
  }

  it.skipIf(!GL)(`TW02 wipeLeft: B shows where 1 - x <= progress, entering from the right [${GL_SKIP}]`, async () => {
    const [file] = await produce(inputs(), [windowChunk('wipeLeft', 30, 40)]);
    await expectWipe(file!, (centre, progress) => progress >= 1 - centre);
  });

  it.skipIf(!GL)(`TW03 wipeRight: B shows where x <= progress, entering from the left [${GL_SKIP}]`, async () => {
    const [file] = await produce(inputs(), [windowChunk('wipeRight', 30, 40)]);
    await expectWipe(file!, (centre, progress) => progress >= centre);
  });

  it.skipIf(!GL)(`TW04 a window chunk opens with an IDR and is written with the profile: H.264 yuv420p 64x36, time base 1/25, BT.709 tags [${GL_SKIP}]`, async () => {
    const [file] = await produce(inputs(), [windowChunk('fade', 30, 40)]);
    const { streams } = await probe(file!);
    expect(streams.map(stream => stream.codec_type)).toEqual(['video']);
    const video = streams[0]!;
    expect([video.codec_name, video.pix_fmt, video.width, video.height, video.time_base]).toEqual(['h264', 'yuv420p', 64, 36, '1/25']);
    expectBt709(video);
    const list = await packets(file!);
    expect(list.map(packet => Number(packet.pts_time))).toEqual(Array.from({ length: 10 }, (_unused, n) => n / 25));
    expect(list[0]!.flags).toContain('K');
  });

  it.skipIf(!GL)(`TW05 a window chunk has the codec headers of the profile's chunk_encode chunks, and the transition stitch joins [encode, window, encode] [${GL_SKIP}]`, async () => {
    const [before, after] = await produce(inputs(), [clipChunk(CLIP_A, 'clip-a.mp4', 0, 30), clipChunk(CLIP_B, 'clip-b.mp4', 40, 70, { placement: AT_B })]);
    const [window] = await produce(inputs(), [windowChunk('fade', 30, 40)]);
    expect(await codecHeaders(window!)).toEqual(await codecHeaders(before!));
    expect(await codecHeaders(after!)).toEqual(await codecHeaders(before!));
    const [file] = await produce({ ...inputs(), [CHUNKS[0]!]: before!, [CHUNKS[1]!]: window!, [CHUNKS[2]!]: after! }, [{
      kind: 'stitch', chunks: [{ inputId: CHUNKS[0], frames: { start: 0, end: 30 } }, { inputId: CHUNKS[1], frames: { start: 30, end: 40 } }, { inputId: CHUNKS[2], frames: { start: 40, end: 70 } }],
      clips: [stitchClip(CLIP_A, 'clip-a.mp4', AT_A, 40, true), stitchClip(CLIP_B, 'clip-b.mp4', AT_B, 40, true)], crossfade: WINDOW, profile: PROFILE,
    }]);
    const list = await packets(file!);
    expect(list.map(packet => Number(packet.pts_time))).toEqual(Array.from({ length: 70 }, (_unused, n) => n / 25));
    expect([0, 30, 40].map(n => list[n]!.flags.includes('K'))).toEqual([true, true, true]);
    const [a, b] = await greys();
    const means = await lumaMeans(file!);
    for (let i = 0; i < 10; i += 1) expect(Math.abs(means[30 + i]! - (a + (b - a) * i / 10)), `frame ${30 + i}`).toBeLessThan(3);
  });

  it.skipIf(!GL)(`TW06 progress is continuous across two window chunks: the second starts at progress 0.5, not 0 [${GL_SKIP}]`, async () => {
    const [first, second] = await produce(inputs(), [windowChunk('fade', 30, 35), windowChunk('fade', 35, 40)]);
    const [a, b] = await greys();
    const means = [...await lumaMeans(first!), ...await lumaMeans(second!)];
    expect(means).toHaveLength(10);
    means.forEach((mean, i) => expect(Math.abs(mean - (a + (b - a) * i / 10)), `frame ${30 + i}`).toBeLessThan(3));
    expect((await packets(second!))[0]!.flags).toContain('K');
  });

  it.skipIf(!GL)(`TW09 a transparent clip keeps its alpha through the window on a transparent profile [${GL_SKIP}]`, async () => {
    // At output frame 30 the fade's progress is 0, so the window shows clip A, the grey at straight alpha 64.
    const recipe = { ...windowChunk('fade', 30, 31, ['clip-alpha.webm', 'clip-b.mp4']), profile: ALPHA_PROFILE };
    const [file] = await produce({ [CLIP_A]: join(dir, 'clip-alpha.webm'), [CLIP_B]: join(dir, 'clip-b.mp4') }, [recipe]);
    const alpha = await yPlanes(file!, ['-c:v', 'libvpx-vp9'], 'a');
    expect(alpha.frames).toHaveLength(1);
    const mean = alpha.frames[0]!.reduce((sum, value) => sum + value, 0) / alpha.frames[0]!.length;
    expect(Math.abs(mean - 64)).toBeLessThan(3);
  });

  it.skipIf(!GL).each([['clip-blue.mp4', 'bt709', [155, 255, 255]], ['clip-blue-601.mp4', 'bt601', [174, 255, 255]]] as const)(`TW10 the blue of %s (%s) that is brighter than RGB holds keeps its colour through the window [${GL_SKIP}]`, async (name, colorMatrix, want) => {
    const [file] = await produce({ [CLIP_A]: join(dir, name), [CLIP_B]: join(dir, 'clip-b.mp4') }, [windowChunk('fade', 30, 31, [name, 'clip-b.mp4'], [{ colorMatrix }, {}])]);
    const { frames, width } = await rgbFrames(file!);
    const seen = meanRgb(frames[0]!, width, { x: 8, y: 8, width: 48, height: 20 });
    want.forEach((value, at) => expect(Math.abs(seen[at]! - value), seen.join(',')).toBeLessThan(4));
  });

  it.skipIf(!GL)(`TF02 a narrower later clip lies in the window where its encode chunk puts it [${GL_SKIP}]`, async () => {
    // wipeRight at output frame 39 (progress 0.9) shows clip B over columns 0..57; its fit is (8, 0, 48, 36).
    const window = windowChunk('wipeRight', 39, 40, ['clip-a.mp4', 'clip-narrow.mp4'], [{}, { fit: { x: 8, y: 0, width: 48, height: 36 } }]);
    const [file] = await produce({ [CLIP_A]: join(dir, 'clip-a.mp4'), [CLIP_B]: join(dir, 'clip-narrow.mp4') }, [window]);
    const [columns] = await columnMeans(file!);
    expect(columns!.slice(1, 7).every(value => value < 30), JSON.stringify(columns)).toBe(true);
    expect(columns!.slice(9, 55).every(value => value > 225), JSON.stringify(columns)).toBe(true);
  });
});

// §13.5 preview-export parity row and frames-split §7.17: the window draws the gl-transitions shader the browser preview draws,
// and a paused frame matches it within 2/255. The reference is that shader's own formula over the two clips' frames at the
// window's output frame k (progress p = (k − startFrame) ÷ frameCount, pixel centres at (x + 0.5) ÷ width): fade is
// mix(a, b, p), wipeLeft takes b where 1 − x ≤ p, wipeRight where x ≤ p. The clips are textured greys and the profile is
// lossless, so every pixel tells which frame and which side it took.
describe.skipIf(!GL)(`GL parity with the preview's shaders (§13.5 preview-export parity row) [${GL_SKIP}]`, () => {
  const SHADERS = {
    fade: (a: number, b: number, _x: number, p: number): number => a * (1 - p) + b * p,
    wipeLeft: (a: number, b: number, x: number, p: number): number => (1 - x <= p ? b : a),
    wipeRight: (a: number, b: number, x: number, p: number): number => (x <= p ? b : a),
  } as const;

  it.each(['fade', 'wipeLeft', 'wipeRight'] as const)('TP01 %s: every pixel of every window frame is within 2/255 of the shader\'s', async (transition) => {
    const recipe = { ...windowChunk(transition, 30, 40, ['tex-a.mp4', 'tex-b.mp4']), profile: LOSSLESS };
    const [file] = await produce({ [CLIP_A]: join(dir, 'tex-a.mp4'), [CLIP_B]: join(dir, 'tex-b.mp4') }, [recipe]);
    const [out, a, b] = await Promise.all([rgbFrames(file!), rgbFrames(join(dir, 'tex-a.mp4')), rgbFrames(join(dir, 'tex-b.mp4'))]);
    expect(out.frames).toHaveLength(10);
    const worst: string[] = [];
    out.frames.forEach((frame, i) => {
      // Output frame 30 + i shows clip A's grid frame 30 + i and clip B's grid frame i (both at the output rate).
      const [from, to] = [a.frames[30 + i]!, b.frames[i]!];
      const progress = i / 10;
      for (let at = 0; at < frame.length; at += 1) {
        const x = ((Math.floor(at / 3) % out.width) + 0.5) / out.width;
        const expected = Math.round(SHADERS[transition](from[at]!, to[at]!, x, progress));
        if (Math.abs(frame[at]! - expected) > 2) worst.push(`frame ${30 + i} byte ${at}: ${frame[at]} against ${expected}`);
      }
    });
    expect(worst.slice(0, 5), `${worst.length} values beyond 2/255`).toEqual([]);
  });
});

describe('transition stitch audio (§7.17 stitch and transition output profile rows: acrossfade c1=tri:c2=tri, Cut joins directly, no audio is silence)', () => {
  /**
   * Encode the clips' chunks with the profile and run the transition stitch over them: clip A from output frame 0, clip B
   * from 30 under a transition or from 40 after a Cut, each 40 output frames.
   * @param chunks - Per chunk: its clip and its first and end output frame.
   * @param audio - Whether clip A's and clip B's audio plays.
   * @param crossfade - The crossfade window, null for a Cut.
   * @param names - Clip A's and clip B's fixtures.
   * @returns The stitched file.
   */
  async function transitionStitch(chunks: [string, number, number][], audio: [boolean, boolean], crossfade: typeof WINDOW | null,
    names: [string, string] = ['clip-a.mp4', 'clip-b.mp4']): Promise<string> {
    const inputs = { [CLIP_A]: join(dir, names[0]), [CLIP_B]: join(dir, names[1]) };
    const atB = crossfade === null ? { startFrame: 40, inFrame: 0 } : AT_B;
    const files = await produce(inputs, chunks.map(([clip, start, end]) => (clip === CLIP_A ? clipChunk(CLIP_A, names[0], start, end)
      : clipChunk(CLIP_B, names[1], start, end, { placement: atB }))));
    const [file] = await produce({ ...inputs, ...Object.fromEntries(files.map((path, at) => [CHUNKS[at]!, path])) }, [{
      kind: 'stitch', chunks: chunks.map(([_clip, start, end], at) => ({ inputId: CHUNKS[at], frames: { start, end } })),
      clips: [stitchClip(CLIP_A, names[0], AT_A, 40, audio[0]), stitchClip(CLIP_B, names[1], atB, 40, audio[1])], crossfade, profile: PROFILE,
    }]);
    return file!;
  }

  /**
   * The source tones' amplitudes, read from the clips themselves.
   * @returns Clip A's 500 Hz and clip B's 1500 Hz amplitude.
   */
  async function sourceAmplitudes(): Promise<[number, number]> {
    const mean = (list: number[]): number => list.reduce((sum, value) => sum + value, 0) / list.length;
    return [mean(toneAmplitudes(await samples(join(dir, 'clip-a.mp4')), 500)), mean(toneAmplitudes(await samples(join(dir, 'clip-b.mp4')), 1500))];
  }

  /**
   * Require the stitched audio to be one AAC 48 kHz stream of the expected length.
   * @param file - The stitched file.
   * @param seconds - The expected duration.
   * @returns Nothing.
   */
  async function expectAudio(file: string, seconds: number): Promise<void> {
    const audio = (await probe(file)).streams.filter(stream => stream.codec_type === 'audio');
    expect(audio.map(stream => [stream.codec_name, stream.sample_rate])).toEqual([['aac', '48000']]);
    expect(Math.abs(Number(audio[0]!.duration) - seconds)).toBeLessThanOrEqual(1024 / 48000);
  }

  // Blocks are 20 ms; the first two and last two are skipped for the encoder's onset and tail, and blocks next to a junction for its
  // spread. AAC moves a steady tone's block amplitude by up to about 4 % (FFmpeg 7.1 reference run), hence 8 % for an unchanged
  // clip; a quarter-sine crossfade (qsin) is off the linear gain by over 20 % mid-window, against the 6 % allowed.
  // The junction keeps one stereo layout, as the preview plays it: a first clip that is silent or mono does not fold the
  // second clip's stereo into mono (concat and acrossfade take the first input's layout).
  it('TS05 Cut after a silent clip: the output is stereo and clip B\'s left-only tone stays on the left', async () => {
    const file = await transitionStitch([[CLIP_A, 0, 40], [CLIP_B, 40, 80]], [false, true], null, ['clip-a.mp4', 'clip-b-stereo.mp4']);
    const audio = (await probe(file)).streams.filter(stream => stream.codec_type === 'audio') as unknown as { channels: number }[];
    expect(audio.map(stream => stream.channels)).toEqual([2]);
    const level = async (path: string, from: number, channel: string): Promise<number> => {
      const { stderr } = await run('ffmpeg', ['-v', 'info', '-ss', String(from), '-t', '1', '-i', path, '-af', `pan=mono|c0=${channel},astats=metadata=0:reset=0`, '-f', 'null', '-'], { maxBuffer: 1 << 24 });
      return Number(/RMS level dB: (-?[\d.]+|-inf)/u.exec(String(stderr))?.[1]?.replace('-inf', '-200') ?? '0');
    };
    // Clip B plays from 1.6 s; its left channel keeps the source's level, unboosted, and its right stays silent.
    expect(Math.abs(await level(file, 2, 'c0') - await level(join(dir, 'clip-b-stereo.mp4'), 0.4, 'c0'))).toBeLessThan(1);
    expect(await level(file, 2, 'c1')).toBeLessThan(-60);
  });

  it('TS06 a mono clip plays at its own level on both channels, as the preview plays it', async () => {
    const file = await transitionStitch([[CLIP_A, 0, 40], [CLIP_B, 40, 80]], [true, true], null, ['clip-a.mp4', 'clip-b-mono.mp4']);
    const level = async (path: string, from: number, channel: string): Promise<number> => {
      const { stderr } = await run('ffmpeg', ['-v', 'info', '-ss', String(from), '-t', '1', '-i', path, '-af', `pan=mono|c0=${channel},astats=metadata=0:reset=0`, '-f', 'null', '-'], { maxBuffer: 1 << 24 });
      return Number(/RMS level dB: (-?[\d.]+|-inf)/u.exec(String(stderr))?.[1]?.replace('-inf', '-200') ?? '0');
    };
    const source = await level(join(dir, 'clip-b-mono.mp4'), 0.4, 'c0');
    expect(Math.abs(await level(file, 2, 'c0') - source)).toBeLessThan(1);
    expect(Math.abs(await level(file, 2, 'c1') - source)).toBeLessThan(1);
  });

  it('TS01 Cut (crossfade null): clip A\'s audio then clip B\'s, joined directly with no fade', async () => {
    const file = await transitionStitch([[CLIP_A, 0, 40], [CLIP_B, 40, 80]], [true, true], null);
    expect(await packets(file)).toHaveLength(80);
    await expectAudio(file, 3.2);
    const [a, b] = await sourceAmplitudes();
    const signal = await samples(file);
    const [ampA, ampB] = [toneAmplitudes(signal, 500), toneAmplitudes(signal, 1500)];
    for (let block = 2; block <= 78; block += 1) {
      expect(Math.abs(ampA[block]! / a - 1), `A at block ${block}`).toBeLessThan(0.08);
      expect(ampB[block]! / b, `no B at block ${block}`).toBeLessThan(0.03);
    }
    for (let block = 81; block <= 157; block += 1) {
      expect(Math.abs(ampB[block]! / b - 1), `B at block ${block}`).toBeLessThan(0.08);
      expect(ampA[block]! / a, `no A at block ${block}`).toBeLessThan(0.03);
    }
  });

  it('TS02 a transition crossfades the window\'s audio with linear (tri) gains and leaves each clip unchanged outside it', async () => {
    // The window's video chunk here is clip A's frames 30 to 40 encoded with the profile: the stitch only stream-copies chunk video.
    const file = await transitionStitch([[CLIP_A, 0, 30], [CLIP_A, 30, 40], [CLIP_B, 40, 70]], [true, true], WINDOW);
    const list = await packets(file);
    expect(list.map(packet => Number(packet.pts_time))).toEqual(Array.from({ length: 70 }, (_unused, n) => n / 25));
    await expectAudio(file, 2.8);
    const [a, b] = await sourceAmplitudes();
    const signal = await samples(file);
    const [ampA, ampB] = [toneAmplitudes(signal, 500), toneAmplitudes(signal, 1500)];
    // Output [0, 1.2) is A alone, [1.2, 1.6) the crossfade (blocks 60 to 79), [1.6, 2.8) B alone.
    for (let block = 2; block <= 58; block += 1) {
      expect(Math.abs(ampA[block]! / a - 1), `A at block ${block}`).toBeLessThan(0.08);
      expect(ampB[block]! / b, `no B at block ${block}`).toBeLessThan(0.03);
    }
    for (let block = 61; block <= 78; block += 1) {
      const progress = ((block + 0.5) * 0.02 - 1.2) / 0.4;
      expect(Math.abs(ampA[block]! / a - (1 - progress)), `A gain at block ${block}`).toBeLessThan(0.06);
      expect(Math.abs(ampB[block]! / b - progress), `B gain at block ${block}`).toBeLessThan(0.06);
    }
    for (let block = 81; block <= 137; block += 1) {
      expect(Math.abs(ampB[block]! / b - 1), `B at block ${block}`).toBeLessThan(0.08);
      expect(ampA[block]! / a, `no A at block ${block}`).toBeLessThan(0.03);
    }
  });

  it('TS03 a clip without audio (audio false) contributes silence over its span', async () => {
    const file = await transitionStitch([[CLIP_A, 0, 30], [CLIP_A, 30, 40], [CLIP_B, 40, 70]], [true, false], WINDOW);
    await expectAudio(file, 2.8);
    const [a] = await sourceAmplitudes();
    const signal = await samples(file);
    const [ampA, rms] = [toneAmplitudes(signal, 500), blockRms(signal)];
    for (let block = 2; block <= 58; block += 1) expect(Math.abs(ampA[block]! / a - 1), `A at block ${block}`).toBeLessThan(0.08);
    for (let block = 81; block <= 137; block += 1) expect(rms[block]!, `silence at block ${block}`).toBeLessThan(1e-3);
  });
});
