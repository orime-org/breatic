// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { describe, it, expect, beforeEach } from 'vitest';
import { renderHook } from '@testing-library/react';
import { FROM_NODE_KEY, fromNodeIdsOf, type CanvasProposal, type ModelCatalog, type ModelEntry } from '@breatic/shared';

import { _resetForTests, docName, getDoc } from '@web/data/yjs/manager';
import { runStepsFor, taskRequestForNode } from '@web/spaces/canvas/generate/node-task-request';
import { useNodeCreation, type PlacedProposal } from '@web/spaces/canvas/use-node-creation';
import { useCurrentUserStore } from '@web/stores/current-user';

const BASE: ModelEntry = {
  name: 'base',
  display_name: 'Base',
  modality: 'image',
  mode: 't2i',
  description: '',
  guide: '',
  tier: 'recommended',
  generation_time: 10,
  takes_prompt: true,
  params: {},
  availability: { upstreams: [{ upstream: 'wavespeed', weight: 1, configured: false, envVar: 'WAVESPEED_API_KEY' }] },
  pricing_rules: undefined,
};

/** Text to image. */
const T2I: ModelEntry = { ...BASE, name: 'paint', params: { aspect_ratio: { description: '', values: ['1:1'], default: '1:1' } } };

/** Image to image: the pictures the prompt mentions travel under `images`. */
const I2I: ModelEntry = {
  ...BASE,
  name: 'edit',
  mode: 'i2i',
  params: { images: { description: '', default: null, type: 'list', fill: 'pool', accepts: 'image' } },
};

/** Text to speech with no voice to pick. */
const TTS: ModelEntry = { ...BASE, name: 'speak', modality: 'tts', mode: 'tts', generation_time: 30 };

/** A talking head: a portrait and a voice-over in two slots, no prompt. */
const TALKING: ModelEntry = {
  ...BASE,
  name: 'talk',
  modality: 'video',
  mode: 'talking_head',
  takes_prompt: false,
  params: {
    image: { description: '', default: null, fill: 'canvas', accepts: 'image' },
    audio: { description: '', default: null, fill: 'canvas', accepts: 'audio' },
  },
};

/** Sound effects: the sounds the prompt mentions travel under `audios`. */
const SFX: ModelEntry = {
  ...BASE,
  name: 'foley',
  modality: 'audio',
  mode: 'sfx',
  params: { audios: { description: '', default: null, type: 'list', fill: 'pool', accepts: 'audio', max_items: 2, mention: 'Audio {n}', optional: true } },
};

const CATALOG: ModelCatalog = {
  image: [T2I, I2I],
  video: [TALKING],
  audio: [SFX],
  tts: [TTS],
  three_d: [],
  total: 5,
  credit_multiplier: 1,
};

/**
 * Places a proposal the way the card's Run does, and reads the steps it sends.
 * @param proposal - The proposal.
 * @returns What was placed and the steps.
 * @throws {Error} When placement is refused.
 */
function placeAndRun(proposal: CanvasProposal): { nodeIds: string[]; steps: ReturnType<typeof runStepsFor> } {
  const { result } = renderHook(() => useNodeCreation('p', 's', CATALOG));
  const placed = result.current.placeProposalAt(proposal, { x: 0, y: 0 }, []);
  if ('ok' in placed) throw new Error(`placement refused: ${placed.reason}`);
  const { nodeIds } = placed as PlacedProposal;
  return { nodeIds, steps: runStepsFor({ projectId: 'p', spaceId: 's', proposal, nodeIds, catalog: CATALOG, keyPlan: undefined }) };
}

describe('runStepsFor', () => {
  beforeEach(() => {
    _resetForTests();
    getDoc(docName.canvasSpace('p', 's'));
    useCurrentUserStore.getState().setUser({
      id: 'u-9',
      name: 'Ada',
      email: 'ada@example.com',
      personalStudio: null,
      membershipTier: 'base',
    });
  });

  it('puts a placeholder in the pool where a prompt mentions an upstream step that has no result yet', () => {
    const { nodeIds, steps } = placeAndRun({
      nodes: [
        { role: 'generate', type: 'image', name: 'Fox', mode: 't2i', model: 'paint', takesPrompt: true, prompt: [{ text: 'a red fox' }] },
        { role: 'generate', type: 'image', name: 'Night', mode: 'i2i', model: 'edit', takesPrompt: true, prompt: [{ text: 'make it night ' }, { ref: 0 }] },
      ],
      edges: [{ fromIndex: 0, toIndex: 1 }],
      rationale: '',
    });
    const [fox, night] = nodeIds;
    expect(steps.map((one) => [one.step, one.node_id])).toEqual([[0, fox], [1, night]]);
    expect(steps[0]?.request).toEqual(taskRequestForNode({ projectId: 'p', spaceId: 's', nodeId: fox!, catalog: CATALOG, keyPlan: undefined }));
    expect(steps[1]?.request.params.images).toEqual([{ [FROM_NODE_KEY]: fox }]);
    expect(fromNodeIdsOf(steps[1]!.request.params)).toEqual([fox]);
    // Everything else is what the panel would send.
    const { images: _images, ...rest } = steps[1]!.request.params;
    const { images: _none, ...panel } = taskRequestForNode({ projectId: 'p', spaceId: 's', nodeId: night!, catalog: CATALOG, keyPlan: undefined }).params;
    expect(rest).toEqual(panel);
  });

  it('runs relaxed moderation as the panel would, by whether the Project may have it (inner#2376)', () => {
    const relaxed: ModelEntry = {
      ...BASE,
      name: 'loose',
      params: { relaxed_moderation: { description: '', values: [true, false], default: true, fill: 'panel' } },
      availability: { upstreams: [], exclusive: 'orime' },
    };
    const catalog = { ...CATALOG, image: [relaxed] };
    const proposal: CanvasProposal = { nodes: [{ role: 'generate', type: 'image', name: 'Fox', mode: 't2i', model: 'loose', takesPrompt: true, prompt: [{ text: 'a fox' }] }], edges: [], rationale: '' };
    const { nodeIds } = placeAndRun(proposal);
    const sent = (relaxedModeration: boolean): unknown =>
      runStepsFor({
        projectId: 'p', spaceId: 's', proposal, nodeIds, catalog,
        keyPlan: { payer: 'self', payerUserId: 'u-9', llm: { usesAccountKey: false }, relaxedModeration, models: {}, upstreamNames: {} },
      })[0]?.request.params.relaxed_moderation;
    expect([sent(true), sent(false)]).toEqual([true, false]);
  });

  it('sends a source node\'s material as its real address', () => {
    const { nodeIds, steps } = placeAndRun({
      nodes: [
        {
          role: 'source',
          type: 'image',
          name: 'Photo',
          material: 'https://cdn/fox.png',
          materialMedia: { coverUrl: null, width: 10, height: 10, duration: null, mimeType: 'image/png', size: 1 },
        },
        { role: 'generate', type: 'image', name: 'Night', mode: 'i2i', model: 'edit', takesPrompt: true, prompt: [{ text: 'make it night ' }, { ref: 0 }] },
      ],
      edges: [{ fromIndex: 0, toIndex: 1 }],
      rationale: '',
    });
    expect(steps).toHaveLength(1);
    expect(steps[0]?.node_id).toBe(nodeIds[1]);
    expect(steps[0]?.request.params.images).toEqual(['https://cdn/fox.png']);
    expect(steps[0]?.request).toEqual(taskRequestForNode({ projectId: 'p', spaceId: 's', nodeId: nodeIds[1]!, catalog: CATALOG, keyPlan: undefined }));
  });

  it('sends the sounds an audio prompt mentions under its pool param, as the audio panel does', () => {
    const { nodeIds, steps } = placeAndRun({
      nodes: [
        {
          role: 'source',
          type: 'audio',
          name: 'Rain',
          material: 'https://cdn/rain.mp3',
          materialMedia: { coverUrl: null, width: null, height: null, duration: 4, mimeType: 'audio/mpeg', size: 1 },
        },
        { role: 'generate', type: 'audio', name: 'Storm', mode: 'sfx', model: 'foley', takesPrompt: true, prompt: [{ text: 'a storm like ' }, { ref: 0 }] },
      ],
      edges: [{ fromIndex: 0, toIndex: 1 }],
      rationale: '',
    });
    expect(steps).toHaveLength(1);
    expect(steps[0]?.request.params.audios).toEqual(['https://cdn/rain.mp3']);
    expect(steps[0]?.request.params.prompt).toContain('{{ref:audios:1}}');
    expect(steps[0]?.request).toEqual(taskRequestForNode({ projectId: 'p', spaceId: 's', nodeId: nodeIds[1]!, catalog: CATALOG, keyPlan: undefined }));
  });

  it('puts a placeholder in the slot an upstream step is wired into, as a template wires it', () => {
    const { nodeIds, steps } = placeAndRun({
      nodes: [
        { role: 'generate', type: 'video', name: 'Result', mode: 'talking_head', model: 'talk', takesPrompt: false },
        { role: 'generate', type: 'image', name: 'Portrait', mode: 't2i', model: 'paint', takesPrompt: true, prompt: [{ text: 'a presenter' }] },
        { role: 'generate', type: 'audio', name: 'Voice', mode: 'tts', model: 'speak', takesPrompt: true, prompt: [{ text: 'Hello there.' }] },
      ],
      edges: [
        { fromIndex: 1, toIndex: 0, into: 'image' },
        { fromIndex: 2, toIndex: 0, into: 'audio' },
      ],
      rationale: '',
    });
    const [result, portrait, voice] = nodeIds;
    const step = steps.find((one) => one.node_id === result);
    expect(step?.request.params.image).toEqual({ [FROM_NODE_KEY]: portrait });
    expect(step?.request.params.audio).toEqual({ [FROM_NODE_KEY]: voice });
    expect(fromNodeIdsOf(step!.request.params)).toEqual([portrait, voice]);
    // The upstream steps wait on nothing.
    for (const id of [portrait, voice]) {
      expect(fromNodeIdsOf(steps.find((one) => one.node_id === id)!.request.params)).toEqual([]);
    }
  });
});
