// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The check a proposal that changes nodes already on the canvas runs at the
 * press (inner#2039 design 5.5, acceptance 3).
 *
 * Every existing node must still be there with the type it was read as. A
 * node the proposal changes, reruns or removes must not be locked; a node it
 * removes must not have a task in flight. Every field its `before` lists must
 * still read, through `nodeFieldsOf`, the value the Agent read. A node the
 * proposal only refers to is never held up by its lock, and an edge to remove
 * that is already gone is already done. Anything else is a conflict naming
 * the node and the reason, and the check writes nothing.
 */

import { beforeEach, describe, expect, it } from 'vitest';
import { renderHook } from '@testing-library/react';
import fc from 'fast-check';
import * as Y from 'yjs';
import type { CanvasProposal, ModelCatalog, ModelEntry } from '@breatic/shared';

import * as canvasSpace from '@web/data/yjs/canvas-space';
import { _resetForTests, docName, getDoc } from '@web/data/yjs/manager';
import { setStoryboardShots } from '@web/data/yjs/node-storyboard';
import { snapshotOfPick } from '@web/spaces/canvas/attach-nodes';
import { nodeFieldsOf } from '@web/spaces/canvas/canvas-node-fields';
import { editConflicts } from '@web/spaces/canvas/edit-conflicts';
import { createEmptyNode, type CreatableNodeType } from '@web/spaces/canvas/node-factory';
import { useNodeCreation } from '@web/spaces/canvas/use-node-creation';
import { useCurrentUserStore } from '@web/stores/current-user';

/**
 * A picture model in text to image.
 * @param name - Its id.
 * @param ratios - The ratios it offers, the first its default.
 * @returns The entry.
 */
function picture(name: string, ratios: string[]): ModelEntry {
  return {
    name,
    display_name: name,
    modality: 'image',
    mode: ['t2i'],
    description: '',
    guide: '',
    tier: 'optional',
    generation_time: 10,
    takes_prompt: true,
    params: { aspect_ratio: { description: '', values: ratios, default: ratios[0] } },
    availability: { upstreams: [{ upstream: 'wavespeed', weight: 1, configured: false, envVar: 'WAVESPEED_API_KEY' }] },
    pricing_rules: undefined,
  } as ModelEntry;
}

/** A speech model whose two speakers stand in for its voice (inner#1825). */
const GEMINI = {
  name: 'gemini',
  display_name: 'gemini',
  modality: 'audio',
  mode: ['tts'],
  description: '',
  guide: '',
  tier: 'optional',
  generation_time: 10,
  takes_prompt: true,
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
    voice_id: { description: '', default: null, remote_source: 'voices' },
  },
  availability: { upstreams: [{ upstream: 'wavespeed', weight: 1, configured: false, envVar: 'WAVESPEED_API_KEY' }] },
  pricing_rules: undefined,
} as unknown as ModelEntry;

/** A clip model taking shots in text to video. */
const KLING = {
  ...GEMINI,
  name: 'kling',
  display_name: 'kling',
  modality: 'video',
  mode: ['t2v'],
  params: {
    duration: { description: '', default: 5, values: [3, 5], fill: 'panel' },
    shots: {
      description: '',
      default: null,
      type: 'items',
      modes: ['t2v'],
      into_prompt: 'Shot {n} [{start}-{end}s]: {prompt}',
      fill: 'storyboard',
      fields: { prompt: { type: 'text' }, duration: { values: [1, 2, 3, 4, 5] } },
    },
  },
} as unknown as ModelEntry;

const CATALOG = {
  image: [picture('paint', ['1:1', '16:9']), picture('paint2', ['1:1', '4:3'])],
  video: [KLING], audio: [GEMINI], tts: [], three_d: [], total: 4, credit_multiplier: 1,
} as unknown as ModelCatalog;

const PHOTO_URL = 'https://ours.example/image/photo.png';
const PROMPT = 'a seaside town, morning';

/** A proposal node, with the fields this change adds to it. */
type Node = CanvasProposal['nodes'][number];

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
 * Write a prompt's words, replacing what it held.
 * @param id - The node.
 * @param words - The words.
 */
function writePrompt(id: string, words: string): void {
  const fragment = canvasSpace.getPromptFragment(PID, SID, id, 't2i');
  if (!fragment) throw new Error('no prompt fragment');
  const block = new Y.XmlElement('paragraph');
  block.insert(0, [new Y.XmlText(words)]);
  fragment.doc!.transact(() => {
    fragment.delete(0, fragment.length);
    fragment.insert(0, [block]);
  });
}

/**
 * Write a prompt that ends on a chip of a node wired into it, replacing what it held.
 * @param id - The node.
 * @param source - The node its chip refers to.
 * @param label - The name stored on the chip.
 * @returns The chip.
 */
function writeChip(id: string, source: string, label: string): Y.XmlElement {
  const fragment = canvasSpace.getPromptFragment(PID, SID, id, 't2i');
  if (!fragment) throw new Error('no prompt fragment');
  canvasSpace.addEdge(PID, SID, { id: `${source}->${id}`, source, target: id });
  const chip = new Y.XmlElement('referenceMention');
  chip.setAttribute('sourceNodeId', source);
  chip.setAttribute('label', label);
  chip.setAttribute('kind', 'image');
  const block = new Y.XmlElement('paragraph');
  block.insert(0, [new Y.XmlText('like '), chip]);
  fragment.doc!.transact(() => {
    fragment.delete(0, fragment.length);
    fragment.insert(0, [block]);
  });
  return chip;
}

/**
 * The picture generation the Agent read: `Hero` on `paint`, square, asking for two results.
 * @returns Its id.
 */
function seedHero(): string {
  const id = seed('image', { name: 'Hero' });
  canvasSpace.setNodeMode(PID, SID, id, 't2i', 'paint', { paint: { aspect_ratio: '1:1' } });
  canvasSpace.setNodeModel(PID, SID, id, 't2i', 'paint', { paint: { aspect_ratio: '1:1' } });
  canvasSpace.setNodeOutputCount(PID, SID, id, 2);
  writePrompt(id, PROMPT);
  return id;
}

/**
 * The canvas as the check reads it now.
 * @returns The graph and the readers a pick takes.
 */
function canvasNow(): Parameters<typeof editConflicts>[1] {
  const doc = getDoc(docName.canvasSpace(PID, SID));
  return {
    graph: canvasSpace.readCanvasGraph(PID, SID),
    readers: { dataOf: (id) => canvasSpace.nodeDataMap(doc, id), catalog: CATALOG, firstVoiceOf: () => undefined },
    busy: new Set(),
    recording: null,
  };
}

/**
 * A proposal on this canvas.
 * @param nodes - Its nodes.
 * @param extra - Its edges and the edges it removes.
 * @returns The proposal.
 */
function proposalOf(nodes: Node[], extra: Partial<CanvasProposal> = {}): CanvasProposal {
  return { nodes, edges: [], rationale: '', spaceId: SID, spaceName: 'Poster', ...extra } as CanvasProposal;
}

/**
 * A node as the Agent's read records it now, as a proposal on it carries it.
 * @param id - The node.
 * @returns Its fields.
 */
function readOf(id: string): NonNullable<Node['before']> {
  const { graph, readers } = canvasNow();
  const entry = snapshotOfPick(graph, [id], readers)?.nodes.find((one) => one.id === id);
  if (!entry) throw new Error(`no snapshot entry for ${id}`);
  const { id: _id, type: _type, locked: _locked, ...fields } = nodeFieldsOf(entry);
  return fields;
}

/**
 * A proposal node changing `Hero`'s prompt, carrying Hero as read now.
 * @param id - The node.
 * @returns The node.
 */
function promptChange(id: string): Node {
  return { existing: id, role: 'generate', type: 'image', name: 'Hero', prompt: [{ text: 'a seaside town, night' }], before: readOf(id) } as Node;
}

beforeEach(() => {
  _resetForTests();
  space += 1;
  PID = `p-conf-${String(space)}`;
  SID = `s-conf-${String(space)}`;
  getDoc(docName.canvasSpace(PID, SID));
});

describe('editConflicts (inner#2039 design 5.5)', () => {
  it('finds nothing when every node is as the Agent read it', () => {
    const hero = seedHero();

    expect(editConflicts(proposalOf([promptChange(hero)]), canvasNow())).toEqual([]);
  });

  it('names a node that was deleted since', () => {
    const hero = seedHero();
    const proposal = proposalOf([promptChange(hero)]);
    canvasSpace.removeElements(PID, SID, [hero], []);

    expect(editConflicts(proposal, canvasNow())).toEqual([{ nodeId: hero, name: 'Hero', reason: 'gone' }]);
  });

  it('names a node whose id now holds another type', () => {
    const clip = seed('video', { name: 'Hero' });

    expect(editConflicts(proposalOf([promptChange(clip)]), canvasNow())).toEqual([{ nodeId: clip, name: 'Hero', reason: 'type' }]);
  });

  it('names a locked node the proposal changes', () => {
    const hero = seedHero();
    canvasSpace.setNodeLocked(PID, SID, hero, true);

    expect(editConflicts(proposalOf([promptChange(hero)]), canvasNow())).toEqual([{ nodeId: hero, name: 'Hero', reason: 'locked' }]);
  });

  it('names a locked node the proposal reruns', () => {
    const hero = seedHero();
    canvasSpace.setNodeLocked(PID, SID, hero, true);
    const rerun = { existing: hero, role: 'generate', type: 'image', name: 'Hero', rerun: true, before: readOf(hero) } as Node;

    expect(editConflicts(proposalOf([rerun]), canvasNow())).toEqual([{ nodeId: hero, name: 'Hero', reason: 'locked' }]);
  });

  it('names a locked node the proposal removes', () => {
    const photo = seed('image', { name: 'Photo', content: PHOTO_URL });
    canvasSpace.setNodeLocked(PID, SID, photo, true);
    const remove = { existing: photo, role: 'source', type: 'image', name: 'Photo', remove: true, before: { name: 'Photo', content: PHOTO_URL } } as Node;

    expect(editConflicts(proposalOf([remove]), canvasNow())).toEqual([{ nodeId: photo, name: 'Photo', reason: 'locked' }]);
  });

  it('lets a locked node the proposal only refers to through', () => {
    const photo = seed('image', { name: 'Photo', content: PHOTO_URL });
    canvasSpace.setNodeLocked(PID, SID, photo, true);
    const referred = { existing: photo, role: 'source', type: 'image', name: 'Photo' } as Node;
    const fresh = { role: 'generate', type: 'image', name: 'Watercolour', mode: 't2i', model: 'paint', takesPrompt: true, prompt: [{ text: 'watercolour of ' }, { ref: 0 }] } as Node;

    expect(editConflicts(proposalOf([referred, fresh], { edges: [{ fromIndex: 0, toIndex: 1 }] }), canvasNow())).toEqual([]);
  });

  it('names a node whose prompt changed since it was read', () => {
    const hero = seedHero();
    const proposal = proposalOf([promptChange(hero)]);
    writePrompt(hero, 'a seaside town, at dusk');

    expect(editConflicts(proposal, canvasNow())).toEqual([{ nodeId: hero, name: 'Hero', reason: 'changed' }]);
  });

  it('names a node whose prompt was empty when read and holds words now', () => {
    const blank = seed('image', { name: 'Blank' });
    canvasSpace.setNodeMode(PID, SID, blank, 't2i', 'paint', { paint: { aspect_ratio: '1:1' } });
    canvasSpace.setNodeModel(PID, SID, blank, 't2i', 'paint', { paint: { aspect_ratio: '1:1' } });
    const proposal = proposalOf([{ existing: blank, role: 'generate', type: 'image', name: 'Blank', outputCount: 2, before: readOf(blank) } as Node]);
    expect(editConflicts(proposal, canvasNow())).toEqual([]);

    writePrompt(blank, 'typed by someone');
    expect(editConflicts(proposal, canvasNow())).toEqual([{ nodeId: blank, name: 'Blank', reason: 'changed' }]);
  });

  it('names a node changed since it was read in a field the proposal does not touch, as a conditional write does', () => {
    const hero = seedHero();
    const proposal = proposalOf([promptChange(hero)]);
    canvasSpace.setNodeOutputCount(PID, SID, hero, 4);

    expect(editConflicts(proposal, canvasNow())).toEqual([{ nodeId: hero, name: 'Hero', reason: 'changed' }]);
  });

  it('names a node whose words of another mode changed since it was read', () => {
    const hero = seedHero();
    const proposal = proposalOf([promptChange(hero)]);
    const other = canvasSpace.getPromptFragment(PID, SID, hero, 'i2i');
    if (!other) throw new Error('no i2i fragment');
    const block = new Y.XmlElement('paragraph');
    block.insert(0, [new Y.XmlText('keep the red roof')]);
    other.doc!.transact(() => other.insert(0, [block]));

    expect(editConflicts(proposal, canvasNow())).toEqual([{ nodeId: hero, name: 'Hero', reason: 'changed' }]);
  });

  it('names a node whose slot was empty when read and holds a pick now', () => {
    const hero = seedHero();
    const proposal = proposalOf([promptChange(hero)]);
    canvasSpace.setNodeSlotValue(PID, SID, hero, 'styleImageUrls', [PHOTO_URL]);

    expect(editConflicts(proposal, canvasNow())).toEqual([{ nodeId: hero, name: 'Hero', reason: 'changed' }]);
  });

  it('names a clip switched off Multi-shot since it was read', () => {
    const clip = seed('video', { name: 'Clip' });
    canvasSpace.setNodeMode(PID, SID, clip, 't2v', 'kling', { kling: { duration: 5 } });
    canvasSpace.setNodeModel(PID, SID, clip, 't2v', 'kling', { kling: { duration: 5 } });
    canvasSpace.setNodeShots(PID, SID, clip, true);
    setStoryboardShots(PID, SID, clip, [3]);
    const proposal = proposalOf([{ existing: clip, role: 'generate', type: 'video', name: 'Clip', prompt: [{ text: 'a dog runs' }], before: readOf(clip) } as Node]);
    expect(editConflicts(proposal, canvasNow())).toEqual([]);

    canvasSpace.setNodeShots(PID, SID, clip, false);
    expect(editConflicts(proposal, canvasNow())).toEqual([{ nodeId: clip, name: 'Clip', reason: 'changed' }]);
  });

  it('says a node was switched to another model since it was read', () => {
    const hero = seedHero();
    const proposal = proposalOf([promptChange(hero)]);
    canvasSpace.setNodeModel(PID, SID, hero, 't2i', 'paint2', { paint: { aspect_ratio: '1:1' }, paint2: { aspect_ratio: '1:1' } });

    expect(editConflicts(proposal, canvasNow())).toEqual([{ nodeId: hero, name: 'Hero', reason: 'model' }]);
  });

  it('lets a node through when a panel opening only refreshed its chip to the name its source has now', () => {
    const photo = seed('image', { name: 'Cover', content: PHOTO_URL });
    const hero = seedHero();
    const chip = writeChip(hero, photo, 'Cover');
    canvasSpace.setNodeName(PID, SID, photo, 'Front cover');
    const proposal = proposalOf([promptChange(hero)]);
    // What the panel does to the chip when it opens.
    chip.doc!.transact(() => chip.setAttribute('label', 'Front cover'));

    expect(editConflicts(proposal, canvasNow())).toEqual([]);
  });

  it('lets a node through when only the source of its chip was renamed since the read, and stops the source itself', () => {
    const photo = seed('image', { name: 'Cover', content: PHOTO_URL });
    const hero = seedHero();
    const chip = writeChip(hero, photo, 'Cover');
    const onHero = proposalOf([promptChange(hero)]);
    const onPhoto = proposalOf([{ existing: photo, role: 'source', type: 'image', name: 'Cover', remove: true, before: readOf(photo) } as Node]);
    canvasSpace.setNodeName(PID, SID, photo, 'Front cover');

    expect(editConflicts(onHero, canvasNow())).toEqual([]);
    // Its panel opening writes the new name onto the chip.
    chip.doc!.transact(() => chip.setAttribute('label', 'Front cover'));
    expect(editConflicts(onHero, canvasNow())).toEqual([]);
    expect(editConflicts(onPhoto, canvasNow())).toEqual([{ nodeId: photo, name: 'Cover', reason: 'changed' }]);
  });

  it('lands two cards of one read, the first renaming the node the second\'s prompt names', () => {
    useCurrentUserStore.getState().setUser({ id: 'u-9', name: 'Ada', email: 'ada@example.com', personalStudio: null, membershipTier: 'base' });
    const photo = seed('image', { name: 'Cover', content: PHOTO_URL });
    const hero = seedHero();
    writeChip(hero, photo, 'Cover');
    const rename = proposalOf([{ existing: photo, role: 'source', type: 'image', name: 'Front cover', before: readOf(photo) } as Node]);
    const rewrite = proposalOf([promptChange(hero)]);
    const { result } = renderHook(() => useNodeCreation(PID, SID));

    expect(editConflicts(rename, canvasNow())).toEqual([]);
    expect(result.current.placeProposalAt(rename, { x: 0, y: 0 }, [], undefined, undefined, false)).toMatchObject({ nodeIds: [photo] });
    expect(readOf(photo).name).toBe('Front cover');
    expect(editConflicts(rewrite, canvasNow())).toEqual([]);
  });

  it('names a node whose chip was moved to another node of the same name', () => {
    const photo = seed('image', { name: 'Cover', content: PHOTO_URL });
    const twin = seed('image', { name: 'Cover', content: PHOTO_URL });
    const hero = seedHero();
    writeChip(hero, photo, 'Cover');
    const proposal = proposalOf([promptChange(hero)]);
    writeChip(hero, twin, 'Cover');

    expect(editConflicts(proposal, canvasNow())).toEqual([{ nodeId: hero, name: 'Hero', reason: 'changed' }]);
  });

  it('lets a node through when only another node changed since the read', () => {
    const hero = seedHero();
    const other = seed('image', { name: 'Other', content: PHOTO_URL });
    const proposal = proposalOf([promptChange(hero)]);
    canvasSpace.setNodeName(PID, SID, other, 'Other (edited)');

    expect(editConflicts(proposal, canvasNow())).toEqual([]);
  });

  it('names a node to rerun whose settings changed since it was read', () => {
    const hero = seedHero();
    const rerun = { existing: hero, role: 'generate', type: 'image', name: 'Hero', rerun: true, before: readOf(hero) } as Node;
    canvasSpace.setNodeModel(PID, SID, hero, 't2i', 'paint', { paint: { aspect_ratio: '16:9' } });

    expect(editConflicts(proposalOf([rerun]), canvasNow())).toEqual([{ nodeId: hero, name: 'Hero', reason: 'changed' }]);
  });

  it('reads a record stored back with its keys in another order as the same record', () => {
    const pair = [{ speaker: 'Ava', voice: 'Kore' }, { speaker: 'Leo', voice: 'Puck' }];
    const talk = seed('audio', { name: 'Dialogue' });
    canvasSpace.setNodeMode(PID, SID, talk, 'tts', 'gemini', { gemini: { speakers: pair, _stand_in_on: true } });
    canvasSpace.setNodeModel(PID, SID, talk, 'tts', 'gemini', { gemini: { speakers: pair, _stand_in_on: true } });
    const fragment = canvasSpace.getPromptFragment(PID, SID, talk, 'tts');
    if (!fragment) throw new Error('no prompt fragment');
    const block = new Y.XmlElement('paragraph');
    block.setAttribute('speaker', 1 as unknown as string);
    block.insert(0, [new Y.XmlText('Hi.')]);
    fragment.doc!.transact(() => fragment.insert(0, [block]));
    /**
     * A value with every object's keys reversed, as a jsonb column may hand it back.
     * @param value - The value.
     * @returns The same value, keys reordered.
     */
    const reordered = (value: unknown): unknown =>
      Array.isArray(value)
        ? value.map(reordered)
        : value !== null && typeof value === 'object'
          ? Object.fromEntries(Object.entries(value).reverse().map(([key, held]) => [key, reordered(held)]))
          : value;
    const rerun = { existing: talk, role: 'generate', type: 'audio', name: 'Dialogue', rerun: true, before: reordered(readOf(talk)) } as Node;

    expect(editConflicts(proposalOf([rerun]), canvasNow())).toEqual([]);
  });

  it('names a node to remove that changed since it was read', () => {
    const photo = seed('image', { name: 'Photo', content: PHOTO_URL });
    const remove = { existing: photo, role: 'source', type: 'image', name: 'Photo', remove: true, before: readOf(photo) } as Node;
    canvasSpace.setNodeName(PID, SID, photo, 'Photo (final)');

    expect(editConflicts(proposalOf([remove]), canvasNow())).toEqual([{ nodeId: photo, name: 'Photo', reason: 'changed' }]);
  });

  it('names a node to remove that was empty when read and holds material now', () => {
    const empty = seed('image', { name: 'Ref' });
    const remove = { existing: empty, role: 'source', type: 'image', name: 'Ref', remove: true, before: readOf(empty) } as Node;
    const doc = getDoc(docName.canvasSpace(PID, SID));
    doc.transact(() => canvasSpace.nodeDataMap(doc, empty)?.set('content', PHOTO_URL));

    expect(editConflicts(proposalOf([remove]), canvasNow())).toEqual([{ nodeId: empty, name: 'Ref', reason: 'changed' }]);
  });

  it('names a node to remove that has a task in flight', () => {
    const photo = seed('image', { name: 'Photo', content: PHOTO_URL, taskCounts: { running: 1, failed: 0 } });
    const remove = { existing: photo, role: 'source', type: 'image', name: 'Photo', remove: true, before: readOf(photo) } as Node;

    expect(editConflicts(proposalOf([remove]), canvasNow())).toEqual([{ nodeId: photo, name: 'Photo', reason: 'running' }]);
  });

  it('names a node to remove that this browser is still working on, and one recorded into (inner#1697)', () => {
    const photo = seed('image', { name: 'Photo', content: PHOTO_URL });
    const voice = seed('audio', { name: 'Voice' });
    const removal = (id: string, type: string, name: string): Node => ({ existing: id, role: 'source', type, name, remove: true, before: readOf(id) }) as Node;
    const proposal = proposalOf([removal(photo, 'image', 'Photo'), removal(voice, 'audio', 'Voice')]);

    expect(editConflicts(proposal, canvasNow())).toEqual([]);
    // A recording registers its node as worked on too.
    expect(editConflicts(proposal, { ...canvasNow(), busy: new Set([photo, voice]), recording: voice })).toEqual([
      { nodeId: photo, name: 'Photo', reason: 'running' },
      { nodeId: voice, name: 'Voice', reason: 'recording' },
    ]);
  });

  it('lets a node this browser is still working on be changed', () => {
    const hero = seedHero();

    expect(editConflicts(proposalOf([promptChange(hero)]), { ...canvasNow(), busy: new Set([hero]), recording: hero })).toEqual([]);
  });

  it('lets a node with a task in flight be changed, as an edit during a task is', () => {
    const hero = seedHero();
    const doc = getDoc(docName.canvasSpace(PID, SID));
    // A task in flight is what the node's counts say; the view derives `handling` from them.
    doc.transact(() => canvasSpace.nodeDataMap(doc, hero)?.set('taskCounts', { running: 1, failed: 0 }));

    expect(editConflicts(proposalOf([promptChange(hero)]), canvasNow())).toEqual([]);
  });

  it('takes an edge to remove that is already gone as done', () => {
    const left = seed('image', { name: 'Sketch', content: PHOTO_URL });
    const right = seed('image', { name: 'Alt layout', content: PHOTO_URL });
    const nodes = [
      { existing: left, role: 'source', type: 'image', name: 'Sketch' },
      { existing: right, role: 'source', type: 'image', name: 'Alt layout' },
    ] as Node[];

    expect(editConflicts(proposalOf(nodes, { removeEdges: [{ fromIndex: 0, toIndex: 1 }] } as Partial<CanvasProposal>), canvasNow())).toEqual([]);
  });

  it('names every node that conflicts, once each', () => {
    const hero = seedHero();
    const photo = seed('image', { name: 'Photo', content: PHOTO_URL, taskCounts: { running: 1, failed: 0 } });
    const proposal = proposalOf([
      promptChange(hero),
      { existing: photo, role: 'source', type: 'image', name: 'Photo', remove: true, before: readOf(photo) } as Node,
    ]);
    canvasSpace.removeElements(PID, SID, [hero], []);

    expect(editConflicts(proposal, canvasNow())).toEqual([
      { nodeId: hero, name: 'Hero', reason: 'gone' },
      { nodeId: photo, name: 'Photo', reason: 'running' },
    ]);
  });

  it('writes nothing to the canvas', () => {
    const hero = seedHero();
    canvasSpace.setNodeLocked(PID, SID, hero, true);
    const doc = getDoc(docName.canvasSpace(PID, SID));
    const before = Y.encodeStateVector(doc);

    const conflicts = editConflicts(proposalOf([promptChange(hero)]), canvasNow());

    expect(conflicts).toHaveLength(1);
    expect(Y.encodeStateVector(doc)).toEqual(before);
  });
});

describe('editConflicts against random edits (inner#2039 design 8, acceptance 3)', () => {
  /** A field of the picture a collaborator could change after the read. */
  type Field = 'name' | 'prompt' | 'params' | 'outputCount' | 'model';
  const FIELDS: readonly Field[] = ['name', 'prompt', 'params', 'outputCount', 'model'];

  /**
   * Make one edit a collaborator could make to the picture.
   * @param id - The picture.
   * @param edit - Which field to change.
   */
  function apply(id: string, edit: Field): void {
    if (edit === 'name') canvasSpace.setNodeName(PID, SID, id, 'Hero (edited)');
    if (edit === 'prompt') writePrompt(id, 'a seaside town, at dusk');
    if (edit === 'params') canvasSpace.setNodeModel(PID, SID, id, 't2i', 'paint', { paint: { aspect_ratio: '16:9' } });
    if (edit === 'outputCount') canvasSpace.setNodeOutputCount(PID, SID, id, 4);
    if (edit === 'model') canvasSpace.setNodeModel(PID, SID, id, 't2i', 'paint2', { paint: { aspect_ratio: '1:1' }, paint2: { aspect_ratio: '4:3' } });
  }

  it('finds a conflict exactly when a node the proposal acts on changed in any field since the read', () => {
    fc.assert(
      fc.property(fc.boolean(), fc.subarray([...FIELDS]), (acts, edits) => {
        _resetForTests();
        space += 1;
        PID = `p-prop-${String(space)}`;
        SID = `s-prop-${String(space)}`;
        getDoc(docName.canvasSpace(PID, SID));
        const hero = seedHero();
        const node = acts ? promptChange(hero) : ({ existing: hero, role: 'source', type: 'image', name: 'Hero' } as Node);
        const proposal = proposalOf([node]);
        for (const edit of edits) apply(hero, edit);

        const conflicts = editConflicts(proposal, canvasNow());
        expect(conflicts.length > 0).toBe(acts && edits.length > 0);
        if (conflicts.length > 0) expect(conflicts.map((one) => one.nodeId)).toEqual([hero]);
      }),
      { numRuns: 80 },
    );
  });
});
