// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Background removal, erase, expand and tracking configuration (inner#1306 execution design §10.6, §11.5, §12; restored
 * by inner#2048): `config/mini-tools.yaml` carries the remover's model and its standard-4 preparation, the tracking
 * profile with its default prompt and standard-4 preparation, the erase block with Bria's grid ceiling, asynchronous
 * rejection field and the composite matte, the expand block with VACE's windows and the source limits, and the reverse
 * buffer tracking clips are reversed in. The per-call seconds of every model are provider rejects, never written here.
 */

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parse } from 'yaml';
import { describe, expect, it } from 'vitest';
import { MONOREPO_ROOT } from '../env.js';
import { getMiniToolsConfig, miniToolsConfigSchema } from '../mini-tools.js';

type Raw = Record<string, unknown> & {
  executions: Record<string, Record<string, unknown>>;
  analyses: Record<string, Record<string, unknown>>;
  encoding: Record<string, unknown>;
};

const raw = (): Raw => parse(readFileSync(resolve(MONOREPO_ROOT, 'config/mini-tools.yaml'), 'utf8')) as Raw;
const parsed = (): Raw => miniToolsConfigSchema.parse(raw());

describe('remove-bg, erase, expand and tracking configuration (execution design §10.6)', () => {
  it('EX01 the tracking profile is SAM3 with its default prompt, raw masks and a standard-4 preparation', () => {
    expect(parsed().analyses.tracked_mask).toEqual({
      container_class: 'MiniToolContainerStd1',
      precheck_seconds: 300,
      profile: { id: 'sam3-video-rle', version: 'wavespeed-ai/sam3-video-rle', weightsHash: null, params: { apply_mask: false, default_prompt: 'object' } },
      preparation: { container_class: 'MiniToolContainerStd4', precheck_seconds: 300 },
    });
  });

  // Its 1–5 s are the vendor's, written once as provider rejects (execution design §11.5).
  it('EX02 the erase block names Bria with its grid, its rejection code and the matte, and no seconds of its own', () => {
    expect(parsed().executions['video.erase']).toEqual({
      container_class: 'MiniToolContainerStd4', precheck_seconds: 300, max_outputs: 1, max_outputs_per_job: 8,
      model: { name: 'bria-video-eraser-mask', max_grid_fps: 30, async_rejection: { path: 'code', equals: 1401 } },
      matte: { dilate: 4, feather: 4 },
    });
  });

  it('EX03 the expand block names VACE with its windows and the source limits', () => {
    expect(parsed().executions['video.expand']).toEqual({
      container_class: 'MiniToolContainerStd4', precheck_seconds: 300, max_outputs: 1, max_outputs_per_job: 8,
      model: { name: 'wan-2.1-14b-vace', max_window_seconds: 10, overlap_seconds: 0.625, model_fps: 16 },
      max_duration_seconds: 180, max_target_side: 4096,
    });
  });

  // inner#2262: its 4–30 s are the model's own catalog `duration`, read there by domain `retakeLimits`.
  it('EX08 the segment retake block names Seedance and the shape of still it takes', () => {
    expect(parsed().executions['video.retake']).toEqual({
      container_class: 'MiniToolContainerStd4', precheck_seconds: 300, max_outputs: 1, max_outputs_per_job: 8,
      model: { name: 'seedance-2.5-image-to-video', min_aspect: 0.4, max_aspect: 2.5 },
    });
  });

  it('EX06 the remover names its model and prepares its input on standard-4', () => {
    expect(parsed().executions['video.remove-bg']).toEqual({
      model: 'bria-fibo-video-background-remover', preparation: { container_class: 'MiniToolContainerStd4', precheck_seconds: 300 },
    });
    expect((getMiniToolsConfig() as unknown as Raw).executions['video.remove-bg']).toEqual(parsed().executions['video.remove-bg']);
  });

  it('EX07 tracking clips are reversed within a 2 GiB buffer', () => {
    expect(raw().encoding.reverse_buffer_bytes).toBe(2_147_483_648);
    expect((getMiniToolsConfig() as unknown as Raw).encoding.reverse_buffer_bytes).toBe(2_147_483_648);
    const bare = raw();
    delete bare.encoding.reverse_buffer_bytes;
    expect((miniToolsConfigSchema.parse(bare) as unknown as Raw).encoding.reverse_buffer_bytes).toBe(2_147_483_648);
  });

  it.each([['the erase model', 'video.erase'], ['the expand model', 'video.expand'], ['the retake model', 'video.retake']])('EX05 the schema refuses vendor seconds written into %s', (_, tool) => {
    expect(miniToolsConfigSchema.safeParse(raw()).success).toBe(true);
    const broken = raw();
    (broken.executions[tool]!.model as Record<string, unknown>).max_seconds = 5;
    expect(miniToolsConfigSchema.safeParse(broken).success).toBe(false);
  });

  it.each([
    ['an erase block without its model', ['executions', 'video.erase', 'model'], undefined],
    ['an erase block without its matte', ['executions', 'video.erase', 'matte'], undefined],
    ['a fractional matte dilation', ['executions', 'video.erase', 'matte', 'dilate'], 1.5],
    ['a negative matte feather', ['executions', 'video.erase', 'matte', 'feather'], -1],
    ['a zero grid ceiling', ['executions', 'video.erase', 'model', 'max_grid_fps'], 0],
    ['an erase rejection without its path', ['executions', 'video.erase', 'model', 'async_rejection', 'path'], undefined],
    ['an expand overlap as long as its window', ['executions', 'video.expand', 'model', 'overlap_seconds'], 10],
    ['a fractional model frame rate', ['executions', 'video.expand', 'model', 'model_fps'], 15.5],
    ['a zero expand source limit', ['executions', 'video.expand', 'max_duration_seconds'], 0],
    ['a fractional target side', ['executions', 'video.expand', 'max_target_side'], 4096.5],
    ['a remover without its model', ['executions', 'video.remove-bg', 'model'], undefined],
    ['a remover preparation outside standard-4', ['executions', 'video.remove-bg', 'preparation', 'container_class'], 'MiniToolContainerStd1'],
    ['a zero remover precheck', ['executions', 'video.remove-bg', 'preparation', 'precheck_seconds'], 0],
    ['a tracking preparation outside standard-4', ['analyses', 'tracked_mask', 'preparation', 'container_class'], 'MiniToolContainerStd1'],
    ['a tracking profile without its preparation', ['analyses', 'tracked_mask', 'preparation'], undefined],
    ['a zero reverse buffer', ['encoding', 'reverse_buffer_bytes'], 0],
    ['a fractional reverse buffer', ['encoding', 'reverse_buffer_bytes'], 1.5],
  ] as const)('EX04 the schema refuses %s after accepting the shipped file', (_, path, value) => {
    expect(miniToolsConfigSchema.safeParse(raw()).success).toBe(true);
    const broken = raw() as Record<string, unknown>;
    let parent = broken;
    for (const key of path.slice(0, -1)) parent = parent[key] as Record<string, unknown>;
    if (value === undefined) delete parent[path.at(-1)!];
    else parent[path.at(-1)!] = value;
    expect(miniToolsConfigSchema.safeParse(broken).success).toBe(false);
  });
});
