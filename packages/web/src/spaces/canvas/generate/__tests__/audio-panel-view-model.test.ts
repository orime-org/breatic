// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { describe, it, expect } from 'vitest';
import type { ModelEntry } from '@breatic/shared';

import {
  buildAudioPanelViewModel,
  withListDefaultVoice,
} from '@web/spaces/canvas/generate/audio-panel-view-model';
import { resolveModelSwitch } from '@web/spaces/canvas/generate/model-params';
import { poolParams } from '@web/spaces/canvas/generate/reference-urls';
import type { AudioNodeView, NodeRef } from '@web/data/yjs/node-view';

/**
 * A tts model.
 * @param name - Model id.
 * @param overrides - Fields this case cares about.
 * @returns A model entry.
 */
function ttsModel(name: string, overrides: Partial<ModelEntry> = {}): ModelEntry {
  return {
    name,
    display_name: name,
    modality: 'tts',
    mode: 'tts',
    description: '',
    guide: '',
    tier: 'recommended',
    generation_time: 30,
    takes_prompt: true,
    params: {},
    availability: { upstreams: [{ upstream: 'wavespeed', weight: 1, configured: false, envVar: 'WAVESPEED_API_KEY' }] },
    pricing_rules: undefined,
    ...overrides,
  };
}

const ELEVEN_RULES = { model: 'elevenlabs-v3', upstreams: [] };
const ELEVEN = ttsModel('elevenlabs-v3', {
  pricing_rules: ELEVEN_RULES,
  params: {
    voice_id: { description: '', default: 'Alice', remote_source: 'voices' },
    stability: { description: '', values: [0, 0.5, 1], default: 0.5 },
  },
});
const FISH = ttsModel('fish-s2-pro', {
  params: {
    reference_id: { description: '', default: null, remote_source: 'voices' },
    speed: { description: '', min: 0.5, max: 2, step: 0.05, default: 1 },
  },
});

/**
 * One audio node carrying the given data.
 * @param data - The node's data fields.
 * @returns A one-node list.
 */
function nodes(
  data: Record<string, unknown> = {},
): ReadonlyArray<NodeRef> {
  return [
    {
      id: 'n1',
      type: 'audio',
      // `handling` is what marks a node view as a CONTENT one; a fixture without
      // it reads as a node that carries no model, no params and no voice.
      data: { handling: false, ...data } as AudioNodeView,
    },
  ];
}

const BASE = {
  nodeId: 'n1',
  edges: [],
  models: [ELEVEN, FISH],
  mode: 'tts',
  textById: new Map<string, string>(),
};

describe('buildAudioPanelViewModel — which model the panel is on', () => {
  it('takes the model stored on the node', () => {
    const vm = buildAudioPanelViewModel({
      ...BASE,
      nodes: nodes({ model: 'fish-s2-pro' }),
    });
    expect(vm.model).toBe('fish-s2-pro');
    expect(vm.modelEntry?.name).toBe('fish-s2-pro');
  });

  it('falls back to the first offered model when the node holds none', () => {
    const vm = buildAudioPanelViewModel({ ...BASE, nodes: nodes() });
    expect(vm.model).toBe('elevenlabs-v3');
  });

  it('falls back when the stored model is not one this mode offers', () => {
    // A model dropped from the catalog, or picked under another mode.
    const vm = buildAudioPanelViewModel({
      ...BASE,
      nodes: nodes({ model: 'a-model-that-left' }),
    });
    expect(vm.model).toBe('elevenlabs-v3');
  });

  it('carries the pricing of the model it landed on', () => {
    const vm = buildAudioPanelViewModel({ ...BASE, nodes: nodes() });
    expect(vm.modelEntry?.pricing_rules).toBe(ELEVEN_RULES);
  });

  it('offers nothing from a mode this panel is not on', () => {
    // This panel reads two catalog buckets, and the audio one holds sound
    // effect and music models whose mode is not text to speech. Picking one here
    // would generate something else entirely.
    const SFX = ttsModel('a-sfx-model', { modality: 'audio', mode: 'sfx' });
    const vm = buildAudioPanelViewModel({
      ...BASE,
      models: [SFX, ELEVEN],
      nodes: nodes({ model: 'a-sfx-model' }),
    });
    expect(vm.model).toBe('elevenlabs-v3');
  });

  it('has no model entry when the mode offers none', () => {
    const vm = buildAudioPanelViewModel({ ...BASE, models: [], nodes: nodes() });
    expect(vm.model).toBe('');
    expect(vm.modelEntry).toBeUndefined();
  });
});

describe('buildAudioPanelViewModel — params come from the model\'s own record', () => {
  it('reads the record kept for this model', () => {
    const vm = buildAudioPanelViewModel({
      ...BASE,
      nodes: nodes({
        model: 'elevenlabs-v3',
        paramsByModel: { 'elevenlabs-v3': { stability: 1 } },
      }),
    });
    expect(vm.params.stability).toBe(1);
  });

  it('ignores another model\'s record', () => {
    // Each model reads only its own; there is no path between the two records,
    // so a voice picked for one can never be submitted with the other.
    const vm = buildAudioPanelViewModel({
      ...BASE,
      nodes: nodes({
        model: 'fish-s2-pro',
        paramsByModel: { 'elevenlabs-v3': { stability: 1 } },
      }),
    });
    expect(vm.params.stability).toBeUndefined();
  });
});

describe('buildAudioPanelViewModel — whether a voice has been chosen', () => {
  it('says no voice is chosen when the record holds none', () => {
    // Reading the RECORD, not the resolved value: resolving falls back to the
    // yaml default, and `Alice` is a name this deployment may not accept.
    const vm = buildAudioPanelViewModel({ ...BASE, nodes: nodes() });
    expect(vm.voiceRequired).toBe(true);
    expect(vm.voiceChosen).toBe(false);
  });

  it('still says no voice is chosen after the user merely picked a MODEL', () => {
    // Picking a model runs `resolveModelSwitch`, which writes every declared
    // param's yaml default into the record — including the voice one. Building
    // the record through that path rather than by hand is the whole point: a
    // hand-built record can never carry `Alice`, so a test that writes its own
    // fixture cannot see this.
    const { paramsByModel } = resolveModelSwitch(
      {},
      ELEVEN,
    );
    const vm = buildAudioPanelViewModel({
      ...BASE,
      nodes: nodes({ model: 'elevenlabs-v3', paramsByModel }),
    });
    expect(vm.voiceChosen).toBe(false);
    expect(vm.voiceSelectedId).toBeNull();
  });

  it('says a voice is chosen once the record holds one', () => {
    const vm = buildAudioPanelViewModel({
      ...BASE,
      nodes: nodes({
        model: 'elevenlabs-v3',
        paramsByModel: { 'elevenlabs-v3': { voice_id: 'Aria' } },
      }),
    });
    expect(vm.voiceChosen).toBe(true);
    expect(vm.voiceSelectedId).toBe('Aria');
  });

  it('finds the voice param under each vendor\'s own name', () => {
    // ElevenLabs takes `voice_id`, Fish takes `reference_id`; the panel finds
    // it by the catalog's `remote_source` marker.
    const vm = buildAudioPanelViewModel({
      ...BASE,
      nodes: nodes({
        model: 'fish-s2-pro',
        paramsByModel: { 'fish-s2-pro': { reference_id: 'uuid-1' } },
      }),
    });
    expect(vm.voiceChosen).toBe(true);
    expect(vm.voiceSelectedId).toBe('uuid-1');
  });

  it('needs no voice from a model that declares none', () => {
    const vm = buildAudioPanelViewModel({
      ...BASE,
      models: [ttsModel('no-voice')],
      nodes: nodes(),
    });
    expect(vm.voiceRequired).toBe(false);
    expect(vm.voiceSelectedId).toBeNull();
  });
});

describe('withListDefaultVoice — the first voice stands in when none is held', () => {
  const FIRST = { id: 'first-id', name: 'First' };

  it('takes the list\'s first voice when the record holds none', () => {
    const vm = withListDefaultVoice(buildAudioPanelViewModel({ ...BASE, nodes: nodes() }), FIRST);
    expect(vm.voiceChosen).toBe(true);
    expect(vm.voiceSelectedId).toBe('first-id');
    expect(vm.params.voice_id).toBe('first-id');
  });

  it('writes it under the model\'s own voice param', () => {
    const vm = withListDefaultVoice(
      buildAudioPanelViewModel({ ...BASE, nodes: nodes({ model: 'fish-s2-pro' }) }),
      FIRST,
    );
    expect(vm.params.reference_id).toBe('first-id');
  });

  it('leaves a held voice alone', () => {
    const held = buildAudioPanelViewModel({
      ...BASE,
      nodes: nodes({ model: 'elevenlabs-v3', paramsByModel: { 'elevenlabs-v3': { voice_id: 'Aria' } } }),
    });
    const vm = withListDefaultVoice(held, FIRST);
    expect(vm.voiceSelectedId).toBe('Aria');
    expect(vm.params.voice_id).toBe('Aria');
  });

  it('stays unchosen while the list has not answered, or answered empty', () => {
    const bare = buildAudioPanelViewModel({ ...BASE, nodes: nodes() });
    expect(withListDefaultVoice(bare, undefined).voiceChosen).toBe(false);
    expect(withListDefaultVoice(bare, null).voiceChosen).toBe(false);
  });

  it('adds nothing to a model that takes no voice', () => {
    const vm = withListDefaultVoice(
      buildAudioPanelViewModel({ ...BASE, models: [ttsModel('no-voice')], nodes: nodes() }),
      FIRST,
    );
    expect(vm.voiceSelectedId).toBeNull();
    expect(vm.params).toEqual({});
  });
});

describe('buildAudioPanelViewModel — what execute needs to know', () => {
  it('reports that the node is on the board, which the execute gate reads', () => {
    const vm = buildAudioPanelViewModel({ ...BASE, nodes: nodes() });
    expect(vm.nodeExists).toBe(true);
  });

  it('says the prompt is required for a model that consumes one', () => {
    const vm = buildAudioPanelViewModel({ ...BASE, nodes: nodes() });
    expect(vm.promptRequired).toBe(true);
  });

  it('says it is not for a model that consumes none', () => {
    const vm = buildAudioPanelViewModel({
      ...BASE,
      models: [ttsModel('silent', { takes_prompt: false })],
      nodes: nodes(),
    });
    expect(vm.promptRequired).toBe(false);
  });
});

describe('buildAudioPanelViewModel — a run that takes no style (breatic#1393)', () => {
  const SONG = ttsModel('mureka-v9.5-generate-song', {
    modality: 'audio',
    mode: ['t2m', 'a2m'],
    prompt_when: { equals: { compose_from: 'references' } },
    params: {
      compose_from: { description: '', label: 'Compose from', default: 'references', values: ['references', 'melody'], modes: ['a2m'], fill: 'panel' },
      melody: { description: '', default: null, fill: 'canvas', accepts: 'audio', optional: true, modes: ['a2m'], when: { equals: { compose_from: 'melody' } } },
    },
  });

  it('asks for no style while composing from a melody, and still takes text references for the lyrics', () => {
    const vm = buildAudioPanelViewModel({
      ...BASE,
      models: [SONG],
      mode: 'a2m',
      nodes: nodes({ model: 'mureka-v9.5-generate-song', paramsByModel: { 'mureka-v9.5-generate-song': { compose_from: 'melody' } } }),
    });
    expect([vm.promptRequired, vm.takesPrompt]).toEqual([false, true]);
  });
});

describe('buildAudioPanelViewModel — a model that reads a dialogue (#2156)', () => {
  const GEMINI = ttsModel('gemini', {
    params: {
      speakers: {
        description: '',
        default: null,
        type: 'items',
        min_items: 2,
        max_items: 2,
        replaces: 'voice_id',
        fields: { speaker: { type: 'text' }, voice: { values: ['Kore', 'Puck'] } },
      },
      voice_id: { description: '', default: 'Kore', remote_source: 'voices' },
    },
  });
  const models = { ...BASE, models: [GEMINI] };

  it('asks for a voice when reading alone', () => {
    const vm = buildAudioPanelViewModel({ ...models, nodes: nodes() });
    expect(vm.voiceRequired).toBe(true);
    expect(vm.speakersShort).toBe(false);
  });

  it('asks for the speakers instead of a voice in a dialogue', () => {
    const record = { speakers: [{ speaker: 'Ada', voice: 'Kore' }], _stand_in_on: true };
    const vm = buildAudioPanelViewModel({
      ...models,
      nodes: nodes({ model: 'gemini', paramsByModel: { gemini: record } }),
    });
    expect(vm.voiceRequired).toBe(false);
    expect(vm.speakersShort).toBe(true);
  });

  it('names the speakers the prompt editor offers per line on the dialogue side, and none reading alone (inner#1825)', () => {
    const pair = [{ speaker: 'Ada', voice: 'Kore' }, { speaker: 'Bo', voice: 'Puck' }];
    const on = buildAudioPanelViewModel({ ...models, nodes: nodes({ model: 'gemini', paramsByModel: { gemini: { speakers: pair, _stand_in_on: true } } }) });
    expect(on.dialogueNames).toEqual(['Ada', 'Bo']);
    // A stored record with speakers and no switch reads in one voice (design 8.5):
    // a landing writes the switch, and nothing else counts as one.
    const unswitched = buildAudioPanelViewModel({ ...models, nodes: nodes({ model: 'gemini', paramsByModel: { gemini: { speakers: pair } } }) });
    expect(unswitched.dialogueNames).toBeNull();
    // Switched on before any speaker is written: one blank name per speaker
    // the settings show, so the lines offer both and alternate between them.
    const unwritten = buildAudioPanelViewModel({ ...models, nodes: nodes({ model: 'gemini', paramsByModel: { gemini: { speakers: null, _stand_in_on: true } } }) });
    expect(unwritten.dialogueNames).toEqual(['', '']);
    const alone = buildAudioPanelViewModel({ ...models, nodes: nodes({ model: 'gemini', paramsByModel: { gemini: { speakers: pair, _stand_in_on: false } } }) });
    expect(alone.dialogueNames).toBeNull();
  });

  it('gives each speaker its voice beside its name, blank where none is set, and none reading alone', () => {
    const pair = [{ speaker: 'Ada', voice: 'Kore' }, { speaker: 'Bo' }];
    const on = buildAudioPanelViewModel({ ...models, nodes: nodes({ model: 'gemini', paramsByModel: { gemini: { speakers: pair, _stand_in_on: true } } }) });
    expect(on.dialogueVoices).toEqual(['Kore', '']);
    const alone = buildAudioPanelViewModel({ ...models, nodes: nodes({ model: 'gemini', paramsByModel: { gemini: { speakers: pair, _stand_in_on: false } } }) });
    expect(alone.dialogueVoices).toBeNull();
  });
});

describe('buildAudioPanelViewModel — the reference pool (inner#2082)', () => {
  /** A sound model taking connected pictures and sounds through the `@` pool. */
  const POOLED = ttsModel('pooled-sound', {
    modality: 'audio',
    mode: 'sfx',
    params: {
      images: { description: '', type: 'list', default: null, fill: 'pool', accepts: 'image', max_items: 4, mention: 'Picture {n}', optional: true },
      audios: { description: '', type: 'list', default: null, fill: 'pool', accepts: 'audio', max_items: 2, mention: 'Audio {n}', optional: true },
    },
  });
  /** The same mode served by a model with no pool param. */
  const PLAIN = ttsModel('plain-sound', { modality: 'audio', mode: 'sfx' });

  /**
   * The audio node with a picture, a sound and a clip wired into it.
   * @param model - The model stored on the audio node.
   * @returns The board.
   */
  function board(model: string): ReadonlyArray<NodeRef> {
    return [
      ...nodes({ model }),
      { id: 'img', type: 'image', data: { handling: false, content: 'https://cdn/pic.png' } },
      { id: 'snd', type: 'audio', data: { handling: false, content: 'https://cdn/rain.mp3' } },
      { id: 'vid', type: 'video', data: { handling: false, content: 'https://cdn/clip.mp4' } },
    ] as ReadonlyArray<NodeRef>;
  }
  const EDGES = ['img', 'snd', 'vid'].map((id, at) => ({ id: `e-${id}`, source: id, target: 'n1', createdAt: at }));
  const MENTIONED = new Set(['img', 'snd', 'vid']);

  it('takes the kinds the model declares a pool param for, and sends the mentioned ones under those params', () => {
    const vm = buildAudioPanelViewModel({
      ...BASE,
      mode: 'sfx',
      models: [POOLED],
      nodes: board('pooled-sound'),
      edges: EDGES,
      atMentionedSourceIds: MENTIONED,
    });
    expect(vm.pool).toEqual({
      image: { param: 'images', cap: 4, mention: 'Picture {n}' },
      audio: { param: 'audios', cap: 2, mention: 'Audio {n}' },
    });
    expect(vm.referenceUrls).toEqual({ image: ['https://cdn/pic.png'], video: ['https://cdn/clip.mp4'], audio: ['https://cdn/rain.mp3'] });
    // The clip is mentioned too, but the model takes no video: it travels under no param.
    expect(poolParams(vm.pool, vm.referenceUrls)).toEqual({ images: ['https://cdn/pic.png'], audios: ['https://cdn/rain.mp3'] });
    expect(vm.mentionTokens).toEqual({ img: '{{ref:images:1}}', snd: '{{ref:audios:1}}' });
  });

  it('sends nothing connected but not mentioned', () => {
    const vm = buildAudioPanelViewModel({
      ...BASE,
      mode: 'sfx',
      models: [POOLED],
      nodes: board('pooled-sound'),
      edges: EDGES,
    });
    expect(vm.referenceUrls).toEqual({ image: [], video: [], audio: [] });
    expect(vm.mentionTokens).toEqual({});
  });

  it('has an empty pool and sends nothing under a model with no pool param', () => {
    const vm = buildAudioPanelViewModel({
      ...BASE,
      mode: 'sfx',
      models: [PLAIN],
      nodes: board('plain-sound'),
      edges: EDGES,
      atMentionedSourceIds: MENTIONED,
    });
    expect(vm.pool).toEqual({});
    expect(vm.referenceUrls).toEqual({ image: [], video: [], audio: [] });
    expect(vm.mentionTokens).toEqual({});
  });
});
