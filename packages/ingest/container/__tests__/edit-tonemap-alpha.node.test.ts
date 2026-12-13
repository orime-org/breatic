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
});
