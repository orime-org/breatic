// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * A transparent HDR original's edit file keeps its alpha through the tone map (inner#2261): the tone map works in floating
 * point RGB, and a format with no alpha there would leave every pixel opaque, showing what the transparent area hides.
 */

import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, describe, expect, it } from 'vitest';

import { editPicture } from '../edit-command.js';

const dir = mkdtempSync(join(tmpdir(), 'edit-tonemap-alpha-'));

afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

/**
 * Run FFmpeg.
 * @param args - Its arguments.
 * @returns What it wrote to stdout.
 */
function ffmpeg(args: readonly string[]): Buffer {
  return execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...args], { maxBuffer: 64 * 1024 * 1024 });
}

describe('the edit file of a transparent HDR original', () => {
  it('keeps the alpha through the tone map', () => {
    // A PQ ProRes 4444 with alpha: the left half transparent over a red picture, the right half opaque.
    const source = join(dir, 'hdr.mov');
    ffmpeg(['-f', 'lavfi', '-i', "color=red:s=320x240:r=25:d=1,format=yuva444p,geq=lum='lum(X,Y)':cb='cb(X,Y)':cr='cr(X,Y)':a='if(lt(X,160),0,255)'",
      '-vf', 'zscale=tin=bt709:pin=bt709:min=bt709:t=linear:npl=203:p=bt709,format=gbrapf32le,zscale=p=bt2020:t=smpte2084:m=bt2020nc:r=tv:npl=203,format=yuva444p10le',
      '-c:v', 'prores_ks', '-profile:v', '4444', '-color_primaries', 'bt2020', '-color_trc', 'smpte2084', '-colorspace', 'bt2020nc', source]);
    const edit = join(dir, 'edit.mov');
    const picture = editPicture({ matrix: 'bt2020nc', transfer: 'smpte2084', primaries: 'bt2020', range: 'tv', chromaLocation: 'left' }, 'sdr-bt709', 'edit_prores', false);
    ffmpeg(['-i', source, '-vf', picture, '-c:v', 'prores_ks', '-profile:v', '4444', edit]);
    const rgba = ffmpeg(['-i', edit, '-frames:v', '1', '-pix_fmt', 'rgba', '-f', 'rawvideo', '-']);
    const alpha = (x: number): number => rgba[(10 * 320 + x) * 4 + 3]!;
    expect(alpha(10)).toBeLessThan(16);
    expect(alpha(300)).toBeGreaterThan(239);
  });

  it.each(['pc', 'tv'] as const)('has the colours of the same picture stored as YUV when it is stored as RGB, said to be in %s range', (range) => {
    // One PQ BT.2020 picture of six colours, black and white among them, as 16-bit RGB and as limited-range YUV.
    const colours = ['000000', 'FFFFFF', '503030', '305080', '80A020', '909090'];
    const rgb = join(dir, 'rgb.mov');
    const yuv = join(dir, 'yuv.mov');
    ffmpeg([...colours.flatMap((colour) => ['-f', 'lavfi', '-i', `color=0x${colour}:s=40x40:r=10:d=0.1,format=rgba64be`]),
      '-filter_complex', `${colours.map((_unused, at) => `[${at}:v]`).join('')}hstack=inputs=6,setparams=color_primaries=bt2020:color_trc=smpte2084`, '-c:v', 'png', rgb]);
    ffmpeg(['-i', rgb, '-vf', 'scale=out_color_matrix=bt2020:out_range=tv:sws_dither=none,format=yuva444p16le', '-c:v', 'ffv1', yuv]);
    const [ofRgb, ofYuv] = ([[rgb, range], [yuv, 'tv']] as const).map(([source, said]) => ffmpeg(['-i', source, '-vf',
      `${editPicture({ matrix: 'bt2020nc', transfer: 'smpte2084', primaries: 'bt2020', range: said, chromaLocation: 'left' }, 'sdr-bt709', 'edit_prores', false)},scale=in_color_matrix=bt709:in_range=tv,format=rgba64le`,
      '-frames:v', '1', '-f', 'rawvideo', '-'])) as [Buffer, Buffer];
    const at = (picture: Buffer, colour: number): number[] => [0, 1, 2].map((channel) => picture[(20 * 240 + colour * 40 + 20) * 8 + channel * 2 + 1]!);
    colours.forEach((colour, index) => {
      const [seen, want] = [at(ofRgb, index), at(ofYuv, index)];
      expect(Math.max(...seen.map((value, channel) => Math.abs(value - want[channel]!))), `${colour}: ${seen.join(',')} for ${want.join(',')}`).toBeLessThanOrEqual(2);
    });
    expect(at(ofRgb, 0)).toEqual([0, 0, 0]);
  });
});
