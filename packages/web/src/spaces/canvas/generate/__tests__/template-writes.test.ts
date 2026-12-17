// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * What picking a template in a generate panel writes to each of its generate
 * nodes (inner#977, inner#1345 6.4): the anchor and every reused upstream
 * generation. The prompts come from `expandTemplate`, not from here.
 */

import { describe, expect, it } from 'vitest';

import { GENERATION_TEMPLATES, templateAnchor, templateNodeParams, type GenerationTemplate, type ModelEntry, type TemplateGenerateNode } from '@breatic/shared';

import { STAND_IN_ON, wireParams } from '@web/spaces/canvas/generate/stand-in';
import { templateParams } from '@web/spaces/canvas/generate/template-writes';

/** The storyboard's anchor node, as the migrated template declares it. */
/** A template with no words of its own for its nodes' params. */
const PLAIN = { id: 'plain' } as GenerationTemplate;

const grid: TemplateGenerateNode = {
  key: 'grid',
  role: 'generate',
  type: 'image',
  mode: 'i2i',
  model: 'nano-banana-pro-edit-ultra',
  params: { aspect_ratio: '1:1', resolution: '4k' },
};

/** An upstream generation of a multi-node template, on another model. */
const upstream: TemplateGenerateNode = {
  key: 'sheet',
  role: 'generate',
  type: 'image',
  mode: 't2i',
  model: 'sheet-model',
  params: { aspect_ratio: '16:9' },
};

/** The upstream node's model. */
const SHEET: ModelEntry = {
  name: 'sheet-model',
  display_name: 'Sheet',
  modality: 'image',
  mode: 't2i',
  description: '',
  guide: '',
  tier: 'recommended',
  generation_time: 10,
  takes_prompt: true,
  availability: { upstreams: [{ upstream: 'wavespeed', weight: 1, configured: false, envVar: 'WAVESPEED_API_KEY' }] },
  pricing_rules: undefined,
  params: { aspect_ratio: { description: '', values: ['1:1', '16:9'], default: '1:1' } },
};

/** The template's model, declaring one param the template leaves alone. */
const ULTRA: ModelEntry = {
  name: 'nano-banana-pro-edit-ultra',
  display_name: 'Nano Banana Pro Ultra',
  modality: 'image',
  mode: 'i2i',
  description: '',
  guide: '',
  tier: 'recommended',
  generation_time: 10,
  takes_prompt: true,
  availability: { upstreams: [{ upstream: 'wavespeed', weight: 1, configured: false, envVar: 'WAVESPEED_API_KEY' }] },
  pricing_rules: undefined,
  params: {
    aspect_ratio: { description: '', values: ['1:1', '16:9', '9:16'], default: '16:9' },
    resolution: { description: '', values: ['1k', '4k'], default: '1k' },
    output_format: { description: '', values: ['png', 'jpeg'], default: 'png' },
  },
};

describe('templateParams', () => {
  it('gives a non-anchor generation its own model’s params, keeping its other records', () => {
    const out = templateParams(PLAIN, upstream, { paramsByModel: { 'nano-banana': { aspect_ratio: '4:3' } } }, SHEET);
    expect(out).toEqual({
      'nano-banana': { aspect_ratio: '4:3' },
      'sheet-model': { aspect_ratio: '16:9' },
    });
  });

  it('keeps what the node remembers for other models', () => {
    const out = templateParams(PLAIN, grid, { paramsByModel: { 'gpt-image-2.6-sunburst-edit': { quality: 'high' } } }, ULTRA);
    expect(out['gpt-image-2.6-sunburst-edit']).toEqual({ quality: 'high' });
  });

  it('lays the template params over the template model’s record, resolved the way a model switch resolves it', () => {
    const out = templateParams(
      PLAIN,
      grid,
      { paramsByModel: { 'nano-banana-pro-edit-ultra': { aspect_ratio: '9:16', output_format: 'jpeg', retired: 1 } } },
      ULTRA,
    );
    // Its own pick stays, the template's two win, an undeclared key goes.
    expect(out['nano-banana-pro-edit-ultra']).toEqual({
      aspect_ratio: '1:1',
      resolution: '4k',
      output_format: 'jpeg',
    });
  });

  it('fills the declared defaults on a model the node has never used', () => {
    const out = templateParams(PLAIN, grid, undefined, ULTRA);
    expect(out['nano-banana-pro-edit-ultra']).toEqual({
      aspect_ratio: '1:1',
      resolution: '4k',
      output_format: 'png',
    });
  });
});

/** Gemini's speech model: one voice, or a dialogue whose speakers replace it. */
const GEMINI_TTS = {
  name: 'gemini-3.8-flash-text-to-speech',
  params: {
    speakers: {
      fill: 'panel',
      type: 'items',
      default: null,
      min_items: 2,
      max_items: 2,
      replaces: 'voice_id',
      fields: { speaker: { type: 'text' }, voice: { values: ['Kore', 'Puck'] } },
    },
    voice_id: { fill: 'remote', remote_source: 'voices', default: 'Kore' },
  },
} as unknown as ModelEntry;

describe('templateParams on a dialogue template', () => {
  it('puts the node on the dialogue side, so the speakers are what gets sent', () => {
    const dialogue = GENERATION_TEMPLATES.find((template) => template.id === 'two-voice-dialogue');
    if (!dialogue) throw new Error('two-voice-dialogue is not in the registry');
    const node = templateAnchor(dialogue);

    const record = templateParams(dialogue, node, undefined, GEMINI_TTS)[GEMINI_TTS.name]!;

    expect(record[STAND_IN_ON]).toBe(true);
    const sent = wireParams(GEMINI_TTS, record);
    // The speakers are named in the interface language (inner#2384).
    expect(sent).toHaveProperty('speakers', templateNodeParams(dialogue, node)['speakers']);
    expect(sent).not.toHaveProperty('voice_id');
  });
});
