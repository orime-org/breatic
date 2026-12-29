// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * What the presentation and the planned tools make of a cut-out, through a real FFmpeg (inner#1615): a transparent pixel
 * holds black nobody sees, and every picture built here, the edit file, a split's or a lip sync's WebM and a frame's PNG,
 * keeps it out of the cut-out's edge when it changes the size or halves the chroma.
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { opSteps } from '@ingest/jobs/op-args.js';
import { probeArgs, readProbeOutput } from '@ingest/probe-command.js';
import { packedCarrierWidth } from '@shared/mini-tools/video-encode-plan.js';
import { editPicture } from '../edit-command.js';
import { decodedPicture, picture } from '../playback-command.js';
import { runSteps } from '../run-steps.js';

const dir = mkdtempSync(join(tmpdir(), 'transparent-picture-'));
const RED = [215, 26, 26];
const SOURCE = join(dir, 'source.mov');
const EDIT = join(dir, 'edit.mov');
const DECODER = ['-c:v', 'libvpx-vp9'];
const COLOR = { matrix: 'bt709', transfer: 'bt709', primaries: 'bt709', range: 'tv', chromaLocation: 'left' } as const;
// A 4:2:0 frame's chroma read once to each pair, as the presentation's decoder and players read it.
const RGBA = 'scale=in_color_matrix=bt709:in_range=tv:flags=neighbor,format=rgba';

/**
 * Run FFmpeg.
 * @param args - Its arguments.
 * @returns What it wrote to stdout.
 */
function ffmpeg(args: readonly string[]): Buffer {
  return execFileSync('ffmpeg', ['-v', 'error', '-y', ...args], { stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 1 << 26 });
}

/**
 * The visible pixels of a picture that are not the cut-out's colour.
 * @param rgba - The picture.
 * @returns Each one's red, green, blue and alpha.
 */
function offColour(rgba: Buffer): number[][] {
  const pixels = Array.from({ length: rgba.length / 4 }, (_unused, at) => [...rgba.subarray(at * 4, at * 4 + 4)]);
  expect(pixels.filter((pixel) => pixel[3] === 255).length).toBeGreaterThan(10_000);
  return pixels.filter((pixel) => pixel[3]! > 64 && RED.some((value, channel) => Math.abs(value - pixel[channel]!) > 16));
}

/**
 * One frame of the cut-out through a filter graph.
 * @param graph - The graph.
 * @returns The RGBA picture.
 */
function drawn(graph: string): Buffer {
  return ffmpeg(['-i', SOURCE, '-filter_complex', graph, '-frames:v', '1', '-f', 'rawvideo', '-']);
}

beforeAll(() => {
  const disc = (level: number): string => `'if(lt(hypot(X-320.5,Y-180.5),120),${level},0)'`;
  ffmpeg(['-f', 'lavfi', '-i', `color=c=black:s=640x360:r=10:d=0.2,format=argb,geq=r=${disc(RED[0]!)}:g=${disc(RED[1]!)}:b=${disc(RED[2]!)}:a=${disc(255)}`, '-c:v', 'qtrle', SOURCE]);
  ffmpeg(['-i', SOURCE, '-vf', editPicture(COLOR, 'none', 'edit_prores', false), '-c:v', 'prores_ks', '-profile:v', '4444', '-pix_fmt', 'yuva444p10le', EDIT]);
});
afterAll(() => { rmSync(dir, { recursive: true, force: true }); });

describe('a cut-out in the pictures the container builds', () => {
  const target = { colorMatrix: 'bt709', toneMap: 'none', alpha: 'straight', crf: 4, preset: 'medium', format: 'webm-vp9' } as const;

  it('starts with a clean edge', () => {
    expect(offColour(drawn(RGBA))).toEqual([]);
  });

  it.each([['its own size', 640, 360], ['a smaller size', 428, 240]])('keeps its edge in a WebM at %s, from the original and from its edit file', (_name, width, height) => {
    const graph = `${picture({ ...target, width, height, displayRect: null }, 'tv', 'p')},${RGBA}`;
    expect(offColour(drawn(graph))).toEqual([]);
    expect(offColour(ffmpeg(['-i', EDIT, '-filter_complex', graph, '-frames:v', '1', '-f', 'rawvideo', '-']))).toEqual([]);
  });

  it('keeps the brightness of its edge in a smaller packed playback picture', () => {
    // The colour plane is premultiplied, so it is divided by its alpha here; its halved chroma belongs to the carrier.
    const [width, height, carrier] = [428, 240, packedCarrierWidth(428)];
    const packed = `${picture({ ...target, format: undefined, alpha: 'packed', width: carrier, height, displayRect: null }, 'tv', 'p')},extractplanes=y`;
    const luma = RED[0]! * 0.2126 + RED[1]! * 0.7152 + RED[2]! * 0.0722;
    for (const source of [SOURCE, EDIT]) {
      const frame = ffmpeg(['-i', source, '-filter_complex', packed, '-frames:v', '1', '-f', 'rawvideo', '-']);
      const off: string[] = [];
      for (let y = 0; y < height; y += 1) for (let x = 0; x < width; x += 1) {
        const [colour, alpha] = [frame[y * carrier + x]!, frame[y * carrier + carrier - width + x]!].map((code) => Math.round(((code - 16) * 255) / 219)) as [number, number];
        if (alpha > 64 && Math.abs((colour * 255) / alpha - luma) > 10) off.push(`${colour}/${alpha}`);
      }
      expect(off).toEqual([]);
    }
  });

  it('keeps its edge when it is placed on an odd column', () => {
    const graph = `${picture({ ...target, width: 700, height: 360, displayRect: { x: 31, y: 0, width: 640, height: 360 } }, 'tv', 'p')},${RGBA}`;
    expect(offColour(drawn(graph))).toEqual([]);
  });

  it.each([[640, 360], [428, 240]])('keeps its edge in a PNG of %d x %d', (width, height) => {
    expect(offColour(drawn(decodedPicture('bt709', 'tv', width, height, { format: 'rgba' })))).toEqual([]);
  });

  it('keeps the last column and row of an odd-sized picture', () => {
    const graph = `${picture({ ...target, width: 427, height: 239, displayRect: null }, 'tv', 'p')},${RGBA}`;
    expect(offColour(ffmpeg(['-f', 'lavfi', '-i', 'color=c=0xD71A1A:s=427x239:r=1:d=1,format=rgba', '-filter_complex', graph, '-frames:v', '1', '-f', 'rawvideo', '-']))).toEqual([]);
  });

  it('keeps its edge in a picture, a WebM, the edit file and an adjust made of a WebM, whose chroma is halved', async () => {
    const [webm, edit] = [join(dir, 'made.webm'), join(dir, 'made-edit.mov')];
    ffmpeg(['-i', SOURCE, '-vf', picture({ ...target, width: 640, height: 360, displayRect: null }, 'tv', 'p'), '-c:v', 'libvpx-vp9', '-lossless', '1', '-auto-alt-ref', '0', webm]);
    for (const graph of [decodedPicture('bt709', 'tv', 640, 360, { format: 'rgba' }), `${picture({ ...target, width: 640, height: 360, displayRect: null }, 'tv', 'p')},${RGBA}`]) {
      expect(offColour(ffmpeg([...DECODER, '-i', webm, '-filter_complex', graph, '-frames:v', '1', '-f', 'rawvideo', '-']))).toEqual([]);
    }
    ffmpeg([...DECODER, '-i', webm, '-vf', editPicture(COLOR, 'none', 'edit_prores', false), '-c:v', 'prores_ks', '-profile:v', '4444', '-pix_fmt', 'yuva444p10le', edit]);
    expect(offColour(ffmpeg(['-i', edit, '-vf', RGBA, '-frames:v', '1', '-f', 'rawvideo', '-']))).toEqual([]);
    const probe = { ...readProbeOutput(execFileSync('ffprobe', probeArgs(webm, 'own-file')).toString('utf8')), durationSeconds: 0.2 };
    for (const value of [{}, { temperature: 1 }]) {
      const adjusted = join(dir, 'made-adjusted.webm');
      await runSteps(opSteps('adjust', { value, output_format: 'webm', output_crf: 0 }, webm, adjusted, dir, probe));
      expect(offColour(ffmpeg([...DECODER, '-i', adjusted, '-vf', RGBA, '-frames:v', '1', '-f', 'rawvideo', '-'])), JSON.stringify(value)).toEqual([]);
    }
  });

  it('keeps its edge in the edit file', () => {
    expect(offColour(ffmpeg(['-i', EDIT, '-vf', RGBA, '-frames:v', '1', '-f', 'rawvideo', '-']))).toEqual([]);
  });

  it('keeps its middle opaque and its tags', () => {
    const out = join(dir, 'tags.webm');
    ffmpeg(['-i', EDIT, '-vf', picture({ ...target, width: 640, height: 360, displayRect: null }, 'tv', 'p'), '-c:v', 'libvpx-vp9', '-lossless', '1', '-auto-alt-ref', '0', out]);
    const alpha = ffmpeg([...DECODER, '-i', out, '-frames:v', '1', '-vf', 'alphaextract,crop=100:100:270:130', '-f', 'rawvideo', '-pix_fmt', 'gray', '-']);
    expect(Math.min(...alpha)).toBe(255);
    expect(execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=color_range,color_space,color_transfer,color_primaries,sample_aspect_ratio', '-of', 'csv=p=0', out]).toString().trim())
      .toBe('1:1,tv,bt709,bt709,bt709');
  });
});
