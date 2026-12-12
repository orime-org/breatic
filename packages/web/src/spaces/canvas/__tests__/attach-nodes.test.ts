// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * What the canvas hands the chat when nodes are added to the agent.
 *
 * One press hands over one item: the picked piece of the canvas as it is --
 * its nodes, where they sit, the groups they are in and the links between them.
 */
import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import type { ModelCatalog, ModelEntry, NodeType } from '@breatic/shared';

import type { CanvasEdge, CanvasNodeView } from '@web/data/yjs/canvas-space';
import { itemForPick, nodeNameOf } from '@web/spaces/canvas/attach-nodes';

/**
 * A node on the canvas.
 * @param id - Its id.
 * @param type - Its type.
 * @param data - Its view data.
 * @param parentId - The group it sits in.
 * @returns The node.
 */
function node(id: string, type: NodeType, data: Record<string, unknown>, parentId?: string): CanvasNodeView {
  return {
    id,
    type,
    position: { x: 0, y: 0 },
    ...(parentId ? { parentId } : {}),
    data,
  } as unknown as CanvasNodeView;
}

const IMAGE = node('i1', 'image', { name: 'Cover', content: 'https://cdn.example/c.png' });
const TEXT = node('t1', 'text', { name: 'Script' });
const GROUP = node('g1', 'group', { name: 'Shots' });
const IN_GROUP = node('v1', 'video', { name: 'Opening', mode: 't2v', model: 'kling' }, 'g1');
const MODEL = node('m1', '3d', { name: 'Model' });
const NOTE = node('a1', 'annotation', { content: 'Check the colours here', replies: [] });
const SPEECH = node('s1', 'audio', { name: 'Voice', mode: 'tts' });
const PERSON = node('p1', 'image', { name: 'Person' });
const ALL = [IMAGE, TEXT, GROUP, IN_GROUP, MODEL, NOTE, SPEECH, PERSON];

/**
 * A paragraph of text, as the editors write one.
 * @param text - Its words; none for a blank line.
 * @returns The block.
 */
function paragraph(text?: string): Y.XmlElement {
  const block = new Y.XmlElement('paragraph');
  if (text) block.insert(0, [new Y.XmlText(text)]);
  return block;
}

/**
 * A reference mention, as the prompt editor writes one.
 * @param source - The node it points at.
 * @param label - The name of that node stored on it.
 * @returns The element.
 */
function mention(source: string, label: string): Y.XmlElement {
  const element = new Y.XmlElement('referenceMention');
  element.setAttribute('sourceNodeId', source);
  element.setAttribute('label', label);
  element.setAttribute('kind', 'image');
  return element;
}

/**
 * A note, as a proposal or a template writes one at the top of a prompt.
 * @param label - What it says.
 * @returns The block.
 */
function note(label: string): Y.XmlElement {
  const element = new Y.XmlElement('promptNote');
  element.setAttribute('label', label);
  return element;
}

/**
 * A fragment holding some blocks.
 * @param blocks - What it holds.
 * @returns The fragment, not yet attached.
 */
function fragment(...blocks: Y.XmlElement[]): Y.XmlFragment {
  const out = new Y.XmlFragment();
  out.insert(0, blocks);
  return out;
}

/**
 * A map holding the given entries.
 * @param entries - Its keys and values.
 * @returns The map, not yet attached.
 */
function ymap(entries: Record<string, unknown>): Y.Map<unknown> {
  const out = new Y.Map<unknown>();
  for (const [key, value] of Object.entries(entries)) out.set(key, value);
  return out;
}

/**
 * Each node's stored data map, attached to one document so it can be read.
 * @returns A reader by node id.
 */
function dataMaps(): (id: string) => Y.Map<unknown> | null {
  const doc = new Y.Doc();
  const root = doc.getMap<Y.Map<unknown>>('data');
  const styled = paragraph('Use ');
  styled.insert(1, [mention('i1', 'Image 1'), new Y.XmlText(' as the style')]);
  const person = mention('p1', 'Person');
  person.setAttribute('optional', true as unknown as string);
  const optionalLine = paragraph('The person looks like ');
  optionalLine.insert(1, [person, new Y.XmlText('.')]);
  root.set('i1', ymap({
    prompts: ymap({
      t2i: fragment(paragraph('a red car at dusk')),
      i2i: fragment(note('Pick the photo in the panel'), paragraph('make it blue')),
      edit: fragment(paragraph('A product shot.'), optionalLine),
    }),
  }));
  root.set('t1', ymap({ body: fragment(paragraph('Line one'), paragraph('Line two')) }));
  const shots = new Y.Array<Y.Map<unknown>>();
  shots.push([ymap({ id: 's1', prompt: fragment(paragraph('a paper boat')), duration: 3 })]);
  root.set('v1', ymap({
    mode: 't2v',
    model: 'kling',
    prompts: ymap({ t2v: fragment(styled) }),
    shots,
  }));
  return (id) => root.get(id) ?? null;
}

/**
 * A video model serving text to video, taking shots there or not.
 * @param name - Its id.
 * @param storyboard - Whether it takes shots in text to video.
 * @returns The entry.
 */
function videoModel(name: string, storyboard: boolean): ModelEntry {
  return {
    name,
    display_name: name,
    modality: 'video',
    mode: ['t2v'],
    description: '',
    guide: '',
    tier: 'optional',
    generation_time: 10,
    takes_prompt: true,
    params: {
      duration: { description: '', default: 5, values: [3, 5], fill: 'panel' },
      ...(storyboard
        ? {
          shots: {
            description: '',
            default: null,
            type: 'items',
            modes: ['t2v'],
            into_prompt: 'Shot {n} [{start}-{end}s]: {prompt}',
            fill: 'storyboard',
            fields: { prompt: { type: 'text' }, duration: { values: [1, 2, 3, 4, 5] } },
          },
        }
        : {}),
    },
    availability: { upstreams: [{ upstream: 'wavespeed', weight: 1, configured: false, envVar: 'WAVESPEED_API_KEY' }] },
    pricing_rules: undefined,
  } as ModelEntry;
}

const SPEECH_MODEL = {
  ...videoModel('speech', false),
  modality: 'audio',
  mode: ['tts'],
  params: { voice_id: { description: '', default: null, remote_source: 'voices' } },
} as ModelEntry;

const CATALOG = {
  image: [], video: [videoModel('kling', true)], audio: [SPEECH_MODEL], tts: [], three_d: [], total: 2, credit_multiplier: 1,
} as unknown as ModelCatalog;

const readers = { dataOf: dataMaps(), catalog: CATALOG, firstVoiceOf: () => undefined };

const EDGES: CanvasEdge[] = [
  { id: 'e1', source: 'i1', target: 'v1' },
  { id: 'e2', source: 't1', target: 'x9' },
  { id: 'e3', source: 'p1', target: 'i1' },
];
const GRAPH = { nodes: ALL, edges: EDGES };

/**
 * The snapshot of one pick.
 * @param picked - The ids picked.
 * @returns The data handed over.
 */
function snapshot(picked: string[]): { nodes: Array<Record<string, unknown>>; edges: CanvasEdge[] } {
  const item = itemForPick(GRAPH, picked, readers);
  return item?.chip?.data_snapshot as { nodes: Array<Record<string, unknown>>; edges: CanvasEdge[] };
}

describe('a piece of the canvas handed to the agent', () => {
  it('goes as one item however many nodes were picked', () => {
    const item = itemForPick(GRAPH, ['i1', 't1', 'v1'], readers);

    expect(item).toMatchObject({ type: 'canvas', status: 'ready', name: '' });
    expect(snapshot(['i1', 't1', 'v1']).nodes.map((n) => n.id)).toEqual(['i1', 't1', 'v1']);
  });

  it('keeps where each node sits and the group it is in', () => {
    const [video] = snapshot(['v1']).nodes;

    expect(video).toMatchObject({ id: 'v1', type: 'video', position: { x: 0, y: 0 }, parentId: 'g1' });
  });

  it('keeps the links between the picked nodes, and only those', () => {
    expect(snapshot(['i1', 't1', 'v1']).edges).toEqual([{ id: 'e1', source: 'i1', target: 'v1' }]);
  });

  it('carries each node its data with its words as plain text, the type once on the entry', () => {
    const [text] = snapshot(['t1']).nodes;

    expect(text?.type).toBe('text');
    expect(text?.data).toEqual({ name: 'Script', body: 'Line one\nLine two' });
  });

  it('turns every fragment into plain text, mentions read as the name their source has', () => {
    const item = itemForPick(GRAPH, ['v1'], readers);

    expect(JSON.stringify(item?.chip?.data_snapshot)).not.toContain('<paragraph>');
    expect(JSON.stringify(item?.chip?.data_snapshot)).toContain('Use @Cover as the style');
  });

  it('gives the prompt of every mode, not only the one in use', () => {
    const [image] = snapshot(['i1']).nodes;

    expect(image?.data).toMatchObject({ prompts: { t2i: 'a red car at dusk', i2i: expect.stringContaining('make it blue') } });
  });

  it('gives the agent the notes at the top of a prompt too', () => {
    const [image] = snapshot(['i1']).nodes;

    expect(image?.data).toMatchObject({ prompts: { i2i: '(💡 Pick the photo in the panel)\nmake it blue' } });
  });

  it('says which mention is of an optional template input (inner#1811)', () => {
    const [image] = snapshot(['i1']).nodes;

    expect(image?.data).toMatchObject({ prompts: { edit: 'A product shot.\nThe person looks like @Person (optional).' } });
  });

  it('gives the node its shots', () => {
    const [video] = snapshot(['v1']).nodes;

    expect(video?.data).toMatchObject({ shots: [{ id: 's1', prompt: 'a paper boat', duration: 3 }] });
  });

  it('says what the node would run right now', () => {
    const [video] = snapshot(['v1']).nodes;

    expect(video?.current).toEqual({ mode: 't2v', model: 'kling', params: { duration: 5 } });
  });

  it('says an audio node with no voice picked would send the first voice of its model', () => {
    const voiced = { ...readers, firstVoiceOf: (model: string) => (model === 'speech' ? { id: 'first' } : undefined) };
    const item = itemForPick(GRAPH, ['s1'], voiced);
    const [speech] = (item?.chip?.data_snapshot as { nodes: Array<Record<string, unknown>> }).nodes;

    expect(speech?.current).toMatchObject({ mode: 'tts', model: 'speech', params: { voice_id: 'first' } });
  });

  // The retired focus crop (acceptance 3b): an old node still holds its crops and uploads, which are no longer sent
  // to a model, the Agent included.
  it('leaves out the retired focus crop fields, read from the view or from the stored data', () => {
    const crop = { id: 'f1', url: 'https://cdn.example/crop.png', name: 'Img', width: 10, height: 10 };
    const old = node('o1', 'image', { name: 'Old', focusImages: [crop] });
    const stored = ymap({ focusImages: Y.Array.from([ymap(crop)]), focusUploads: ymap({ u1: ymap({ url: crop.url }) }) });
    const item = itemForPick({ nodes: [old], edges: [] }, ['o1'], { ...readers, dataOf: (id) => (id === 'o1' ? stored : null) });
    const [entry] = (item?.chip?.data_snapshot as { nodes: Array<{ data: Record<string, unknown> }> }).nodes;

    expect(entry?.data).toMatchObject({ name: 'Old' });
    expect(entry?.data).not.toHaveProperty('focusImages');
    expect(entry?.data).not.toHaveProperty('focusUploads');
  });

  it('gives no current generation to a node that does not generate', () => {
    expect(snapshot(['t1']).nodes[0]).not.toHaveProperty('current');
  });

  it('names a single node by its own name', () => {
    expect(itemForPick(GRAPH, ['i1'], readers)).toMatchObject({ name: 'Cover' });
  });

  it('hands a group over with its members, named after the group', () => {
    const item = itemForPick(GRAPH, ['g1'], readers);

    expect(item).toMatchObject({ name: 'Shots' });
    expect(snapshot(['g1']).nodes.map((n) => n.id)).toEqual(['g1', 'v1']);
  });

  it('names each node once, even when picked alone and inside its group', () => {
    expect(snapshot(['v1', 'g1']).nodes.map((n) => n.id)).toEqual(['v1', 'g1']);
  });

  it('leaves out kinds that are not canvas features', () => {
    expect(snapshot(['i1', 'm1']).nodes.map((n) => n.id)).toEqual(['i1']);
  });

  it('hands nothing over when nothing picked can be', () => {
    expect(itemForPick(GRAPH, ['m1', 'gone'], readers)).toBeNull();
  });

  it('gives the same pick the same id, in any order', () => {
    expect(itemForPick(GRAPH, ['t1', 'i1'], readers)?.id).toBe(itemForPick(GRAPH, ['i1', 't1'], readers)?.id);
    expect(itemForPick(GRAPH, ['i1'], readers)?.id).not.toBe(itemForPick(GRAPH, ['t1'], readers)?.id);
  });

  it('names a note by its own words, having no name', () => {
    expect(itemForPick(GRAPH, ['a1'], readers)).toMatchObject({ name: 'Check the colours here' });
  });

  it('places a group member where it sits on the canvas, keeping its group', () => {
    const group = { ...node('g2', 'group', { name: 'Scene' }), position: { x: 1000, y: 1000 } };
    const member = { ...node('i2', 'image', { name: 'Shot' }, 'g2'), position: { x: 24, y: 40 } };
    const loose = { ...node('i3', 'image', { name: 'Loose' }), position: { x: 1030, y: 1050 } };
    const item = itemForPick({ nodes: [group, member, loose], edges: [] }, ['i2', 'i3'], readers);
    const nodes = (item?.chip?.data_snapshot as { nodes: Array<Record<string, unknown>> }).nodes;

    expect(nodes[0]).toMatchObject({ id: 'i2', position: { x: 1024, y: 1040 }, parentId: 'g2' });
    expect(nodes[1]).toMatchObject({ id: 'i3', position: { x: 1030, y: 1050 } });
  });
});

describe('a note named by its own words', () => {
  it('keeps an emoji whole when it straddles the cut, so the name stays storable text', () => {
    const name = nodeNameOf('annotation', { content: `${'x'.repeat(39)}😀 and the rest` });

    expect(name).toBe(`${'x'.repeat(39)}😀`);
    expect(name.isWellFormed()).toBe(true);
  });
});

describe('a dialogue handed over (inner#1825)', () => {
  const GEMINI = {
    ...SPEECH_MODEL,
    name: 'gemini',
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
  } as unknown as ModelEntry;
  const PAIR = [{ speaker: 'Ava', voice: 'Kore' }, { speaker: 'Leo', voice: 'Puck' }];

  /**
   * A line of the dialogue, as the prompt editor stores one.
   * @param speaker - Who says it, from 1.
   * @param text - Its words.
   * @returns The block.
   */
  function line(speaker: number, text: string): Y.XmlElement {
    const block = paragraph(text);
    block.setAttribute('speaker', speaker as unknown as string);
    return block;
  }

  /**
   * The snapshot of a Gemini node with the given record.
   * @param record - Its params for the model.
   * @param blocks - Its tts prompt's blocks; three lines with speakers when left out.
   * @returns What the agent is handed for it.
   */
  function handed(record: Record<string, unknown>, blocks?: Y.XmlElement[]): Record<string, unknown> | undefined {
    const doc = new Y.Doc();
    const root = doc.getMap<Y.Map<unknown>>('data');
    root.set('d1', ymap({
      mode: 'tts',
      model: 'gemini',
      paramsByModel: ymap({ gemini: ymap(record) }),
      prompts: ymap({ tts: fragment(...(blocks ?? [line(1, 'Hi.'), line(2, 'Hello.'), line(1, 'Bye.')])) }),
    }));
    const dialogue = node('d1', 'audio', { name: 'Dialogue', mode: 'tts', model: 'gemini', paramsByModel: { gemini: record } });
    const item = itemForPick({ nodes: [dialogue], edges: [] }, ['d1'], {
      dataOf: (id) => root.get(id) ?? null,
      catalog: { image: [], video: [], audio: [GEMINI], tts: [], three_d: [], total: 1, credit_multiplier: 1 } as unknown as ModelCatalog,
      firstVoiceOf: () => undefined,
    });
    return (item?.chip?.data_snapshot as { nodes: Array<Record<string, unknown>> } | undefined)?.nodes[0];
  }

  it('gives each line with the name of who says it, on the dialogue side', () => {
    expect(handed({ speakers: PAIR, _stand_in_on: true })?.data).toMatchObject({ prompts: { tts: 'Ava: Hi.\nLeo: Hello.\nAva: Bye.' } });
  });

  it('reads a node written before the lines, never opened since, the way its lines will be put right (design 8.5)', () => {
    expect(handed({ speakers: PAIR, _stand_in_on: true }, [paragraph('Ava：hi'), paragraph('Leo：hello')])?.data).toMatchObject({
      prompts: { tts: 'Ava: hi\nLeo: hello' },
    });
  });

  it('names the replacement of a retired model, before collab has stored the node under it (#1521)', () => {
    const OLD = 'gemini-3.1-flash-text-to-speech';
    const NEW = 'gemini-3.8-flash-text-to-speech';
    const doc = new Y.Doc();
    const root = doc.getMap<Y.Map<unknown>>('data');
    root.set('d1', ymap({ mode: 'tts', model: OLD, modelByMode: { tts: OLD }, paramsByModel: { [OLD]: { speakers: PAIR, _stand_in_on: true } } }));
    const viewed = node('d1', 'audio', { name: 'Dialogue', mode: 'tts', model: NEW, paramsByModel: { [NEW]: { speakers: PAIR, _stand_in_on: true } } });
    const item = itemForPick({ nodes: [viewed], edges: [] }, ['d1'], {
      dataOf: (id) => root.get(id) ?? null,
      catalog: { image: [], video: [], audio: [{ ...GEMINI, name: NEW }], tts: [], three_d: [], total: 1, credit_multiplier: 1 } as unknown as ModelCatalog,
      firstVoiceOf: () => undefined,
    });
    const data = (item?.chip?.data_snapshot as { nodes: Array<{ data: Record<string, unknown> }> } | undefined)?.nodes[0]?.data;
    expect(data).toMatchObject({ model: NEW, modelByMode: { tts: NEW }, paramsByModel: { [NEW]: { speakers: PAIR } } });
    expect(data?.paramsByModel).not.toHaveProperty(OLD);
  });

  it('gives the words as written when the node reads in one voice', () => {
    expect(handed({ speakers: PAIR, _stand_in_on: false })?.data).toMatchObject({ prompts: { tts: 'Hi.\nHello.\nBye.' } });
  });
});

describe('the read record a canvas attachment carries (inner#2039 design 5.1)', () => {
  const SPACE = { id: 'c1', name: 'Board' };

  /**
   * The `read` key of the attachment a pick makes on a named canvas.
   * @param picked - The ids picked.
   * @returns The record, as the chip carries it.
   */
  function readOf(picked: string[]): Record<string, unknown> | undefined {
    const item = itemForPick(GRAPH, picked, readers, SPACE);
    return (item?.chip?.data_snapshot as { read?: Record<string, unknown> } | undefined)?.read;
  }

  it('names the canvas the nodes were picked on', () => {
    expect(readOf(['t1'])).toMatchObject({ spaceId: 'c1', spaceName: 'Board' });
  });

  it('gives each picked node its fields, whole: none fitted to its name, no words cut', () => {
    const read = readOf(['i1', 't1', 'v1']) as { nodes: Array<Record<string, unknown>> };

    expect(read.nodes.map((n) => n.id)).toEqual(['i1', 't1', 'v1']);
    expect(read.nodes[0]).toEqual({ id: 'i1', type: 'image', name: 'Cover', locked: false, content: 'https://cdn.example/c.png', mentions: { p1: 'Person' }, partial: false, cut: [] });
    expect(read.nodes[1]).toEqual({ id: 't1', type: 'text', name: 'Script', locked: false, text: 'Line one\nLine two', partial: false, cut: [] });
    expect(read.nodes[2]).toMatchObject({
      id: 'v1',
      type: 'video',
      name: 'Opening',
      locked: false,
      generation: { mode: 't2v', model: 'kling', params: { duration: 5 }, prompt: 'Use @Cover as the style' },
      partial: false,
      cut: [],
    });
  });

  it('keeps every link into the picked nodes as source and target only, its source picked or not', () => {
    expect((readOf(['t1', 'v1']) as { edges: unknown[] }).edges).toEqual([{ source: 'i1', target: 'v1' }]);
    expect((readOf(['t1']) as { edges: unknown[] }).edges).toEqual([]);
  });

  it('leaves the nodes the Agent reads as they were', () => {
    const withRead = itemForPick(GRAPH, ['i1', 'v1'], readers, SPACE)?.chip?.data_snapshot as Record<string, unknown>;
    const without = itemForPick(GRAPH, ['i1', 'v1'], readers)?.chip?.data_snapshot as Record<string, unknown>;

    expect(withRead.nodes).toEqual(without.nodes);
    expect(withRead.edges).toEqual(without.edges);
  });

  it('carries no read record for nodes on no canvas, as a pasted clipboard has', () => {
    expect(itemForPick(GRAPH, ['t1'], readers)?.chip?.data_snapshot).not.toHaveProperty('read');
  });
});

describe('the name of a sticky with a mention (inner#2342)', () => {
  it('reads the mention as @name', () => {
    expect(nodeNameOf('annotation', { content: 'ask [@Ann](mention:11111111-1111-4111-8111-111111111111) now' })).toBe('ask @Ann now');
  });
});
