// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * One node's fields as the Agent read them and as the press compares them
 * (inner#2039 design 5.1).
 *
 * `nodeFieldsOf` is the one place a node's fields are worked out from a
 * `snapshotOfPick` entry: reading a canvas, adding nodes to the Agent and the
 * check at the press all call it, so the three give values that compare. A
 * generation node gives the current mode's values in effect, its prompt with
 * each @ written as the node it names.
 */

import { beforeEach, describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import type { ModelCatalog, ModelEntry } from '@breatic/shared';

import * as canvasSpace from '@web/data/yjs/canvas-space';
import { setStoryboardShots } from '@web/data/yjs/node-storyboard';
import { _resetForTests, docName, getDoc } from '@web/data/yjs/manager';
import { snapshotOfPick, type PickSnapshot } from '@web/spaces/canvas/attach-nodes';
import { nodeFieldsOf } from '@web/spaces/canvas/canvas-node-fields';
import { createEmptyNode, type CreatableNodeType } from '@web/spaces/canvas/node-factory';

const PID = 'p-fields';
const SID = 's-fields';

/**
 * A model entry with the fields a catalog row carries.
 * @param fields - What this model is.
 * @returns The entry.
 */
function model(fields: Partial<ModelEntry> & Pick<ModelEntry, 'name' | 'modality' | 'mode' | 'params'>): ModelEntry {
  return {
    display_name: fields.name,
    description: '',
    guide: '',
    tier: 'optional',
    generation_time: 10,
    takes_prompt: true,
    availability: { upstreams: [{ upstream: 'wavespeed', weight: 1, configured: false, envVar: 'WAVESPEED_API_KEY' }] },
    pricing_rules: undefined,
    ...fields,
  } as ModelEntry;
}

/** A picture model in text to image, with one ratio to pick. */
const PAINT = model({
  name: 'paint',
  modality: 'image',
  mode: ['t2i'],
  params: { aspect_ratio: { description: '', values: ['1:1', '16:9'], default: '1:1' } },
});

/** A clip model taking shots in text to video. */
const KLING = model({
  name: 'kling',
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
});

/** A speech model whose two speakers stand in for its voice (inner#1825). */
const GEMINI = model({
  name: 'gemini',
  modality: 'audio',
  mode: ['tts'],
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
});

const CATALOG = {
  image: [PAINT], video: [KLING], audio: [GEMINI], tts: [], three_d: [], total: 3, credit_multiplier: 1,
} as unknown as ModelCatalog;

/** A catalog serving nothing, so a node holding only material carries no generation. */
const EMPTY_CATALOG = {
  image: [], video: [], audio: [], tts: [], three_d: [], total: 0, credit_multiplier: 1,
} as unknown as ModelCatalog;

const PHOTO_URL = 'https://ours.example/image/photo.png';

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
 * A paragraph holding words and chips, as the prompt editor writes one.
 * @param parts - Each piece: words, or a chip naming a node.
 * @returns The block.
 */
function paragraph(...parts: Array<string | { mention: string; id: string }>): Y.XmlElement {
  const block = new Y.XmlElement('paragraph');
  block.insert(0, parts.map((part) => {
    if (typeof part === 'string') return new Y.XmlText(part);
    const chip = new Y.XmlElement('referenceMention');
    chip.setAttribute('sourceNodeId', part.id);
    chip.setAttribute('label', part.mention);
    chip.setAttribute('kind', 'image');
    return chip;
  }));
  return block;
}

/**
 * Replace a fragment's blocks.
 * @param fragment - The fragment.
 * @param blocks - What it holds now.
 */
function fill(fragment: Y.XmlFragment | null | undefined, ...blocks: Y.XmlElement[]): void {
  if (!fragment) throw new Error('no fragment to fill');
  fragment.doc!.transact(() => {
    fragment.delete(0, fragment.length);
    fragment.insert(0, blocks);
  });
}

/**
 * The snapshot entry of one node, as `snapshotOfPick` hands it over.
 * @param id - The node.
 * @param catalog - The catalog the read resolves the current generation with.
 * @returns Its entry.
 */
function entryOf(id: string, catalog: ModelCatalog = CATALOG): PickSnapshot['nodes'][number] {
  const doc = getDoc(docName.canvasSpace(PID, SID));
  const snapshot = snapshotOfPick(canvasSpace.readCanvasGraph(PID, SID), [id], {
    dataOf: (nodeId) => canvasSpace.nodeDataMap(doc, nodeId),
    catalog,
    firstVoiceOf: () => undefined,
  });
  const entry = snapshot?.nodes.find((one) => one.id === id);
  if (!entry) throw new Error(`no snapshot entry for ${id}`);
  return entry;
}

/**
 * A picture generation on `paint`, prompting in text to image with a chip of
 * the photo wired into it, another words in a mode it is not on, and four results asked for.
 * @returns The generation node and the photo it mentions.
 */
function seedPicture(): { picture: string; photo: string } {
  const photo = seed('image', { name: 'Cover', content: PHOTO_URL });
  const picture = seed('image', { name: 'Hero' });
  canvasSpace.setNodeMode(PID, SID, picture, 't2i', 'paint', { paint: { aspect_ratio: '16:9' }, other: { aspect_ratio: '4:3' } });
  canvasSpace.setNodeModel(PID, SID, picture, 't2i', 'paint', { paint: { aspect_ratio: '16:9' }, other: { aspect_ratio: '4:3' } });
  canvasSpace.setNodeOutputCount(PID, SID, picture, 4);
  canvasSpace.addEdge(PID, SID, { id: 'e-cover', source: photo, target: picture });
  fill(canvasSpace.getPromptFragment(PID, SID, picture, 't2i'), paragraph('a seaside town at night, like ', { mention: 'Cover', id: photo }));
  fill(canvasSpace.getPromptFragment(PID, SID, picture, 'i2i'), paragraph('words of another mode'));
  return { picture, photo };
}

beforeEach(() => {
  _resetForTests();
  getDoc(docName.canvasSpace(PID, SID));
});

describe('nodeFieldsOf (inner#2039 design 5.1)', () => {
  it('gives a generation node the current mode\'s mode, model, params, prompt and result count, @ written as the node name', () => {
    const { picture, photo } = seedPicture();

    expect(nodeFieldsOf(entryOf(picture))).toEqual({
      id: picture,
      type: 'image',
      name: 'Hero',
      locked: false,
      mentions: { [photo]: 'Cover' },
      generation: {
        mode: 't2i',
        model: 'paint',
        params: { aspect_ratio: '16:9' },
        prompt: 'a seaside town at night, like @Cover',
        outputCount: 4,
        promptsByMode: { t2i: 'a seaside town at night, like @Cover', i2i: 'words of another mode' },
      },
    });
  });

  it('reads a chip as the name its source has now, as the panel shows it, and as stored when the source has none', () => {
    const { picture, photo } = seedPicture();
    canvasSpace.setNodeName(PID, SID, photo, 'Front cover');
    expect(nodeFieldsOf(entryOf(picture))).toMatchObject({ generation: { prompt: 'a seaside town at night, like @Front cover' }, mentions: { [photo]: 'Front cover' } });

    canvasSpace.setNodeName(PID, SID, photo, '');
    expect(nodeFieldsOf(entryOf(picture))).toMatchObject({ generation: { prompt: 'a seaside town at night, like @Cover' }, mentions: { [photo]: 'Cover' } });
  });

  it.each([
    ['deleted', (photo: string): unknown => canvasSpace.removeElements(PID, SID, [photo], [])],
    ['unwired', (): unknown => canvasSpace.removeElements(PID, SID, [], ['e-cover'])],
  ])('reads a chip whose source was %s as nothing, as a run sends nothing for it', (_how, cut) => {
    const { picture, photo } = seedPicture();
    cut(photo);

    const fields = nodeFieldsOf(entryOf(picture));
    expect(fields.generation?.prompt).toBe('a seaside town at night, like ');
    expect(fields).not.toHaveProperty('mentions');
  });

  it('gives each mode its words and its lyrics, so a switch to another mode is checked against that mode', () => {
    const song = seed('audio', { name: 'Song' });
    canvasSpace.setNodeMode(PID, SID, song, 'tts', 'gemini', { gemini: {} });
    canvasSpace.setNodeModel(PID, SID, song, 'tts', 'gemini', { gemini: {} });
    fill(canvasSpace.getPromptFragment(PID, SID, song, 'tts'), paragraph('a calm voice'));
    fill(canvasSpace.getLyricsFragment(PID, SID, song, 'tts'), paragraph('la la la'));

    expect(nodeFieldsOf(entryOf(song)).generation).toMatchObject({
      promptsByMode: { tts: 'a calm voice' },
      lyricsByMode: { tts: 'la la la' },
    });
  });

  it('gives what each mode\'s slots hold by mode and param, as the node stores them, and leaves empty slots out', () => {
    const { picture } = seedPicture();
    expect(nodeFieldsOf(entryOf(picture)).generation?.slots).toBeUndefined();

    canvasSpace.setNodeSlotValue(PID, SID, picture, 'styleImageUrls', [PHOTO_URL]);
    expect(nodeFieldsOf(entryOf(picture)).generation?.slots).toEqual({ t2i: { style_images: [PHOTO_URL] }, i2i: { style_images: [PHOTO_URL] }, panorama: { style_images: [PHOTO_URL] } });
  });

  it('keeps apart two modes\' slots that share a param name', () => {
    const clip = seed('video', { name: 'Clip', firstFrameUrl: PHOTO_URL, characterImageUrl: 'https://ours.example/image/face.png' });
    canvasSpace.setNodeMode(PID, SID, clip, 't2v', 'kling', { kling: { duration: 5 } });
    canvasSpace.setNodeModel(PID, SID, clip, 't2v', 'kling', { kling: { duration: 5 } });

    const slots = nodeFieldsOf(entryOf(clip)).generation?.slots;
    expect(slots?.i2v).toEqual({ image: PHOTO_URL });
    expect(slots?.animate).toEqual({ image: 'https://ours.example/image/face.png' });
  });

  it('gives the result a generation node holds as its content', () => {
    const { picture } = seedPicture();
    const held = seed('image', { name: 'Held', content: 'https://ours.example/image/result.png' });

    expect(nodeFieldsOf(entryOf(held, EMPTY_CATALOG))).toEqual({
      id: held, type: 'image', name: 'Held', locked: false, content: 'https://ours.example/image/result.png',
    });
    expect(nodeFieldsOf(entryOf(picture)).content).toBeUndefined();
  });

  it('gives a multi-shot clip its shots, each with its words and seconds', () => {
    const clip = seed('video', { name: 'Clip' });
    canvasSpace.setNodeMode(PID, SID, clip, 't2v', 'kling', { kling: { duration: 5 } });
    canvasSpace.setNodeModel(PID, SID, clip, 't2v', 'kling', { kling: { duration: 5 } });
    canvasSpace.setNodeShots(PID, SID, clip, true);
    const [first, second] = setStoryboardShots(PID, SID, clip, [3, 2]);
    fill(first, paragraph('a paper boat'));
    fill(second, paragraph('a lighthouse'));

    expect(nodeFieldsOf(entryOf(clip)).generation).toMatchObject({
      mode: 't2v',
      model: 'kling',
      multiShot: true,
      shots: [
        { prompt: 'a paper boat', duration: 3 },
        { prompt: 'a lighthouse', duration: 2 },
      ],
    });
  });

  it('gives a clip on Single shot the shots it keeps aside, and says it is on Single shot', () => {
    const clip = seed('video', { name: 'Clip' });
    canvasSpace.setNodeMode(PID, SID, clip, 't2v', 'kling', { kling: { duration: 5 } });
    canvasSpace.setNodeModel(PID, SID, clip, 't2v', 'kling', { kling: { duration: 5 } });
    canvasSpace.setNodeShots(PID, SID, clip, true);
    const [first] = setStoryboardShots(PID, SID, clip, [3]);
    fill(first, paragraph('a paper boat'));
    canvasSpace.setNodeShots(PID, SID, clip, false);

    const generation = nodeFieldsOf(entryOf(clip)).generation;
    expect(generation).toMatchObject({ multiShot: false, heldShots: [{ prompt: 'a paper boat', duration: 3 }] });
    expect(generation?.shots).toBeUndefined();
  });

  it('gives a dialogue its lines, each naming its speaker by number with no name in the words', () => {
    const pair = [{ speaker: 'Ava', voice: 'Kore' }, { speaker: 'Leo', voice: 'Puck' }];
    const talk = seed('audio', { name: 'Dialogue' });
    canvasSpace.setNodeMode(PID, SID, talk, 'tts', 'gemini', { gemini: { speakers: pair, _stand_in_on: true } });
    canvasSpace.setNodeModel(PID, SID, talk, 'tts', 'gemini', { gemini: { speakers: pair, _stand_in_on: true } });
    /**
     * One line of the dialogue, as the prompt editor stores it.
     * @param speaker - Who says it, from 1.
     * @param text - Its words.
     * @returns The block.
     */
    const line = (speaker: number, text: string): Y.XmlElement => {
      const block = paragraph(text);
      block.setAttribute('speaker', speaker as unknown as string);
      return block;
    };
    fill(canvasSpace.getPromptFragment(PID, SID, talk, 'tts'), line(1, 'Hi.'), line(2, 'Hello.'), line(1, 'Bye.'));

    expect(nodeFieldsOf(entryOf(talk)).generation).toMatchObject({
      mode: 'tts',
      model: 'gemini',
      lines: [
        { speaker: 1, prompt: 'Hi.' },
        { speaker: 2, prompt: 'Hello.' },
        { speaker: 1, prompt: 'Bye.' },
      ],
    });
  });

  it('gives a text node its body as text, and no generation', () => {
    const script = seed('text', { name: 'Script', content: 'Line one\nLine two' });

    expect(nodeFieldsOf(entryOf(script))).toEqual({ id: script, type: 'text', name: 'Script', locked: false, text: 'Line one\nLine two' });
  });

  it('gives a node holding material its address as content', () => {
    const photo = seed('image', { name: 'Photo', content: PHOTO_URL });

    expect(nodeFieldsOf(entryOf(photo, EMPTY_CATALOG))).toEqual({ id: photo, type: 'image', name: 'Photo', locked: false, content: PHOTO_URL });
  });

  it('says a locked node is locked', () => {
    const photo = seed('image', { name: 'Photo', content: PHOTO_URL });
    canvasSpace.setNodeLocked(PID, SID, photo, true);

    expect(nodeFieldsOf(entryOf(photo, EMPTY_CATALOG)).locked).toBe(true);
  });

  it('gives the same values for the same node read twice', () => {
    const { picture } = seedPicture();

    const first = nodeFieldsOf(entryOf(picture));
    const second = nodeFieldsOf(entryOf(picture));

    expect(second).toEqual(first);
    expect(first.generation?.prompt).toBe('a seaside town at night, like @Cover');
  });

  it('changes only the field that was edited between two reads', () => {
    const { picture } = seedPicture();
    const before = nodeFieldsOf(entryOf(picture));

    canvasSpace.setNodeName(PID, SID, picture, 'Hero night');
    const after = nodeFieldsOf(entryOf(picture));

    expect(after).toEqual({ ...before, name: 'Hero night' });
  });
});
