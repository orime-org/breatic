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
import fc from 'fast-check';
import * as Y from 'yjs';
import type { CanvasProposal, ModelCatalog, ModelEntry } from '@breatic/shared';

import * as canvasSpace from '@web/data/yjs/canvas-space';
import { _resetForTests, docName, getDoc } from '@web/data/yjs/manager';
import { setStoryboardShots } from '@web/data/yjs/node-storyboard';
import { editConflicts } from '@web/spaces/canvas/edit-conflicts';
import { createEmptyNode, type CreatableNodeType } from '@web/spaces/canvas/node-factory';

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

/** The generation fields of the picture as the Agent read them. */
const READ_GENERATION = { mode: 't2i', model: 'paint', params: { aspect_ratio: '1:1' }, prompt: PROMPT, outputCount: 2 };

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
 * A proposal node changing `Hero`'s prompt, read with the prompt it had.
 * @param id - The node.
 * @returns The node.
 */
function promptChange(id: string): Node {
  return {
    existing: id,
    role: 'generate',
    type: 'image',
    name: 'Hero',
    prompt: [{ text: 'a seaside town, night' }],
    before: { generation: { mode: 't2i', model: 'paint', promptsByMode: { t2i: PROMPT } } },
  } as Node;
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
    const rerun = { existing: hero, role: 'generate', type: 'image', name: 'Hero', rerun: true, before: { generation: READ_GENERATION } } as Node;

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
    const proposal = proposalOf([{
      existing: blank, role: 'generate', type: 'image', name: 'Blank', prompt: [{ text: 'a cat' }], outputCount: 2,
      before: { generation: { mode: 't2i', model: 'paint', promptsByMode: { t2i: '' }, outputCount: null } },
    } as Node]);
    expect(editConflicts(proposal, canvasNow())).toEqual([]);

    writePrompt(blank, 'typed by someone');
    expect(editConflicts(proposal, canvasNow())).toEqual([{ nodeId: blank, name: 'Blank', reason: 'changed' }]);
  });

  it('names a node whose count was unset when read and is set now', () => {
    const blank = seed('image', { name: 'Blank' });
    canvasSpace.setNodeMode(PID, SID, blank, 't2i', 'paint', { paint: { aspect_ratio: '1:1' } });
    canvasSpace.setNodeModel(PID, SID, blank, 't2i', 'paint', { paint: { aspect_ratio: '1:1' } });
    const proposal = proposalOf([{
      existing: blank, role: 'generate', type: 'image', name: 'Blank', outputCount: 2,
      before: { generation: { mode: 't2i', model: 'paint', outputCount: null } },
    } as Node]);
    canvasSpace.setNodeOutputCount(PID, SID, blank, 4);
    expect(editConflicts(proposal, canvasNow())).toEqual([{ nodeId: blank, name: 'Blank', reason: 'changed' }]);
  });

  it('checks the words of the mode a proposal switches to', () => {
    const hero = seedHero();
    const other = canvasSpace.getPromptFragment(PID, SID, hero, 'i2i');
    if (!other) throw new Error('no i2i fragment');
    const proposal = proposalOf([{
      existing: hero, role: 'generate', type: 'image', name: 'Hero', mode: 'i2i', prompt: [{ text: 'night' }],
      before: { generation: { mode: 't2i', model: 'paint', promptsByMode: { i2i: '' } } },
    } as Node]);
    expect(editConflicts(proposal, canvasNow())).toEqual([]);

    const block = new Y.XmlElement('paragraph');
    block.insert(0, [new Y.XmlText('keep the red roof')]);
    other.doc!.transact(() => other.insert(0, [block]));
    expect(editConflicts(proposal, canvasNow())).toEqual([{ nodeId: hero, name: 'Hero', reason: 'changed' }]);
  });

  it('names a node whose slot a fill replaces when someone picked into the slot since it was read', () => {
    const hero = seedHero();
    const proposal = proposalOf([{
      existing: hero, role: 'generate', type: 'image', name: 'Hero', fills: { style_images: [1] },
      before: { generation: { mode: 't2i', model: 'paint', slots: { style_images: null } } },
    } as Node]);
    expect(editConflicts(proposal, canvasNow())).toEqual([]);

    canvasSpace.setNodeSlotValue(PID, SID, hero, 'styleImageUrls', [PHOTO_URL]);
    expect(editConflicts(proposal, canvasNow())).toEqual([{ nodeId: hero, name: 'Hero', reason: 'changed' }]);
  });

  it('names a clip one prompt is sent to when it was switched off Multi-shot since it was read', () => {
    const clip = seed('video', { name: 'Clip' });
    canvasSpace.setNodeMode(PID, SID, clip, 't2v', 'kling', { kling: { duration: 5 } });
    canvasSpace.setNodeModel(PID, SID, clip, 't2v', 'kling', { kling: { duration: 5 } });
    canvasSpace.setNodeShots(PID, SID, clip, true);
    setStoryboardShots(PID, SID, clip, [3]);
    const proposal = proposalOf([{
      existing: clip, role: 'generate', type: 'video', name: 'Clip', prompt: [{ text: 'a dog runs' }],
      before: { generation: { mode: 't2v', model: 'kling', multiShot: true, promptsByMode: { t2v: '' } } },
    } as Node]);
    expect(editConflicts(proposal, canvasNow())).toEqual([]);

    canvasSpace.setNodeShots(PID, SID, clip, false);
    expect(editConflicts(proposal, canvasNow())).toEqual([{ nodeId: clip, name: 'Clip', reason: 'changed' }]);
  });

  it('checks the shots sent to a clip on Single shot against the shots it keeps aside', () => {
    const clip = seed('video', { name: 'Clip' });
    canvasSpace.setNodeMode(PID, SID, clip, 't2v', 'kling', { kling: { duration: 5 } });
    canvasSpace.setNodeModel(PID, SID, clip, 't2v', 'kling', { kling: { duration: 5 } });
    canvasSpace.setNodeShots(PID, SID, clip, true);
    setStoryboardShots(PID, SID, clip, [3]);
    canvasSpace.setNodeShots(PID, SID, clip, false);
    const proposal = proposalOf([{
      existing: clip, role: 'generate', type: 'video', name: 'Clip', shots: [{ prompt: [{ text: 'in' }], duration: 3 }],
      before: { generation: { mode: 't2v', model: 'kling', multiShot: false, shots: [{ prompt: '', duration: 3 }] } },
    } as Node]);
    expect(editConflicts(proposal, canvasNow())).toEqual([]);

    setStoryboardShots(PID, SID, clip, [3, 2]);
    expect(editConflicts(proposal, canvasNow())).toEqual([{ nodeId: clip, name: 'Clip', reason: 'changed' }]);
  });

  it('says a node was switched to another model since it was read', () => {
    const hero = seedHero();
    const proposal = proposalOf([promptChange(hero)]);
    canvasSpace.setNodeModel(PID, SID, hero, 't2i', 'paint2', { paint: { aspect_ratio: '1:1' }, paint2: { aspect_ratio: '1:1' } });

    expect(editConflicts(proposal, canvasNow())).toEqual([{ nodeId: hero, name: 'Hero', reason: 'model' }]);
  });

  it('ignores a change to a field the proposal does not touch', () => {
    const hero = seedHero();
    const proposal = proposalOf([promptChange(hero)]);
    canvasSpace.setNodeOutputCount(PID, SID, hero, 4);

    expect(editConflicts(proposal, canvasNow())).toEqual([]);
  });

  it('names a node to rerun whose settings changed since it was read', () => {
    const hero = seedHero();
    const rerun = { existing: hero, role: 'generate', type: 'image', name: 'Hero', rerun: true, before: { generation: READ_GENERATION } } as Node;
    canvasSpace.setNodeModel(PID, SID, hero, 't2i', 'paint', { paint: { aspect_ratio: '16:9' } });

    expect(editConflicts(proposalOf([rerun]), canvasNow())).toEqual([{ nodeId: hero, name: 'Hero', reason: 'changed' }]);
  });

  it('reads a value stored back with its keys in another order as the same value', () => {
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
    // As a jsonb column hands the record back: each object's keys shortest first.
    const rerun = {
      existing: talk, role: 'generate', type: 'audio', name: 'Dialogue', rerun: true,
      before: { generation: { mode: 'tts', model: 'gemini', params: { speakers: [{ voice: 'Kore', speaker: 'Ava' }, { voice: 'Puck', speaker: 'Leo' }] }, lines: [{ prompt: 'Hi.', speaker: 1 }] } },
    } as Node;

    expect(editConflicts(proposalOf([rerun]), canvasNow())).toEqual([]);
  });

  it('names a node to remove that changed since it was read', () => {
    const photo = seed('image', { name: 'Photo', content: PHOTO_URL });
    const remove = { existing: photo, role: 'source', type: 'image', name: 'Photo', remove: true, before: { name: 'Photo', content: PHOTO_URL } } as Node;
    canvasSpace.setNodeName(PID, SID, photo, 'Photo (final)');

    expect(editConflicts(proposalOf([remove]), canvasNow())).toEqual([{ nodeId: photo, name: 'Photo', reason: 'changed' }]);
  });

  it('names a node to remove that has a task in flight', () => {
    const photo = seed('image', { name: 'Photo', content: PHOTO_URL, taskCounts: { running: 1, failed: 0 } });
    const remove = { existing: photo, role: 'source', type: 'image', name: 'Photo', remove: true, before: { name: 'Photo', content: PHOTO_URL } } as Node;

    expect(editConflicts(proposalOf([remove]), canvasNow())).toEqual([{ nodeId: photo, name: 'Photo', reason: 'running' }]);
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
      { existing: photo, role: 'source', type: 'image', name: 'Photo', remove: true, before: { name: 'Photo', content: PHOTO_URL } } as Node,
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
  /** A field of the read picture the Agent could have listed in `before`. */
  type Field = 'name' | 'prompt' | 'params' | 'outputCount' | 'model';
  const FIELDS: readonly Field[] = ['name', 'prompt', 'params', 'outputCount', 'model'];
  /** The generation fields: listing any of them brings the read mode and model along (design 5.2). */
  const GENERATION_FIELDS: readonly Field[] = ['prompt', 'params', 'outputCount', 'model'];

  /**
   * What the Agent read for the listed fields, as the proposal's `before` carries it.
   * @param listed - The fields the proposal changes.
   * @returns The `before`, or undefined for a node it only refers to.
   */
  function beforeOf(listed: ReadonlySet<Field>): Record<string, unknown> | undefined {
    if (listed.size === 0) return undefined;
    const generation: Record<string, unknown> = {};
    if (GENERATION_FIELDS.some((field) => listed.has(field))) {
      generation.mode = READ_GENERATION.mode;
      generation.model = READ_GENERATION.model;
    }
    if (listed.has('prompt')) generation.prompt = READ_GENERATION.prompt;
    if (listed.has('params')) generation.params = READ_GENERATION.params;
    if (listed.has('outputCount')) generation.outputCount = READ_GENERATION.outputCount;
    return {
      ...(listed.has('name') ? { name: 'Hero' } : {}),
      ...(Object.keys(generation).length > 0 ? { generation } : {}),
    };
  }

  /**
   * The fields of the read record one edit changes: a model switch changes
   * the params in effect too.
   * @param edit - The edit.
   * @returns The fields.
   */
  function touched(edit: Field): Field[] {
    return edit === 'model' ? ['model', 'params'] : [edit];
  }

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

  it('finds a conflict exactly when an edit touches a field listed in before', () => {
    fc.assert(
      fc.property(fc.subarray([...FIELDS]), fc.subarray([...FIELDS]), (listedFields, edits) => {
        _resetForTests();
        space += 1;
        PID = `p-prop-${String(space)}`;
        SID = `s-prop-${String(space)}`;
        getDoc(docName.canvasSpace(PID, SID));
        const hero = seedHero();
        const listed = new Set(listedFields);
        const before = beforeOf(listed);
        const node = { existing: hero, role: 'generate', type: 'image', name: 'Hero', ...(before === undefined ? {} : { before }) } as Node;
        const proposal = proposalOf([node]);
        for (const edit of edits) apply(hero, edit);

        const watched = new Set<Field>([...listed, ...(GENERATION_FIELDS.some((field) => listed.has(field)) ? (['model'] as Field[]) : [])]);
        const expected = edits.some((edit) => touched(edit).some((field) => watched.has(field)));
        const conflicts = editConflicts(proposal, canvasNow());
        expect(conflicts.length > 0).toBe(expected);
        if (expected) expect(conflicts.map((one) => one.nodeId)).toEqual([hero]);
      }),
      { numRuns: 80 },
    );
  });
});
