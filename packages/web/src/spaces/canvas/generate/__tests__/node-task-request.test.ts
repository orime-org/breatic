// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { describe, it, expect, beforeEach } from 'vitest';
import { renderHook } from '@testing-library/react';
import * as Y from 'yjs';
import { FROM_NODE_KEY, fromNodeIdsOf, type CanvasProposal, type ModelCatalog, type ModelEntry } from '@breatic/shared';

import * as canvasSpace from '@web/data/yjs/canvas-space';
import { _resetForTests, docName, getDoc } from '@web/data/yjs/manager';
import { slotForParam } from '@web/spaces/canvas/generate/proposal-fills';
import { createEmptyNode } from '@web/spaces/canvas/node-factory';
import { runStepsFor, taskRequestForNode } from '@web/spaces/canvas/generate/node-task-request';
import { freshScene } from '@web/spaces/canvas/pose/pose-figure';
import { poseWords } from '@web/spaces/canvas/pose/pose-words';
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
        keyPlan: { payer: 'self', payerUserId: 'u-9', llm: { usesAccountKey: false }, relaxedModeration, inMainlandChina: false, models: {}, upstreamNames: {} },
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

describe('runStepsFor on nodes already on the canvas (inner#2039 design 5.6)', () => {
  /** A proposal node, with the fields this change adds to it. */
  type Node = CanvasProposal['nodes'][number];

  beforeEach(() => {
    _resetForTests();
    getDoc(docName.canvasSpace('p', 's'));
    useCurrentUserStore.getState().setUser({ id: 'u-9', name: 'Ada', email: 'ada@example.com', personalStudio: null, membershipTier: 'base' });
  });

  /**
   * A picture node on the canvas, on a model in a mode, prompting in words and chips.
   * @param name - Its name.
   * @param mode - Its mode.
   * @param model - Its model.
   * @param parts - Its prompt: words, or a chip of another node.
   * @param content - The result it holds.
   * @returns Its id.
   */
  function seedPicture(name: string, mode: string, model: string, parts: Array<string | { id: string; label: string }>, content?: string): string {
    const node = createEmptyNode('image', { x: 0, y: 0 }, 'u-9');
    canvasSpace.addNode('p', 's', { ...node, data: { ...node.data, name, ...(content === undefined ? {} : { content }) } });
    canvasSpace.setNodeMode('p', 's', node.id, mode, model, { [model]: {} });
    canvasSpace.setNodeModel('p', 's', node.id, mode, model, { [model]: {} });
    const fragment = canvasSpace.getPromptFragment('p', 's', node.id, mode)!;
    const block = new Y.XmlElement('paragraph');
    block.insert(0, parts.map((part) => {
      if (typeof part === 'string') return new Y.XmlText(part);
      const chip = new Y.XmlElement('referenceMention');
      chip.setAttribute('sourceNodeId', part.id);
      chip.setAttribute('label', part.label);
      chip.setAttribute('kind', 'image');
      return chip;
    }));
    fragment.doc!.transact(() => {
      fragment.delete(0, fragment.length);
      fragment.insert(0, [block]);
    });
    return node.id;
  }

  it('makes a step only of a node that runs: new, changed in its generation, or rerun; never one only renamed', () => {
    const renamed = seedPicture('Fox', 't2i', 'paint', ['a red fox']);
    const changed = seedPicture('Owl', 't2i', 'paint', ['an owl']);
    const rerun = seedPicture('Bear', 't2i', 'paint', ['a bear']);
    const proposal = {
      nodes: [
        { existing: renamed, role: 'generate', type: 'image', name: 'Red fox', before: { name: 'Fox' } },
        { existing: changed, role: 'generate', type: 'image', name: 'Owl', mode: 't2i', model: 'paint', takesPrompt: true, prompt: [{ text: 'a snowy owl' }], before: { name: 'Owl', generation: { mode: 't2i', model: 'paint', params: {}, promptsByMode: { t2i: 'an owl' } } } },
        { existing: rerun, role: 'generate', type: 'image', name: 'Bear', rerun: true, before: { name: 'Bear', generation: { mode: 't2i', model: 'paint', params: { aspect_ratio: '1:1' }, prompt: 'a bear' } } },
        { role: 'generate', type: 'image', name: 'Deer', mode: 't2i', model: 'paint', takesPrompt: true, prompt: [{ text: 'a deer' }] },
      ] as Node[],
      edges: [],
      rationale: '',
      spaceId: 's',
      spaceName: 'Animals',
    } as CanvasProposal;
    const deer = seedPicture('Deer', 't2i', 'paint', ['a deer']);

    const steps = runStepsFor({ projectId: 'p', spaceId: 's', proposal, nodeIds: [renamed, changed, rerun, deer], catalog: CATALOG, keyPlan: undefined });

    expect(steps.map((one) => [one.step, one.node_id])).toEqual([[1, changed], [2, rerun], [3, deer]]);
  });

  it('gives a step downstream of a rerun node that already holds a result a placeholder, not the old address', () => {
    const fox = seedPicture('Fox', 't2i', 'paint', ['a red fox'], 'https://cdn/old-fox.png');
    const night = seedPicture('Night', 'i2i', 'edit', ['make it night ', { id: fox, label: 'Fox' }]);
    canvasSpace.addEdge('p', 's', { id: `${fox}->${night}`, source: fox, target: night });
    const proposal = {
      nodes: [
        { existing: fox, role: 'generate', type: 'image', name: 'Fox', rerun: true, before: { name: 'Fox', generation: { mode: 't2i', model: 'paint', params: {}, prompt: 'a red fox' } } },
        { existing: night, role: 'generate', type: 'image', name: 'Night', rerun: true, before: { name: 'Night', generation: { mode: 'i2i', model: 'edit', params: {}, prompt: 'make it night @Fox' } } },
      ] as Node[],
      edges: [],
      rationale: '',
      spaceId: 's',
      spaceName: 'Animals',
    } as CanvasProposal;

    const steps = runStepsFor({ projectId: 'p', spaceId: 's', proposal, nodeIds: [fox, night], catalog: CATALOG, keyPlan: undefined });

    const step = steps.find((one) => one.node_id === night);
    expect(step?.request.params.images).toEqual([{ [FROM_NODE_KEY]: fox }]);
    expect(fromNodeIdsOf(step!.request.params)).toEqual([fox]);
    expect(JSON.stringify(steps)).not.toContain('https://cdn/old-fox.png');
  });

  it('sends what a pose image means, and drops it once that image is made again (inner#1827)', () => {
    const catalog = { ...CATALOG, image: [T2I, { ...I2I, params: { images: { ...I2I.params.images!, mention: 'image {n}' } } }] };
    const pose = freshScene();
    const fox = seedPicture('Fox', 't2i', 'paint', ['a red fox'], 'https://cdn/pose.png');
    canvasSpace.nodeDataMap(getDoc(docName.canvasSpace('p', 's')), fox)!.set('pose', pose);
    const night = seedPicture('Night', 'i2i', 'edit', ['make it night ', { id: fox, label: 'Fox' }]);
    canvasSpace.addEdge('p', 's', { id: `${fox}->${night}`, source: fox, target: night });
    const words = poseWords(pose, '{{ref:images:1}}');
    const input = { projectId: 'p', spaceId: 's', catalog, keyPlan: undefined };
    expect(String(taskRequestForNode({ ...input, nodeId: night }).params.prompt).startsWith(`${words}\n\nmake it night`)).toBe(true);

    const rerun = (id: string, name: string): Node => ({ existing: id, role: 'generate', type: 'image', name, rerun: true }) as unknown as Node;
    const proposal = { nodes: [rerun(fox, 'Fox'), rerun(night, 'Night')], edges: [], rationale: '', spaceId: 's', spaceName: 'Animals' } as CanvasProposal;
    const step = runStepsFor({ ...input, proposal, nodeIds: [fox, night] }).find((one) => one.node_id === night);
    expect(step?.request.params.images).toEqual([{ [FROM_NODE_KEY]: fox }]);
    expect(String(step?.request.params.prompt).trimStart().startsWith('make it night')).toBe(true);
  });

  it('gives a rerun node whose slot holds an upstream step\'s old result that step\'s placeholder, not the old address', () => {
    const fox = seedPicture('Fox', 't2i', 'paint', ['a red fox'], 'https://cdn/old-fox.png');
    const spec = slotForParam('video', 'talking_head', 'image');
    if (!spec) throw new Error('no image slot for talking_head');
    const head = createEmptyNode('video', { x: 0, y: 0 }, 'u-9');
    const picked = spec.storesCover ? { url: 'https://cdn/old-fox.png' } : 'https://cdn/old-fox.png';
    canvasSpace.addNode('p', 's', { ...head, data: { ...head.data, name: 'Head', [spec.field]: picked } });
    canvasSpace.setNodeMode('p', 's', head.id, 'talking_head', 'talk', { talk: {} });
    canvasSpace.setNodeModel('p', 's', head.id, 'talking_head', 'talk', { talk: {} });
    canvasSpace.addEdge('p', 's', { id: `${fox}->${head.id}`, source: fox, target: head.id });
    const proposal = {
      nodes: [
        { existing: fox, role: 'generate', type: 'image', name: 'Fox', prompt: [{ text: 'a fox with short fur' }], before: { name: 'Fox', generation: { mode: 't2i', model: 'paint', params: {}, promptsByMode: { t2i: 'a red fox' } } } },
        { existing: head.id, role: 'generate', type: 'video', name: 'Head', rerun: true, before: { name: 'Head', generation: { mode: 'talking_head', model: 'talk', params: {} } } },
      ] as Node[],
      edges: [],
      rationale: '',
      spaceId: 's',
      spaceName: 'Animals',
    } as CanvasProposal;

    const steps = runStepsFor({ projectId: 'p', spaceId: 's', proposal, nodeIds: [fox, head.id], catalog: CATALOG, keyPlan: undefined });

    const step = steps.find((one) => one.node_id === head.id);
    expect(fromNodeIdsOf(step!.request.params)).toEqual([fox]);
    expect(JSON.stringify(step)).not.toContain('https://cdn/old-fox.png');
  });

  it('keeps a slot copy of a step\'s old result that no edge from the step brings, as a pick is a snapshot', () => {
    const fox = seedPicture('Fox', 't2i', 'paint', ['a red fox'], 'https://cdn/old-fox.png');
    const spec = slotForParam('video', 'talking_head', 'image');
    if (!spec) throw new Error('no image slot for talking_head');
    const head = createEmptyNode('video', { x: 0, y: 0 }, 'u-9');
    const picked = spec.storesCover ? { url: 'https://cdn/old-fox.png' } : 'https://cdn/old-fox.png';
    canvasSpace.addNode('p', 's', { ...head, data: { ...head.data, name: 'Head', [spec.field]: picked } });
    canvasSpace.setNodeMode('p', 's', head.id, 'talking_head', 'talk', { talk: {} });
    canvasSpace.setNodeModel('p', 's', head.id, 'talking_head', 'talk', { talk: {} });
    const proposal = {
      nodes: [
        { existing: fox, role: 'generate', type: 'image', name: 'Fox', prompt: [{ text: 'a fox with short fur' }], before: { name: 'Fox', generation: { mode: 't2i', model: 'paint', params: {}, promptsByMode: { t2i: 'a red fox' } } } },
        { existing: head.id, role: 'generate', type: 'video', name: 'Head', rerun: true, before: { name: 'Head', generation: { mode: 'talking_head', model: 'talk', params: {} } } },
      ] as Node[],
      edges: [],
      rationale: '',
      spaceId: 's',
      spaceName: 'Animals',
    } as CanvasProposal;

    const steps = runStepsFor({ projectId: 'p', spaceId: 's', proposal, nodeIds: [fox, head.id], catalog: CATALOG, keyPlan: undefined });

    const step = steps.find((one) => one.node_id === head.id);
    expect(fromNodeIdsOf(step!.request.params)).toEqual([]);
    expect(JSON.stringify(step)).toContain('https://cdn/old-fox.png');
  });

  it('sends the same request for a node filled from material whether or not the material is wired to it (design 5.7)', () => {
    const { nodeIds } = placeAndRun({
      nodes: [
        {
          role: 'source',
          type: 'image',
          name: 'Portrait',
          material: 'https://cdn/face.png',
          materialMedia: { coverUrl: null, width: 10, height: 10, duration: null, mimeType: 'image/png', size: 1 },
        },
        { role: 'generate', type: 'video', name: 'Talking head', mode: 'talking_head', model: 'talk', takesPrompt: false, fills: { image: [0] } },
      ],
      edges: [],
      rationale: '',
    });
    const [portrait, head] = nodeIds;
    const edge = canvasSpace.readCanvasGraph('p', 's').edges.find((one) => one.source === portrait && one.target === head);
    expect(edge).toBeDefined();
    const wired = taskRequestForNode({ projectId: 'p', spaceId: 's', nodeId: head!, catalog: CATALOG, keyPlan: undefined });

    canvasSpace.removeElements('p', 's', [], [edge!.id]);
    const unwired = taskRequestForNode({ projectId: 'p', spaceId: 's', nodeId: head!, catalog: CATALOG, keyPlan: undefined });

    expect(wired).toEqual(unwired);
    expect(wired.params.image).toBe('https://cdn/face.png');
  });
});
