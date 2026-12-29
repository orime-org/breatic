// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { describe, it, expect } from 'vitest';
import { type ModelEntry, type ParamDescriptor } from '@breatic/shared';
import { miniToolById, type MiniToolSpec } from '@breatic/shared/mini-tools';
import { blockedValuesOf, miniToolRefusal, resolvedParams } from '@web/spaces/canvas/mini-tool/mini-tool-view';

/**
 * A catalog entry declaring the given params.
 * @param params - Its params.
 * @param takesPrompt - Whether the model reads a prompt.
 * @returns The entry.
 */
function entry(params: Record<string, ParamDescriptor>, takesPrompt = false): ModelEntry {
  return {
    name: 'm',
    display_name: 'M',
    modality: 'image',
    mode: ['upscale'],
    description: '',
    guide: '',
    tier: 'optional',
    generation_time: 10,
    takes_prompt: takesPrompt,
    params,
    availability: { upstreams: [{ upstream: 'wavespeed', weight: 1, configured: false, envVar: 'WAVESPEED_API_KEY' }] },
    pricing_rules: undefined,
  } as ModelEntry;
}

/**
 * The tool with this id.
 * @param id - The tool id.
 * @returns The tool.
 * @throws {Error} When no tool has the id.
 */
function tool(id: string): MiniToolSpec {
  const spec = miniToolById(id);
  if (!spec) throw new Error(id);
  return spec;
}

// inner#2441 design §5.2: the lossless way doubles or quadruples the picture, never past 8192 by 8192.
const LOSSLESS = entry({
  image: { description: '', default: null, fill: 'tool' },
  desired_increase: { description: '', values: [2, 4], default: 2, fill: 'tool', max_result_pixels: 67_108_864 },
  preserve_alpha: { description: '', values: [true, false], default: true, fill: 'tool' },
});

// The creative way takes MP4 only, up to 60 seconds and 50 MB; it enlarges five times, three when faithful (inner#2496).
const CREATIVE = entry(
  {
    video: { description: '', default: null, fill: 'tool', max_total_duration: 60, max_bytes: 52_428_800, containers: ['mp4'], max_frame: [2560, 1440] },
    upscale_factor: { description: '', default: 2, min: 1.5, max: 5, step: 0.1, fill: 'tool', bounds: [{ when: { equals: { creativity: 0 } }, max: 3 }], max_result_pixels: 13_750_000 },
    creativity: { description: '', values: [0, 1], default: 1, fill: 'tool' },
  },
  true,
);

const base = { prompt: '', slots: {}, sourceShown: true, exporting: false };

describe('upscale ways in the panel', () => {
  it('sends only the chosen way settings, keeping what another way was given in the draft unsent', () => {
    const sent = resolvedParams(tool('image.upscale'), LOSSLESS, { method: 'lossless', target_megapixels: '8K', creativity: 3 }, { width: 1600, height: 900 });
    expect(sent).toEqual({ method: 'lossless', desired_increase: 2, preserve_alpha: true });
  });

  it('lets a small picture run losslessly, measuring no size tier for that way', () => {
    const spec = tool('image.upscale');
    const params = { method: 'lossless' };
    expect(miniToolRefusal({ ...base, spec, entry: LOSSLESS, params, source: { width: 1600, height: 900 } })).toBeNull();
  });

  it('greys out a factor whose result passes 8192 by 8192', () => {
    const spec = tool('image.upscale');
    expect(blockedValuesOf(spec, LOSSLESS, { method: 'lossless' }, { width: 3000, height: 2400 })).toEqual({ desired_increase: [4] });
    expect(blockedValuesOf(spec, LOSSLESS, { method: 'lossless' }, { width: 1600, height: 900 })).toEqual({});
  });

  it('refuses a lossless run when every factor passes the cap, and runs when the picked one fits', () => {
    const spec = tool('image.upscale');
    const huge = { width: 6000, height: 4000 };
    expect(miniToolRefusal({ ...base, spec, entry: LOSSLESS, params: { method: 'lossless' }, source: huge })).toBe('noUsableFactor');
    const mid = { width: 3000, height: 2400 };
    expect(miniToolRefusal({ ...base, spec, entry: LOSSLESS, params: { method: 'lossless', desired_increase: 2 }, source: mid })).toBeNull();
  });

  // As an output size does: a picked factor the source has since outgrown gives way to the largest that fits.
  it('sends the largest factor that fits when the picked one passes the cap', () => {
    const spec = tool('image.upscale');
    const mid = { width: 3000, height: 2400 };
    const draft = { method: 'lossless', desired_increase: 4 };
    expect(resolvedParams(spec, LOSSLESS, draft, mid)).toMatchObject({ desired_increase: 2 });
    expect(miniToolRefusal({ ...base, spec, entry: LOSSLESS, params: draft, source: mid })).toBeNull();
  });

  it('says the creative way takes MP4 only, and holds it to 60 seconds', () => {
    const spec = tool('video.upscale');
    const params = { method: 'creative' };
    expect(miniToolRefusal({ ...base, spec, entry: CREATIVE, params, source: { duration: 12, mimeType: 'video/quicktime' } })).toBe('sourceFormat');
    expect(miniToolRefusal({ ...base, spec, entry: CREATIVE, params, source: { duration: 61, mimeType: 'video/mp4' } })).toBe('sourceTooLong');
    expect(miniToolRefusal({ ...base, spec, entry: CREATIVE, params, source: { duration: 12, mimeType: 'video/mp4' } })).toBeNull();
  });

  it('enlarges up to five times while adding detail, and up to three while faithful, whatever was picked before', () => {
    const spec = tool('video.upscale');
    const sent = (creativity: number, upscale_factor: number): unknown => resolvedParams(spec, CREATIVE, { method: 'creative', creativity, upscale_factor }).upscale_factor;
    expect([sent(1, 5), sent(0, 5), sent(0, 2.5)]).toEqual([5, 3, 2.5]);
  });

  it('enlarges no further than the largest frame the model makes, so the number picked is the size that comes back', () => {
    const spec = tool('video.upscale');
    const sent = (width: number, height: number, creativity: number): unknown =>
      resolvedParams(spec, CREATIVE, { method: 'creative', creativity, upscale_factor: 5 }, { width, height }).upscale_factor;
    expect([sent(640, 360, 1), sent(1280, 720, 1), sent(1920, 1080, 1), sent(1080, 1920, 0), sent(2560, 1440, 1), sent(3840, 2160, 1)]).toEqual([5, 3.8, 2.5, 2.5, 1.9, 1.5]);
  });

  it('refuses a clip whose frame is past the largest the model takes', () => {
    const spec = tool('video.upscale');
    const refusal = (width: number, height: number): unknown =>
      miniToolRefusal({ ...base, spec, entry: CREATIVE, params: { method: 'creative' }, source: { duration: 12, mimeType: 'video/mp4', width, height } });
    expect([refusal(2560, 1440), refusal(3024, 1964), refusal(3840, 2160)]).toEqual([null, 'sourceFrameTooLarge', 'sourceFrameTooLarge']);
  });
});

// inner#2467 design §3: the source, the references and the pictures asked for add up to fifteen at most.
describe('the group edit count against its references', () => {
  const SERIES = entry(
    {
      images: { description: '', default: null, fill: 'tool', type: 'list', accepts: 'image', max_items: 1 },
      reference_images: { description: '', default: null, fill: 'canvas', type: 'list', accepts: 'image', max_items: 9, optional: true },
      max_images: { description: '', default: 4, min: 1, max: 14, step: 1, fill: 'tool' },
      aspect_ratio: { description: '', values: ['auto', '1:1'], default: 'auto', fill: 'tool' },
      resolution: { description: '', values: ['2k', '3k', '4k'], default: '2k', fill: 'tool' },
    },
    true,
  );
  const picks = (count: number): Record<string, { url: string }[]> => ({ references: Array.from({ length: count }, (_, n) => ({ url: `https://cdn/${String(n)}.png` })) });
  const sent = (max: number, references: number): unknown =>
    resolvedParams(tool('image.series'), SERIES, { max_images: max }, undefined, undefined, picks(references))['max_images'];

  it.each([[14, 0, 14], [14, 1, 13], [14, 9, 5], [4, 9, 4], [1, 9, 1]])('asked for %i with %i references, sends %i', (asked, references, result) => {
    expect(sent(asked, references)).toBe(result);
  });

  it('falls back to the default when the user set nothing', () => {
    expect(resolvedParams(tool('image.series'), SERIES, {}, undefined, undefined, picks(0))).toMatchObject({ max_images: 4, aspect_ratio: 'auto', resolution: '2k' });
  });

  it('cannot run without a prompt, and runs without a reference', () => {
    const spec = tool('image.series');
    const run = { ...base, spec, entry: SERIES, params: {}, source: { width: 800, height: 600 } };
    expect(miniToolRefusal(run)).toBe('promptMissing');
    expect(miniToolRefusal({ ...run, prompt: 'four seasons' })).toBeNull();
  });
});
