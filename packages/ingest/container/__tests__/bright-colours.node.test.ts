// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Every path that turns a video's picture into RGB, or into another matrix, gives the colours the formula gives, through a real FFmpeg
 * (inner#1615): a video can hold YUV codes far outside RGB, a bright and very saturated blue most of all, and FFmpeg's
 * direct conversion to 8-bit RGB overflows on them and writes no blue at all.
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { opSteps } from '@ingest/jobs/op-args.js';
import { coverArgs, probeArgs, readProbeOutput } from '@ingest/probe-command.js';
import { decodedPicture } from '../playback-command.js';
import { runSteps } from '../run-steps.js';

const dir = mkdtempSync(join(tmpdir(), 'bright-colours-'));
const LEVELS = [16, 60, 120, 180, 235, 245, 255];
const CHROMA = [1, 16, 66, 128, 190, 240, 254];
/** The picture's blocks, each one limited-range YUV colour. */
const BLOCKS = LEVELS.flatMap((y) => CHROMA.flatMap((cb) => CHROMA.map((cr) => [y, cb, cr] as const)));
const [SIDE, COLUMNS] = [16, 24];
const [WIDTH, HEIGHT] = [SIDE * COLUMNS, SIDE * Math.ceil(BLOCKS.length / COLUMNS)];

/** What red and blue weigh in each matrix's luma. */
const WEIGHTS = { bt709: [0.2126, 0.0722], bt601: [0.299, 0.114], bt2020nc: [0.2627, 0.0593], smpte240m: [0.212, 0.087] } as const;
type Matrix = keyof typeof WEIGHTS;

/**
 * The colour a YUV one shows, by its matrix's formula.
 * @param y - The luma code.
 * @param cb - The blue chroma code.
 * @param cr - The red chroma code.
 * @param matrix - The matrix.
 * @returns Red, green and blue, each held to 0 to 255.
 */
function shown(y: number, cb: number, cr: number, matrix: Matrix = 'bt709'): number[] {
  const [kr, kb] = WEIGHTS[matrix];
  const luma = ((y - 16) * 255) / 219;
  const [red, blue] = [luma + (2 * (1 - kr) * (cr - 128) * 255) / 224, luma + (2 * (1 - kb) * (cb - 128) * 255) / 224];
  return [red, (luma - kr * red - kb * blue) / (1 - kr - kb), blue].map((value) => Math.min(255, Math.max(0, Math.round(value))));
}

/**
 * Run FFmpeg.
 * @param args - Its arguments.
 * @param input - What it reads on stdin.
 * @returns What it wrote to stdout.
 */
function ffmpeg(args: readonly string[], input?: Buffer): Buffer {
  return execFileSync('ffmpeg', ['-v', 'error', '-y', ...args], { input, stdio: ['pipe', 'pipe', 'pipe'], maxBuffer: 1 << 26 });
}

/**
 * The blocks whose middle shows another colour than the formula gives.
 * @param at - The colour of the pixel at a column and a row.
 * @param within - How far a channel may be.
 * @param matrix - The matrix the blocks are in.
 * @returns Each one's YUV, the colour it shows and the formula's.
 */
function off(at: (x: number, y: number) => number[], within: number, matrix: Matrix = 'bt709'): string[] {
  return BLOCKS.flatMap(([y, cb, cr], index) => {
    const want = shown(y, cb, cr, matrix);
    const seen = at((index % COLUMNS) * SIDE + SIDE / 2, Math.floor(index / COLUMNS) * SIDE + SIDE / 2);
    return want.some((value, channel) => Math.abs(value - seen[channel]!) > within) ? [`${y},${cb},${cr}: ${seen.join(',')} for ${want.join(',')}`] : [];
  });
}

/**
 * The colour of a pixel of a raw RGB24 picture.
 * @param rgb - The picture.
 * @param width - Its width.
 * @returns The reader of one pixel.
 */
const pixels = (rgb: Buffer, width = WIDTH) => (x: number, y: number): number[] => [...rgb.subarray((y * width + x) * 3, (y * width + x) * 3 + 3)];

/**
 * The colour of a pixel of a raw 4:2:0 BT.709 picture, read by the formula, so FFmpeg's way to RGB plays no part.
 * @param yuv - The picture.
 * @param width - Its width.
 * @param height - Its height.
 * @returns The reader of one pixel.
 */
function pixels420(yuv: Buffer, width: number, height: number): (x: number, y: number) => number[] {
  const [across, down] = [Math.ceil(width / 2), Math.ceil(height / 2)];
  const chroma = (x: number, y: number, plane: number): number => yuv[width * height + plane * across * down + (y >> 1) * across + (x >> 1)]!;
  return (x, y) => shown(yuv[y * width + x]!, chroma(x, y, 0), chroma(x, y, 1));
}

const FORMATS = ['yuv420p', 'yuv422p', 'yuv444p', 'yuva420p', 'yuva444p', 'yuv420p10le', 'yuv444p10le', 'yuva444p10le'];
const TAGGED = 'setparams=colorspace=bt709:range=tv';
/** One raw frame of the blocks in a format, at the blocks' own size (0) and a column and a row larger (1). */
const frame = new Map<string, Buffer>();
const raw = (format: string, odd = 0): string[] => ['-f', 'rawvideo', '-pix_fmt', format, '-s', `${WIDTH + odd}x${HEIGHT + odd}`, '-r', '10', '-i', '-'];

beforeAll(() => {
  const plane = (channel: number): Buffer => Buffer.from(Array.from({ length: WIDTH * HEIGHT }, (_unused, at) =>
    (BLOCKS[Math.floor(at / WIDTH / SIDE) * COLUMNS + Math.floor((at % WIDTH) / SIDE)] ?? [16, 128, 128])[channel]!));
  const full = Buffer.concat([plane(0), plane(1), plane(2), Buffer.alloc(WIDTH * HEIGHT, 255)]);
  // `pad` keeps an odd size in 4:4:4 only.
  for (const format of FORMATS) for (const odd of [0, 1]) frame.set(`${format}+${odd}`, ffmpeg([...raw('yuva444p'), '-vf', `pad=${WIDTH + odd}:${HEIGHT + odd},scale=flags=neighbor:sws_dither=none,format=${format}`, '-f', 'rawvideo', '-'], full));
});
afterAll(() => { rmSync(dir, { recursive: true, force: true }); });

describe('the colours of a picture brighter and more saturated than RGB holds', () => {
  it.each(FORMATS.flatMap((format) => ['rgb24', 'rgba', 'rgb48be', 'rgba64be'].map((out) => [format, out] as const)))('come right out of a %s frame taken as %s', (format, out) => {
    const rgb = ffmpeg([...raw(format), '-vf', `${decodedPicture('bt709', 'tv', WIDTH, HEIGHT, { format: out })},scale=sws_dither=none,format=rgb24`, '-f', 'rawvideo', '-'], frame.get(`${format}+0`));
    expect(off(pixels(rgb), 4)).toEqual([]);
  });

  // FFmpeg changes a matrix by way of 8-bit RGB when it writes 8 bits, at an odd width with the conversion that overflows.
  it.each((Object.keys(WEIGHTS) as Matrix[]).flatMap((matrix) => ['yuv420p', 'yuv444p', 'yuv420p10le', 'yuv444p10le'].flatMap((format) => [0, 1].map((odd) => [matrix, format, odd] as const))))(
    'come right in the playback picture of a %s %s video, %d pixels wider than even', (matrix, format, odd) => {
      const [width, height] = [WIDTH + odd, HEIGHT + odd];
      const yuv = ffmpeg([...raw(format, odd), '-vf', decodedPicture(matrix, 'tv', width, height, { format: 'yuv420p', bt709: true }), '-f', 'rawvideo', '-'], frame.get(`${format}+${odd}`));
      expect(off(pixels420(yuv, width, height), 5, matrix)).toEqual([]);
    });

  it.each([...FORMATS.map((format) => [format, 0] as const), ...['yuv420p', 'yuv422p', 'yuva420p', 'yuv420p10le'].map((format) => [format, 1] as const)])('come right in the cover of a %s video, %d pixels wider than even', (format, odd) => {
    const source = join(dir, `cover-${format}-${odd}.mkv`);
    ffmpeg([...raw(format, odd), '-vf', TAGGED, '-c:v', 'ffv1', source], frame.get(`${format}+${odd}`));
    const png = join(dir, `cover-${format}-${odd}.png`);
    writeFileSync(png, execFileSync('ffmpeg', coverArgs(source, 'own-file', readProbeOutput(execFileSync('ffprobe', probeArgs(source, 'own-file')).toString('utf8'))), { maxBuffer: 1 << 26 }));
    expect(off(pixels(ffmpeg(['-i', png, '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-']), WIDTH + odd), 4)).toEqual([]);
  });

  it.each([['an opaque', 'yuv420p', {}], ['a transparent', 'yuva420p', { output_format: 'webm', output_crf: 4 }]] as const)('come right out of an adjust of %s video that mixes its channels', async (_name, format, params) => {
    const [source, output] = [join(dir, `adjust-${format}.webm`), join(dir, `adjust-${format}-out.${format === 'yuv420p' ? 'mp4' : 'webm'}`)];
    ffmpeg([...raw(format), '-vf', TAGGED, '-c:v', 'libvpx-vp9', '-lossless', '1', '-auto-alt-ref', '0', source], frame.get(`${format}+0`));
    const probe = { ...readProbeOutput(execFileSync('ffprobe', probeArgs(source, 'own-file')).toString('utf8')), durationSeconds: 0.1 };
    await runSteps(opSteps('adjust', { value: { temperature: 1 }, ...params }, source, output, dir, probe));
    const yuv = ffmpeg([...(format === 'yuv420p' ? [] : ['-c:v', 'libvpx-vp9']), '-i', output, '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', format, '-']);
    expect(off(pixels420(yuv, WIDTH, HEIGHT), 8)).toEqual([]);
  });
});
