// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * An Agent proposal landing on nodes already on the canvas (inner#2039
 * design 5.5, 5.7; acceptance 1, 4, 6, 7, 8).
 *
 * A proposal node carrying `existing` is that node: its proposed settings are
 * written onto it and no node is created for it, keeping its records for
 * other models; a text node's body is replaced. A node marked `remove` goes
 * with every edge it has, `removeEdges` go, and every material a `fills`
 * reads from is wired to the node it fills. The whole press is one undo step.
 * `placeProposalAt` reads `existing` off the proposal itself: the Agent's path
 * hands it no map.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderHook } from '@testing-library/react';
import * as Y from 'yjs';
import { PANEL_EDITOR_PARAM, STAND_IN_ON, type CanvasProposal, type ModelCatalog } from '@breatic/shared';
import { bodyToPlainText } from '@breatic/shared/canvas/text-body';

import * as canvasSpace from '@web/data/yjs/canvas-space';
import { assetsApi } from '@web/data/api/assets';
import { _resetForTests, docName, getDoc } from '@web/data/yjs/manager';
import { useCurrentUserStore } from '@web/stores/current-user';
import { createEmptyNode, type CreatableNodeType } from '@web/spaces/canvas/node-factory';
import { useNodeCreation, type ExistingNode, type NodeCreation, type PlacedProposal } from '@web/spaces/canvas/use-node-creation';
import type { ContentNodeView } from '@web/data/yjs/node-view';

vi.mock('@web/lib/toast', () => ({
  toast: { info: vi.fn(), error: vi.fn(), warning: vi.fn(), success: vi.fn() },
}));

/** A proposal node, with the fields this change adds to it. */
type Node = CanvasProposal['nodes'][number];

const PHOTO_URL = 'https://ours.example/image/photo.png';
const PORTRAIT = 'https://ours.example/image/face.png';

let space = 0;
let PID = '';
let SID = '';

/**
 * Put a node on the canvas the way the canvas creates one.
 * @param type - Its type.
 * @param data - Data written over the empty node's.
 * @returns Its id.
 */
function seed(type: CreatableNodeType, data: Record<string, unknown>): string {
  const node = createEmptyNode(type, { x: 0, y: 0 }, 'u-9');
  canvasSpace.addNode(PID, SID, { ...node, data: { ...node.data, ...data } });
  return node.id;
}

/**
 * Wire one node into another.
 * @param source - Where it starts.
 * @param target - Where it ends.
 * @returns The edge's id.
 */
function wire(source: string, target: string): string {
  const id = `${source}->${target}`;
  canvasSpace.addEdge(PID, SID, { id, source, target });
  return id;
}

/**
 * Write a prompt's words, replacing what it held.
 * @param id - The node.
 * @param mode - The mode whose prompt it is.
 * @param words - The words.
 */
function writePrompt(id: string, mode: string, words: string): void {
  const fragment = canvasSpace.getPromptFragment(PID, SID, id, mode);
  if (!fragment) throw new Error('no prompt fragment');
  const block = new Y.XmlElement('paragraph');
  block.insert(0, [new Y.XmlText(words)]);
  fragment.doc!.transact(() => {
    fragment.delete(0, fragment.length);
    fragment.insert(0, [block]);
  });
}

/**
 * `Hero`, a picture generation on `paint` in text to image, with a record for
 * another model it was on before.
 * @returns Its id.
 */
function seedHero(): string {
  const id = seed('image', { name: 'Hero' });
  const records = { paint: { aspect_ratio: '1:1', quality: 'high' }, other: { aspect_ratio: '4:3' } };
  canvasSpace.setNodeMode(PID, SID, id, 't2i', 'paint', records);
  canvasSpace.setNodeModel(PID, SID, id, 't2i', 'paint', records);
  writePrompt(id, 't2i', 'a seaside town, morning');
  return id;
}

/**
 * A proposal on this canvas.
 * @param nodes - Its nodes.
 * @param extra - Its edges, the edges it removes and the rest.
 * @returns The proposal.
 */
function proposalOf(nodes: Node[], extra: Record<string, unknown> = {}): CanvasProposal {
  return { nodes, edges: [], rationale: '', spaceId: SID, spaceName: 'Poster', ...extra } as CanvasProposal;
}

/**
 * Place a proposal the way the canvas places an Agent proposal: no map of
 * existing nodes, and no toast for a refusal.
 * @param creation - The hook's result.
 * @param proposal - The proposal.
 * @returns What it placed.
 * @throws {Error} When the size cap refused it.
 */
function land(creation: NodeCreation, proposal: CanvasProposal): PlacedProposal {
  const placed = creation.placeProposalAt(proposal, { x: 0, y: 0 }, [], undefined, undefined, false);
  if ('ok' in placed) throw new Error(`placeProposalAt was refused: ${placed.reason}`);
  return placed;
}

/**
 * A node's content view.
 * @param id - The node.
 * @returns Its view.
 */
function viewOf(id: string): ContentNodeView {
  const found = canvasSpace.readCanvasGraph(PID, SID).nodes.find((n) => n.id === id);
  if (!found) throw new Error(`no node ${id}`);
  return found.data as ContentNodeView;
}

/**
 * The edges on the canvas as source and target.
 * @returns The pairs, sorted.
 */
function pairs(): string[] {
  return canvasSpace.readCanvasGraph(PID, SID).edges.map((e) => `${e.source}->${e.target}`).sort();
}

beforeEach(() => {
  _resetForTests();
  space += 1;
  PID = `p-ex-${String(space)}`;
  SID = `s-ex-${String(space)}`;
  getDoc(docName.canvasSpace(PID, SID));
  useCurrentUserStore.getState().setUser({ id: 'u-9', name: 'Ada', email: 'ada@example.com', personalStudio: null, membershipTier: 'base' });
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('changing a node already on the canvas (acceptance 1)', () => {
  it('writes the proposed name, params and prompt onto the node and places no new node', () => {
    const hero = seedHero();
    const { result } = renderHook(() => useNodeCreation(PID, SID));

    const placed = land(result.current, proposalOf([{
      existing: hero,
      role: 'generate',
      type: 'image',
      name: 'Hero night',
      mode: 't2i',
      model: 'paint',
      takesPrompt: true,
      params: { aspect_ratio: '16:9' },
      prompt: [{ text: 'a seaside town, night' }],
      before: { name: 'Hero', generation: { mode: 't2i', model: 'paint', params: { aspect_ratio: '1:1', quality: 'high' }, prompt: 'a seaside town, morning' } },
    } as Node]));

    expect(placed.nodeIds).toEqual([hero]);
    expect(canvasSpace.readCanvasGraph(PID, SID).nodes.map((n) => n.id)).toEqual([hero]);
    const view = viewOf(hero);
    expect(view.name).toBe('Hero night');
    expect(view.mode).toBe('t2i');
    expect(view.model).toBe('paint');
    // The proposed params are laid over the ones read; the record of the other model stays.
    expect(view.paramsByModel).toEqual({ paint: { aspect_ratio: '16:9', quality: 'high' }, other: { aspect_ratio: '4:3' } });
    expect(bodyToPlainText(canvasSpace.getPromptFragment(PID, SID, hero, 't2i')!)).toBe('a seaside town, night');
  });

  it('moves the node onto another model and mode, keeping its records for the models it was on', () => {
    const hero = seedHero();
    const { result } = renderHook(() => useNodeCreation(PID, SID));

    land(result.current, proposalOf([{
      existing: hero,
      role: 'generate',
      type: 'image',
      name: 'Hero',
      mode: 'i2i',
      model: 'edit',
      takesPrompt: true,
      params: { strength: 0.4 },
      prompt: [{ text: 'night version' }],
      before: { name: 'Hero', generation: { mode: 't2i', model: 'paint', params: {} } },
    } as Node]));

    const view = viewOf(hero);
    expect(view.mode).toBe('i2i');
    expect(view.model).toBe('edit');
    expect(view.paramsByModel).toEqual({
      paint: { aspect_ratio: '1:1', quality: 'high' },
      other: { aspect_ratio: '4:3' },
      edit: { strength: 0.4 },
    });
    expect(bodyToPlainText(canvasSpace.getPromptFragment(PID, SID, hero, 'i2i')!)).toBe('night version');
    // The prompt of the mode it left is the user's and stays.
    expect(bodyToPlainText(canvasSpace.getPromptFragment(PID, SID, hero, 't2i')!)).toBe('a seaside town, morning');
  });

  it('lands a switch to a model it has a record for on the params the proposal was checked with, not that old record', () => {
    const hero = seedHero();
    const { result } = renderHook(() => useNodeCreation(PID, SID));

    land(result.current, proposalOf([{
      existing: hero, role: 'generate', type: 'image', name: 'Hero', mode: 't2i', model: 'other', takesPrompt: true,
      params: { quality: 'low' },
      before: { name: 'Hero', generation: { mode: 't2i', model: 'paint', params: {} } },
    } as Node]));

    expect(viewOf(hero).paramsByModel).toEqual({ paint: { aspect_ratio: '1:1', quality: 'high' }, other: { quality: 'low' } });
  });

  it('switches the dialogue on when the proposal gives an existing voice node speakers, as the panel and the check do', () => {
    const gemini = {
      name: 'gemini', modality: 'audio', mode: ['tts'],
      params: {
        speakers: { fill: 'panel', type: 'items', default: null, min_items: 2, max_items: 2, replaces: 'voice_id', fields: { speaker: { type: 'text' }, voice: { values: ['Kore', 'Puck'] } } },
        voice_id: { fill: 'remote', remote_source: 'voices', default: 'Kore' },
      },
    };
    const catalog = { image: [], video: [], audio: [gemini], tts: [], three_d: [], total: 1, credit_multiplier: 1 } as unknown as ModelCatalog;
    const voice = seed('audio', { name: 'Voice' });
    canvasSpace.setNodeMode(PID, SID, voice, 'tts', 'gemini', { gemini: { voice_id: 'Kore' } });
    canvasSpace.setNodeModel(PID, SID, voice, 'tts', 'gemini', { gemini: { voice_id: 'Kore' } });
    const { result } = renderHook(() => useNodeCreation(PID, SID, catalog));
    const pair = [{ speaker: 'Ada', voice: 'Kore' }, { speaker: 'Bo', voice: 'Puck' }];

    land(result.current, proposalOf([{
      existing: voice, role: 'generate', type: 'audio', name: 'Voice', mode: 'tts', model: 'gemini', takesPrompt: true,
      params: { speakers: pair },
      before: { name: 'Voice', generation: { mode: 'tts', model: 'gemini', params: { speakers: null } } },
    } as Node]));

    expect(viewOf(voice).paramsByModel?.gemini).toMatchObject({ speakers: pair, [STAND_IN_ON]: true });
  });

  it('switches the dialogue off when the proposal takes an existing voice node\'s speakers away', () => {
    const gemini = {
      name: 'gemini', modality: 'audio', mode: ['tts'],
      params: {
        speakers: { fill: 'panel', type: 'items', default: null, min_items: 2, max_items: 2, replaces: 'voice_id', fields: { speaker: { type: 'text' }, voice: { values: ['Kore', 'Puck'] } } },
        voice_id: { fill: 'remote', remote_source: 'voices', default: 'Kore' },
      },
    };
    const catalog = { image: [], video: [], audio: [gemini], tts: [], three_d: [], total: 1, credit_multiplier: 1 } as unknown as ModelCatalog;
    const pair = [{ speaker: 'Ada', voice: 'Kore' }, { speaker: 'Bo', voice: 'Puck' }];
    const record = { gemini: { voice_id: 'Kore', speakers: pair, [STAND_IN_ON]: true } };
    const voice = seed('audio', { name: 'Voice' });
    canvasSpace.setNodeMode(PID, SID, voice, 'tts', 'gemini', record);
    canvasSpace.setNodeModel(PID, SID, voice, 'tts', 'gemini', record);
    const { result } = renderHook(() => useNodeCreation(PID, SID, catalog));

    land(result.current, proposalOf([{
      existing: voice, role: 'generate', type: 'audio', name: 'Voice', mode: 'tts', model: 'gemini', takesPrompt: true,
      params: { speakers: [] }, prompt: [{ text: 'One voice.' }],
      before: { name: 'Voice', generation: { mode: 'tts', model: 'gemini', params: { speakers: pair } } },
    } as Node]));

    expect(viewOf(voice).paramsByModel?.gemini).toEqual({ voice_id: 'Kore', speakers: [] });
  });

  it('takes a clip of shots back to Single shot when the proposal gives it one prompt', () => {
    const clip = seed('video', { name: 'Clip' });
    canvasSpace.setNodeMode(PID, SID, clip, 't2v', 'paint', { paint: {} });
    canvasSpace.setNodeShots(PID, SID, clip, true);
    const { result } = renderHook(() => useNodeCreation(PID, SID));

    land(result.current, proposalOf([{
      existing: clip, role: 'generate', type: 'video', name: 'Clip', mode: 't2v', model: 'paint', takesPrompt: true,
      prompt: [{ text: 'a hero walks' }],
      before: { name: 'Clip', generation: { mode: 't2v', model: 'paint', params: {}, multiShot: true, promptsByMode: { t2v: '' } } },
    } as Node]));

    expect((viewOf(clip) as { multiShot?: boolean }).multiShot).toBe(false);
  });

  it('writes lyrics wired into a song node that runs nothing into the mode it is on', () => {
    const song = seed('audio', { name: 'Song' });
    canvasSpace.setNodeMode(PID, SID, song, 'tts', 'paint', { paint: {} });
    const { result } = renderHook(() => useNodeCreation(PID, SID));

    const { nodeIds } = land(result.current, proposalOf([
      { existing: song, role: 'generate', type: 'audio', name: 'Song', before: { name: 'Song', generation: { mode: 'tts', model: 'paint', params: {}, lyricsByMode: { tts: '' } } } } as Node,
      { role: 'written', type: 'text', name: 'Verse', prompt: [{ text: 'la la la' }] },
    ], { edges: [{ fromIndex: 1, toIndex: 0, into: PANEL_EDITOR_PARAM }] }));

    const written = canvasSpace.getLyricsFragment(PID, SID, song, 'tts')!.toJSON();
    expect(written).toContain(`sourceNodeId="${nodeIds[1] ?? ''}"`);
    expect(written).toContain('label="Verse"');
  });

  it('replaces the pictures an existing node\'s style slot holds with the ones the proposal fills it with', () => {
    const hero = seedHero();
    canvasSpace.setNodeSlotValue(PID, SID, hero, 'styleImageUrls', [PORTRAIT]);
    const photo = seed('image', { name: 'Photo', content: PHOTO_URL });
    const { result } = renderHook(() => useNodeCreation(PID, SID));

    land(result.current, proposalOf([
      { existing: photo, role: 'source', type: 'image', name: 'Photo' } as Node,
      { existing: hero, role: 'generate', type: 'image', name: 'Hero', mode: 't2i', model: 'paint', takesPrompt: true, fills: { style_images: [0] } } as Node,
    ]));

    expect(viewOf(hero).styleImageUrls).toEqual([PHOTO_URL]);
  });

  it('empties an existing node\'s slot the proposal fills with nothing', () => {
    const hero = seedHero();
    canvasSpace.setNodeSlotValue(PID, SID, hero, 'styleImageUrls', [PORTRAIT]);
    const { result } = renderHook(() => useNodeCreation(PID, SID));

    land(result.current, proposalOf([
      { existing: hero, role: 'generate', type: 'image', name: 'Hero', mode: 't2i', model: 'paint', takesPrompt: true, fills: { style_images: [] } } as Node,
    ]));

    expect(viewOf(hero).styleImageUrls).toBeUndefined();
  });

  it('empties an existing node\'s slot that an edge from a step goes into, as a new node\'s slot starts', () => {
    const hero = seedHero();
    canvasSpace.setNodeSlotValue(PID, SID, hero, 'styleImageUrls', [PORTRAIT]);
    const { result } = renderHook(() => useNodeCreation(PID, SID));

    land(result.current, proposalOf([
      { role: 'generate', type: 'image', name: 'Cat', mode: 't2i', model: 'paint', takesPrompt: true, prompt: [{ text: 'a cat' }] } as Node,
      { existing: hero, role: 'generate', type: 'image', name: 'Hero', mode: 't2i', model: 'paint', takesPrompt: true, rerun: true } as Node,
    ], { edges: [{ fromIndex: 0, toIndex: 1, into: 'style_images' }] }));

    expect(viewOf(hero).styleImageUrls).toBeUndefined();
  });

  it('keeps the params of the model a node was read on when its stored model field is empty', () => {
    const hero = seed('image', { name: 'Hero', mode: 't2i', paramsByModel: { paint: { aspect_ratio: '9:16' } } });
    writePrompt(hero, 't2i', 'a seaside town, morning');
    expect(viewOf(hero).model).toBeUndefined();
    const { result } = renderHook(() => useNodeCreation(PID, SID));

    land(result.current, proposalOf([{
      existing: hero, role: 'generate', type: 'image', name: 'Hero', mode: 't2i', model: 'paint', takesPrompt: true,
      prompt: [{ text: 'a seaside town, night' }],
      before: { name: 'Hero', generation: { mode: 't2i', model: 'paint', params: { aspect_ratio: '9:16' }, prompt: 'a seaside town, morning' } },
    } as Node]));

    expect(viewOf(hero).paramsByModel?.paint).toMatchObject({ aspect_ratio: '9:16' });
  });

  it('renames a node and leaves its settings as they were when only the name is proposed', () => {
    const hero = seedHero();
    const { result } = renderHook(() => useNodeCreation(PID, SID));

    land(result.current, proposalOf([{ existing: hero, role: 'generate', type: 'image', name: 'Poster hero', before: { name: 'Hero' } } as Node]));

    const view = viewOf(hero);
    expect(view.name).toBe('Poster hero');
    expect(view.model).toBe('paint');
    expect(view.paramsByModel).toEqual({ paint: { aspect_ratio: '1:1', quality: 'high' }, other: { aspect_ratio: '4:3' } });
    expect(bodyToPlainText(canvasSpace.getPromptFragment(PID, SID, hero, 't2i')!)).toBe('a seaside town, morning');
  });

  it('replaces a text node\'s body with the proposed words', () => {
    const script = seed('text', { name: 'Script', content: 'Welcome to the launch' });
    const { result } = renderHook(() => useNodeCreation(PID, SID));

    land(result.current, proposalOf([{
      existing: script,
      role: 'written',
      type: 'text',
      name: 'Script',
      prompt: [{ text: 'Welcome to the party' }],
      before: { name: 'Script', text: 'Welcome to the launch' },
    } as Node]));

    expect(canvasSpace.readCanvasGraph(PID, SID).nodes.map((n) => n.id)).toEqual([script]);
    expect(canvasSpace.readTextBodies(PID, SID, [script]).get(script)).toBe('Welcome to the party');
  });
});

describe('a new node using a node already on the canvas (acceptance 7, 8)', () => {
  it('wires and @s the existing node itself, with no copy of it placed', () => {
    const photo = seed('image', { name: 'Portrait', content: PHOTO_URL });
    const { result } = renderHook(() => useNodeCreation(PID, SID));

    const { nodeIds } = land(result.current, proposalOf([
      { existing: photo, role: 'source', type: 'image', name: 'Portrait' } as Node,
      { role: 'generate', type: 'image', name: 'Watercolour', mode: 'i2i', model: 'edit', takesPrompt: true, prompt: [{ text: 'watercolour of ' }, { ref: 0 }] },
    ], { edges: [{ fromIndex: 0, toIndex: 1 }] }));

    const [first, made] = nodeIds;
    expect(first).toBe(photo);
    expect(canvasSpace.readCanvasGraph(PID, SID).nodes.map((n) => n.id).sort()).toEqual([photo, made].sort());
    expect(pairs()).toEqual([`${photo}->${made}`]);
    const written = canvasSpace.getPromptFragment(PID, SID, made!, 'i2i')!.toJSON();
    expect(written).toContain(`sourceNodeId="${photo}"`);
    expect(written).toContain('label="Portrait"');
    expect(viewOf(photo)).toMatchObject({ name: 'Portrait', content: PHOTO_URL });
  });

  it('@s a node the same card renames by the name it ends with, as the card shows it', () => {
    const photo = seed('image', { name: 'Shot A', content: PHOTO_URL });
    const { result } = renderHook(() => useNodeCreation(PID, SID));

    const { nodeIds } = land(result.current, proposalOf([
      { existing: photo, role: 'source', type: 'image', name: 'Hero', before: { name: 'Shot A', content: PHOTO_URL } } as Node,
      { role: 'generate', type: 'image', name: 'Watercolour', mode: 'i2i', model: 'edit', takesPrompt: true, prompt: [{ text: 'close-up of ' }, { ref: 0 }] },
    ], { edges: [{ fromIndex: 0, toIndex: 1 }] }));

    const written = canvasSpace.getPromptFragment(PID, SID, nodeIds[1]!, 'i2i')!.toJSON();
    expect(written).toContain('label="Hero"');
    expect(viewOf(photo).name).toBe('Hero');
  });

  it('wires a material that fills a slot to the node it fills', () => {
    const { result } = renderHook(() => useNodeCreation(PID, SID));

    const { nodeIds } = land(result.current, {
      nodes: [
        {
          role: 'source',
          type: 'image',
          name: 'Your portrait',
          material: PORTRAIT,
          materialMedia: { coverUrl: null, width: 800, height: 600, duration: null, mimeType: 'image/png', size: 10 },
        },
        { role: 'generate', type: 'video', name: 'Talking head', mode: 'talking_head', model: 'a-talker', takesPrompt: false, fills: { image: [0] } },
      ],
      edges: [],
      rationale: '',
    });

    const [portrait, head] = nodeIds;
    expect(viewOf(head!).characterImageUrl).toBe(PORTRAIT);
    expect(pairs()).toEqual([`${portrait}->${head}`]);
  });

  it('fills a slot from an existing node holding material, and wires it', () => {
    const photo = seed('image', { name: 'Portrait', content: PORTRAIT });
    const { result } = renderHook(() => useNodeCreation(PID, SID));

    const { nodeIds } = land(result.current, proposalOf([
      { existing: photo, role: 'source', type: 'image', name: 'Portrait' } as Node,
      { role: 'generate', type: 'video', name: 'Talking head', mode: 'talking_head', model: 'a-talker', takesPrompt: false, fills: { image: [0] } },
    ]));

    const head = nodeIds[1]!;
    expect(viewOf(head).characterImageUrl).toBe(PORTRAIT);
    expect(pairs()).toEqual([`${photo}->${head}`]);
    expect(canvasSpace.readCanvasGraph(PID, SID).nodes).toHaveLength(2);
  });

  it('draws no second edge where the same edge is already proposed', () => {
    const { result } = renderHook(() => useNodeCreation(PID, SID));

    const { nodeIds } = land(result.current, {
      nodes: [
        {
          role: 'source',
          type: 'image',
          name: 'Your portrait',
          material: PORTRAIT,
          materialMedia: { coverUrl: null, width: 800, height: 600, duration: null, mimeType: 'image/png', size: 10 },
        },
        { role: 'generate', type: 'video', name: 'Talking head', mode: 'talking_head', model: 'a-talker', takesPrompt: false, fills: { image: [0] } },
      ],
      edges: [{ fromIndex: 0, toIndex: 1 }],
      rationale: '',
    });

    expect(pairs()).toEqual([`${nodeIds[0]}->${nodeIds[1]}`]);
  });

  it('wires a template\'s material fill to the anchor it lands on, as an Agent proposal is', () => {
    const anchor = seed('video', { name: 'My clip' });
    canvasSpace.setNodeMode(PID, SID, anchor, 'talking_head', 'a-talker', { 'a-talker': {} });
    const { result } = renderHook(() => useNodeCreation(PID, SID));
    const existing = new Map<number, ExistingNode>([
      [1, { nodeId: anchor, mention: { sourceNodeId: anchor, label: 'My clip', kind: 'video' }, paramsByModel: { 'a-talker': {} } }],
    ]);

    const placed = result.current.placeProposalAt({
      nodes: [
        {
          role: 'source',
          type: 'image',
          name: 'Face',
          material: PORTRAIT,
          materialMedia: { coverUrl: null, width: 800, height: 600, duration: null, mimeType: 'image/png', size: 10 },
        },
        { role: 'generate', type: 'video', name: 'Anchor', mode: 'talking_head', model: 'a-talker', takesPrompt: false, fills: { image: [0] } },
      ],
      edges: [],
      rationale: '',
    }, { x: 0, y: 0 }, [], existing, [0, 1]);
    if ('ok' in placed) throw new Error('refused');

    expect(viewOf(anchor).characterImageUrl).toBe(PORTRAIT);
    expect(pairs()).toEqual([`${placed.nodeIds[0]}->${anchor}`]);
  });
});

describe('removing nodes and edges (acceptance 6)', () => {
  it('removes a node with every edge it has, and reports the material it held as deleted', () => {
    const report = vi.spyOn(assetsApi, 'reportDeleted').mockResolvedValue(undefined);
    const before = seed('image', { name: 'Sketch', content: 'https://ours.example/image/sketch.png' });
    const gone = seed('image', { name: 'Alt layout', content: PHOTO_URL });
    const after = seed('image', { name: 'Alt colour' });
    wire(before, gone);
    wire(gone, after);
    const { result } = renderHook(() => useNodeCreation(PID, SID));

    land(result.current, proposalOf([
      { existing: gone, role: 'source', type: 'image', name: 'Alt layout', remove: true, before: { name: 'Alt layout', content: PHOTO_URL } } as Node,
    ]));

    expect(canvasSpace.readCanvasGraph(PID, SID).nodes.map((n) => n.id).sort()).toEqual([before, after].sort());
    expect(pairs()).toEqual([]);
    expect(report).toHaveBeenCalledTimes(1);
    expect(report).toHaveBeenCalledWith({ projectId: PID, entries: [{ fileUrl: PHOTO_URL, kind: 'image', nodeId: gone, spaceId: SID }] });
  });

  it('removes the edges it lists and leaves both their nodes', () => {
    const sketch = seed('image', { name: 'Sketch', content: PHOTO_URL });
    const alt = seed('image', { name: 'Alt layout' });
    const kept = seed('image', { name: 'Main layout' });
    wire(sketch, alt);
    wire(sketch, kept);
    const { result } = renderHook(() => useNodeCreation(PID, SID));

    land(result.current, proposalOf([
      { existing: sketch, role: 'source', type: 'image', name: 'Sketch' } as Node,
      { existing: alt, role: 'generate', type: 'image', name: 'Alt layout' } as Node,
    ], { removeEdges: [{ fromIndex: 0, toIndex: 1 }] }));

    expect(canvasSpace.readCanvasGraph(PID, SID).nodes).toHaveLength(3);
    expect(pairs()).toEqual([`${sketch}->${kept}`]);
  });

  it('takes an edge to remove that is already gone as done', () => {
    const sketch = seed('image', { name: 'Sketch', content: PHOTO_URL });
    const alt = seed('image', { name: 'Alt layout' });
    const { result } = renderHook(() => useNodeCreation(PID, SID));

    expect(() => land(result.current, proposalOf([
      { existing: sketch, role: 'source', type: 'image', name: 'Sketch' } as Node,
      { existing: alt, role: 'generate', type: 'image', name: 'Alt layout' } as Node,
    ], { removeEdges: [{ fromIndex: 0, toIndex: 1 }] }))).not.toThrow();
    expect(canvasSpace.readCanvasGraph(PID, SID).nodes).toHaveLength(2);
  });
});

describe('one press, one undo (acceptance 4)', () => {
  it('takes back the changes, the new node, its edge and the removed node and edges with one undo', () => {
    vi.spyOn(assetsApi, 'reportDeleted').mockResolvedValue(undefined);
    const hero = seedHero();
    const sketch = seed('image', { name: 'Sketch', content: PHOTO_URL });
    const alt = seed('image', { name: 'Alt layout', content: 'https://ours.example/image/alt.png' });
    wire(sketch, alt);
    wire(sketch, hero);
    const doc = getDoc(docName.canvasSpace(PID, SID));
    /**
     * Everything the press could change, comparable.
     * @returns The canvas as plain data.
     */
    const state = (): unknown => {
      const graph = canvasSpace.readCanvasGraph(PID, SID);
      return {
        nodes: [...graph.nodes].sort((a, b) => (a.id < b.id ? -1 : 1)),
        edges: graph.edges.map((e) => `${e.source}->${e.target}`).sort(),
        prompt: bodyToPlainText(canvasSpace.getPromptFragment(PID, SID, hero, 't2i')!),
      };
    };
    const start = state();
    const undo = canvasSpace.createCanvasUndoManager(doc);
    const { result } = renderHook(() => useNodeCreation(PID, SID));

    land(result.current, proposalOf([
      {
        existing: hero,
        role: 'generate',
        type: 'image',
        name: 'Hero night',
        mode: 't2i',
        model: 'paint',
        takesPrompt: true,
        params: { aspect_ratio: '16:9' },
        prompt: [{ text: 'a seaside town, night' }],
        before: { name: 'Hero', generation: { mode: 't2i', model: 'paint', params: {}, prompt: 'a seaside town, morning' } },
      } as Node,
      { existing: sketch, role: 'source', type: 'image', name: 'Sketch' } as Node,
      { existing: alt, role: 'source', type: 'image', name: 'Alt layout', remove: true, before: { name: 'Alt layout', content: 'https://ours.example/image/alt.png' } } as Node,
      { role: 'generate', type: 'image', name: 'Variant', mode: 'i2i', model: 'edit', takesPrompt: true, prompt: [{ text: 'a variant of ' }, { ref: 0 }] },
    ], { edges: [{ fromIndex: 0, toIndex: 3 }], removeEdges: [{ fromIndex: 1, toIndex: 0 }] }));
    // What the press did: the four nodes it names are three after it (Alt layout goes, Variant comes), Hero is
    // renamed in place, and of the old edges none is left.
    const pressed = canvasSpace.readCanvasGraph(PID, SID);
    expect(pressed.nodes).toHaveLength(3);
    expect(viewOf(hero).name).toBe('Hero night');
    expect(pressed.nodes.some((n) => n.id === alt)).toBe(false);
    expect(pairs().filter((pair) => pair.startsWith(`${sketch}->`))).toEqual([]);
    expect(undo.undoStack).toHaveLength(1);

    undo.undo();

    expect(state()).toEqual(start);
  });
});
