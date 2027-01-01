// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * What a node's panel would run right now: the mode, model and params in
 * effect. The attach snapshot reports this beside
 * the node's stored data, resolved by the rules the panels resolve by.
 */

import { describe, it, expect } from 'vitest';
import { RELAXED_MODERATION, type ModelCatalog, type ModelEntry, type ParamDescriptor } from '@breatic/shared';

import type { KeyPlan } from '@web/data/api/byok';
import { currentGeneration } from '@web/spaces/canvas/generate/current-generation';

/**
 * A video model serving the given modes.
 * @param name - Its id.
 * @param mode - The modes it serves.
 * @param params - Its params.
 * @returns The entry.
 */
function video(name: string, mode: string[], params: Record<string, ParamDescriptor> = {}): ModelEntry {
  return {
    name,
    display_name: name,
    modality: 'video',
    mode,
    description: '',
    guide: '',
    tier: 'optional',
    generation_time: 10,
    takes_prompt: true,
    params: { duration: { description: '', default: 5, values: [3, 5], fill: 'panel' }, ...params },
    availability: { upstreams: [{ upstream: 'wavespeed', weight: 1, configured: false, envVar: 'WAVESPEED_API_KEY' }] },
    pricing_rules: undefined,
  };
}

const kling = video('kling', ['t2v', 'i2v'], {
  shots: { description: '', default: null, type: 'items', modes: ['t2v'], into_prompt: 'Shot {n}: {prompt}', fill: 'storyboard', fields: { prompt: { type: 'text' }, duration: { values: [1, 2] } } },
  camera_fixed: { description: '', label: 'Fixed camera', default: false, values: [true, false], modes: ['t2v'], fill: 'panel' },
});
const minimax = video('minimax', ['t2v']);
const STYLE: ParamDescriptor = {
  description: '',
  default: null,
  type: 'list',
  max_items: 3,
  fill: 'canvas',
  accepts: 'image',
  optional: true,
};
const seedance = video('seedance', ['t2v'], { style_images: STYLE });
const krea: ModelEntry = { ...video('krea', ['t2i'], { style_images: STYLE }), modality: 'image' };
const speech: ModelEntry = {
  ...video('speech', ['tts']),
  modality: 'audio',
  params: { voice_id: { description: '', default: null, remote_source: 'voices' } },
};
const dialogue: ModelEntry = {
  ...video('dialogue', ['tts']),
  modality: 'audio',
  params: {
    speakers: {
      description: '',
      default: null,
      type: 'items',
      min_items: 2,
      max_items: 2,
      replaces: 'voice_id',
      fields: { speaker: { type: 'text' }, voice: { values: ['Kore', 'Puck'] } },
      fill: 'panel',
    },
    voice_id: { description: '', default: 'Kore', remote_source: 'voices', fill: 'remote' },
  },
};
const catalog = { image: [krea], video: [kling, minimax, seedance], audio: [speech, dialogue], tts: [], three_d: [], total: 4, credit_multiplier: 1 } as unknown as ModelCatalog;
const TWO = [{ speaker: 'A', voice: 'Kore' }, { speaker: 'B', voice: 'Puck' }];

/**
 * A voice list that has nothing to offer.
 * @returns Nothing.
 */
function noVoice(): undefined {
  return undefined;
}

describe('what a node would run right now', () => {
  it('falls back to the first served mode and model when nothing is stored', () => {
    const now = currentGeneration('video', { handling: false }, catalog, noVoice);
    expect(now).toMatchObject({ mode: 't2v', model: 'kling', params: { duration: 5 } });
  });

  it('leaves out a param declared for another mode, as the run does', () => {
    const content = { handling: false, model: 'kling', paramsByModel: { kling: { duration: 3, camera_fixed: true } } };
    const inT2v = currentGeneration('video', { ...content, mode: 't2v' }, catalog, noVoice);
    expect(inT2v?.params).toMatchObject({ duration: 3, camera_fixed: true });
    const inI2v = currentGeneration('video', { ...content, mode: 'i2v' }, catalog, noVoice);
    expect(inI2v).toMatchObject({ mode: 'i2v', model: 'kling', params: { duration: 3 } });
    expect(inI2v?.params).not.toHaveProperty('camera_fixed');
  });

  it('sends the first listed voice when nobody picked one, as the audio panel does', () => {
    const now = currentGeneration('audio', { handling: false, mode: 'tts' }, catalog, () => ({ id: 'first' }));
    expect(now).toMatchObject({ mode: 'tts', model: 'speech', params: { voice_id: 'first' } });
  });

  it('keeps the voice the user picked', () => {
    const now = currentGeneration(
      'audio',
      { handling: false, mode: 'tts', model: 'speech', paramsByModel: { speech: { voice_id: 'mine' } } },
      catalog,
      () => ({ id: 'first' }),
    );
    expect(now?.params).toMatchObject({ voice_id: 'mine' });
  });

  it('names the speakers and not the single voice while dialogue is on, as the run sends', () => {
    const now = currentGeneration(
      'audio',
      {
        handling: false, mode: 'tts', model: 'dialogue',
        paramsByModel: { dialogue: { voice_id: 'Puck', speakers: TWO, _stand_in_on: true } },
      },
      catalog,
      noVoice,
    );
    expect(now?.params).toMatchObject({ speakers: TWO });
    expect(now?.params).not.toHaveProperty('voice_id');
    expect(now?.params).not.toHaveProperty('_stand_in_on');
  });

  it('names the single voice and not the speakers while dialogue is off', () => {
    const now = currentGeneration(
      'audio',
      {
        handling: false, mode: 'tts', model: 'dialogue',
        paramsByModel: { dialogue: { voice_id: 'Puck', speakers: TWO } },
      },
      catalog,
      noVoice,
    );
    expect(now?.params).toMatchObject({ voice_id: 'Puck' });
    expect(now?.params).not.toHaveProperty('speakers');
  });

  it('sends the style images a video model takes, up to its cap (inner#828)', () => {
    const now = currentGeneration(
      'video',
      { handling: false, mode: 't2v', model: 'seedance', styleImageUrls: ['s1', 's2', 's3', 's4'] },
      catalog,
      noVoice,
    );
    expect(now?.params.style_images).toEqual(['s1', 's2', 's3']);
  });

  it('sends the style images an image model takes (inner#826)', () => {
    const now = currentGeneration(
      'image',
      { handling: false, mode: 't2i', model: 'krea', styleImageUrls: ['s1'] },
      catalog,
      noVoice,
    );
    expect(now?.params.style_images).toEqual(['s1']);
  });

  it('sends no style images on a model without the slot, though the node keeps them', () => {
    const now = currentGeneration(
      'video',
      { handling: false, mode: 't2v', model: 'minimax', styleImageUrls: ['s1'] },
      catalog,
      noVoice,
    );
    expect(now?.params.style_images).toBeUndefined();
  });

  it('is null without a catalog', () => {
    expect(currentGeneration('video', { handling: false }, undefined, noVoice)).toBeNull();
  });

  it('leaves relaxed moderation out, as the Agent is never offered it, though the node keeps it', () => {
    const switched = video('switched', ['t2v'], { [RELAXED_MODERATION]: { description: '', default: false, values: [true, false], fill: 'panel' } });
    const now = currentGeneration(
      'video',
      { handling: false, mode: 't2v', model: 'switched', paramsByModel: { switched: { [RELAXED_MODERATION]: true } } },
      { ...catalog, video: [switched] },
      noVoice,
    );
    expect(now?.params.duration).toBe(5);
    expect(Object.hasOwn(now?.params ?? {}, RELAXED_MODERATION)).toBe(false);
  });

  it('says a run goes out with relaxed moderation only where its payer and its model may have it (inner#2512)', () => {
    const params = { [RELAXED_MODERATION]: { description: '', default: false, values: [true, false], fill: 'panel' as const } };
    const now = (held: boolean, over: Partial<KeyPlan> = {}, exclusive: string | undefined = 'orime'): ReturnType<typeof currentGeneration> => currentGeneration(
      'video',
      { handling: false, mode: 't2v', model: 'switched', paramsByModel: { switched: { [RELAXED_MODERATION]: held } } },
      { ...catalog, video: [{ ...video('switched', ['t2v'], params), availability: { upstreams: [], ...(exclusive && { exclusive }) } }] },
      noVoice,
      { payer: 'self', payerUserId: null, llm: { usesAccountKey: false }, relaxedModeration: true, inMainlandChina: false, models: {}, upstreamNames: {}, ...over } as unknown as KeyPlan,
    );
    expect(now(true)).toMatchObject({ relaxed: true });
    expect(now(true)).not.toHaveProperty('forced');
    expect(now(false)).not.toHaveProperty('relaxed');
    expect(now(true, { relaxedModeration: false })).not.toHaveProperty('relaxed');
    expect(now(true, { models: { switched: { upstream: 'wavespeed' } } } as unknown as Partial<KeyPlan>)).not.toHaveProperty('relaxed');
    expect(now(true, {}, '')).not.toHaveProperty('relaxed');
  });

  it('says beside what the user chose the values the model forces over it, which is what runs (inner#2496)', () => {
    const forcing: ModelEntry = {
      ...video('forcing', ['t2v'], {
        resolution: { description: '', default: '720p', values: ['480p', '720p', '4k'], fill: 'panel' },
        prime: { description: '', default: false, values: [true, false], fill: 'panel' },
        dynamic_range: { description: '', default: 'sdr', values: ['sdr', 'hdr'], fill: 'panel' },
      }),
      forces: [
        { id: 'hdr_4k', when: { equals: { dynamic_range: 'hdr' } }, set: { resolution: '4k' }, lock: true },
        { id: 'prime_4k', when: { equals: { resolution: '4k' } }, set: { prime: true }, lock: true },
      ],
    };
    const now = (chosen: Record<string, unknown>): ReturnType<typeof currentGeneration> => currentGeneration(
      'video',
      { handling: false, mode: 't2v', model: 'forcing', paramsByModel: { forcing: chosen } },
      { ...catalog, video: [forcing] },
      noVoice,
    );
    const hdr = now({ dynamic_range: 'hdr', resolution: '480p' });
    expect(hdr?.params).toMatchObject({ dynamic_range: 'hdr', resolution: '480p', prime: false });
    expect(hdr?.forced).toEqual({ resolution: '4k', prime: true });
    expect(now({ resolution: '4k', prime: true })).not.toHaveProperty('forced');
    expect(now({})).not.toHaveProperty('forced');
  });

  it('says the resolution a mode with a last frame holds, before the frame is picked (inner#2512)', () => {
    const framed: ModelEntry = {
      ...video('framed', ['i2v', 'first_last'], {
        resolution: { description: '', default: '1080p', values: ['540p', '1080p'], fill: 'panel' },
        end_image: { description: '', default: null, accepts: 'image', modes: ['first_last'], fill: 'canvas' },
      }),
      forces: [{ id: 'last_frame_1080p', when: { filled: 'end_image' }, set: { resolution: '1080p' }, lock: true }],
    };
    const now = (mode: string): ReturnType<typeof currentGeneration> => currentGeneration(
      'video',
      { handling: false, mode, model: 'framed', paramsByModel: { framed: { resolution: '540p' } } },
      { ...catalog, video: [framed] },
      noVoice,
    );
    expect(now('first_last')?.forced).toEqual({ resolution: '1080p' });
    expect(now('i2v')).not.toHaveProperty('forced');
  });

  // The panel turns a draft off where the run does not go to our gateway, before it applies the forced values.
  it('says a draft runs as a finished clip where the payer\'s own key runs the model (inner#2496)', () => {
    const drafting: ModelEntry = {
      ...video('drafting', ['t2v'], {
        resolution: { description: '', default: '720p', values: ['480p', '720p', '1080p'], fill: 'panel' },
        draft: { description: '', default: false, values: [true, false], fill: 'panel' },
      }),
      availability: { upstreams: [], exclusive: 'orime' },
      forces: [{ id: 'draft_480p', when: { flag_on: 'draft' }, set: { resolution: '480p' }, lock: true }],
    };
    const plan = (models: Record<string, unknown>): KeyPlan => ({ payer: 'self', payerUserId: null, llm: { usesAccountKey: false }, relaxedModeration: false, inMainlandChina: false, models, upstreamNames: {} }) as unknown as KeyPlan;
    const now = (keyPlan: KeyPlan | undefined): ReturnType<typeof currentGeneration> => currentGeneration(
      'video',
      { handling: false, mode: 't2v', model: 'drafting', paramsByModel: { drafting: { resolution: '1080p', draft: true } } },
      { ...catalog, video: [drafting] },
      noVoice,
      keyPlan,
    );
    expect(now(plan({}))?.forced).toEqual({ resolution: '480p' });
    const own = now(plan({ drafting: { upstream: 'wavespeed' } }));
    expect(own?.forced).toEqual({ draft: false });
    expect(own?.params).toMatchObject({ resolution: '1080p', draft: true });
    // A plan not read yet: as the panel reads it, off until the run is known to go to our gateway.
    expect(now(undefined)?.forced).toEqual({ draft: false });
  });
});
