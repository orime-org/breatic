// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Every path that turns a video's picture into RGB gives the colours the BT.709 formula gives, through a real FFmpeg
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
/** The picture's blocks, each one YUV colour in limited-range BT.709. */
const BLOCKS = LEVELS.flatMap((y) => CHROMA.flatMap((cb) => CHROMA.map((cr) => [y, cb, cr] as const)));
const [SIDE, COLUMNS] = [16, 24];
const [WIDTH, HEIGHT] = [SIDE * COLUMNS, SIDE * Math.ceil(BLOCKS.length / COLUMNS)];

/**
 * The colour a YUV one shows, by the BT.709 formula.
 * @param y - The luma code.
 * @param cb - The blue chroma code.
 * @param cr - The red chroma code.
 * @returns Red, green and blue, each held to 0 to 255.
 */
function shown(y: number, cb: number, cr: number): number[] {
  const [luma, blue, red] = [((y - 16) * 255) / 219, ((cb - 128) * 255) / 224, ((cr - 128) * 255) / 224];
  return [luma + 1.5748 * red, luma - 0.187324 * blue - 0.468124 * red, luma + 1.8556 * blue].map((value) => Math.min(255, Math.max(0, Math.round(value))));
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
 * @returns Each one's YUV, the colour it shows and the formula's.
 */
function off(at: (x: number, y: number) => number[], within: number): string[] {
  return BLOCKS.flatMap(([y, cb, cr], index) => {
    const want = shown(y, cb, cr);
    const seen = at((index % COLUMNS) * SIDE + SIDE / 2, Math.floor(index / COLUMNS) * SIDE + SIDE / 2);
    return want.some((value, channel) => Math.abs(value - seen[channel]!) > within) ? [`${y},${cb},${cr}: ${seen.join(',')} for ${want.join(',')}`] : [];
  });
}

/**
 * The colour of a pixel of a raw RGB24 picture.
 * @param rgb - The picture.
 * @returns The reader of one pixel.
 */
const pixels = (rgb: Buffer) => (x: number, y: number): number[] => [...rgb.subarray((y * WIDTH + x) * 3, (y * WIDTH + x) * 3 + 3)];

const FORMATS = ['yuv420p', 'yuv422p', 'yuv444p', 'yuva420p', 'yuva444p', 'yuv420p10le', 'yuv444p10le', 'yuva444p10le'];
const TAGGED = 'setparams=colorspace=bt709:range=tv';
/** One raw frame of the blocks in a format. */
const frame = new Map<string, Buffer>();
const raw = (format: string): string[] => ['-f', 'rawvideo', '-pix_fmt', format, '-s', `${WIDTH}x${HEIGHT}`, '-r', '10', '-i', '-'];

beforeAll(() => {
  const plane = (channel: number): Buffer => Buffer.from(Array.from({ length: WIDTH * HEIGHT }, (_unused, at) =>
    (BLOCKS[Math.floor(at / WIDTH / SIDE) * COLUMNS + Math.floor((at % WIDTH) / SIDE)] ?? [16, 128, 128])[channel]!));
  const full = Buffer.concat([plane(0), plane(1), plane(2), Buffer.alloc(WIDTH * HEIGHT, 255)]);
  for (const format of FORMATS) frame.set(format, ffmpeg([...raw('yuva444p'), '-vf', `scale=flags=neighbor:sws_dither=none,format=${format}`, '-f', 'rawvideo', '-'], full));
});
afterAll(() => { rmSync(dir, { recursive: true, force: true }); });

describe('the colours of a picture brighter and more saturated than RGB holds', () => {
  it.each(FORMATS.flatMap((format) => ['rgb24', 'rgba', 'rgb48be', 'rgba64be'].map((out) => [format, out] as const)))('come right out of a %s frame taken as %s', (format, out) => {
    const rgb = ffmpeg([...raw(format), '-vf', `${decodedPicture('bt709', 'tv', WIDTH, HEIGHT, { format: out })},scale=sws_dither=none,format=rgb24`, '-f', 'rawvideo', '-'], frame.get(format));
    expect(off(pixels(rgb), 4)).toEqual([]);
  });

  it.each(FORMATS)('come right in the cover of a %s video', (format) => {
    const source = join(dir, `cover-${format}.mkv`);
    ffmpeg([...raw(format), '-vf', TAGGED, '-c:v', 'ffv1', source], frame.get(format));
    const png = join(dir, `cover-${format}.png`);
    writeFileSync(png, execFileSync('ffmpeg', coverArgs(source, 'own-file', readProbeOutput(execFileSync('ffprobe', probeArgs(source, 'own-file')).toString('utf8'))), { maxBuffer: 1 << 26 }));
    expect(off(pixels(ffmpeg(['-i', png, '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'])), 4)).toEqual([]);
  });

  it.each([['an opaque', 'yuv420p', {}], ['a transparent', 'yuva420p', { output_format: 'webm', output_crf: 4 }]] as const)('come right out of an adjust of %s video that mixes its channels', async (_name, format, params) => {
    const [source, output] = [join(dir, `adjust-${format}.webm`), join(dir, `adjust-${format}-out.${format === 'yuv420p' ? 'mp4' : 'webm'}`)];
    ffmpeg([...raw(format), '-vf', TAGGED, '-c:v', 'libvpx-vp9', '-lossless', '1', '-auto-alt-ref', '0', source], frame.get(format));
    const probe = { ...readProbeOutput(execFileSync('ffprobe', probeArgs(source, 'own-file')).toString('utf8')), durationSeconds: 0.1 };
    await runSteps(opSteps('adjust', { value: { temperature: 1 }, ...params }, source, output, dir, probe));
    const yuv = ffmpeg([...(format === 'yuv420p' ? [] : ['-c:v', 'libvpx-vp9']), '-i', output, '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', format, '-']);
    // Read by the formula, so the result's own way back to RGB plays no part.
    const chroma = (x: number, y: number, at: number): number => yuv[WIDTH * HEIGHT * (1 + at / 4) + (y >> 1) * (WIDTH / 2) + (x >> 1)]!;
    expect(off((x, y) => shown(yuv[y * WIDTH + x]!, chroma(x, y, 0), chroma(x, y, 1)), 8)).toEqual([]);
  });
});
