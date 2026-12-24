// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * What a node's prompt box writes into its prompt on its own when it opens is
 * never a change the press counts (inner#2039, implementation adversary round
 * 6): a user looking at a node between the Agent's read and the press edits
 * nothing. Each case has the box write one thing, and the press lands.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render } from '@testing-library/react';
import * as Y from 'yjs';
import type { CanvasProposal, ModelCatalog, ModelEntry } from '@breatic/shared';

import { TooltipProvider } from '@web/components/ui/tooltip';
import * as canvasSpace from '@web/data/yjs/canvas-space';
import { _resetForTests, docName, getDoc } from '@web/data/yjs/manager';
import { snapshotOfPick } from '@web/spaces/canvas/attach-nodes';
import { nodeFieldsOf } from '@web/spaces/canvas/canvas-node-fields';
import { editConflicts } from '@web/spaces/canvas/edit-conflicts';
import { deriveReferences } from '@web/spaces/canvas/generate/derive-references';
import { PromptEditor } from '@web/spaces/canvas/generate/PromptEditor';
import { createEmptyNode, type CreatableNodeType } from '@web/spaces/canvas/node-factory';

const PID = 'p-panel';
const SID = 's-panel';
const PHOTO_URL = 'https://ours.example/image/photo.png';

/** The fields both models share. */
const MODEL = {
  description: '',
  guide: '',
  tier: 'optional',
  generation_time: 10,
  takes_prompt: true,
  availability: { upstreams: [{ upstream: 'wavespeed', weight: 1, configured: false, envVar: 'WAVESPEED_API_KEY' }] },
};
const PAINT = { ...MODEL, name: 'paint', display_name: 'paint', modality: 'image', mode: ['t2i'], params: {} } as unknown as ModelEntry;
/** A speech model whose two speakers stand in for its voice. */
const GEMINI = {
  ...MODEL,
  name: 'gemini',
  display_name: 'gemini',
  modality: 'audio',
  mode: ['tts'],
  params: {
    speakers: { description: '', default: null, type: 'items', min_items: 2, max_items: 2, replaces: 'voice_id', fields: { speaker: { type: 'text' }, voice: { values: ['Kore', 'Puck'] } } },
    voice_id: { description: '', default: null, remote_source: 'voices' },
  },
} as unknown as ModelEntry;
const CATALOG = { image: [PAINT], video: [], audio: [GEMINI], tts: [], three_d: [], total: 2, credit_multiplier: 1 } as unknown as ModelCatalog;
const SPEAKERS = [{ speaker: 'Ava', voice: 'Kore' }, { speaker: 'Leo', voice: 'Puck' }];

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

/** A picture generation and the picture wired into it, by id. */
type Seeded = { hero: string; photo: string };

/**
 * A picture generation, `Hero`, with a picture wired into it.
 * @returns Both ids.
 */
function seedHero(): Seeded {
  const photo = seed('image', { name: 'Cover', content: PHOTO_URL });
  const hero = seed('image', { name: 'Hero' });
  canvasSpace.setNodeMode(PID, SID, hero, 't2i', 'paint', { paint: {} });
  canvasSpace.setNodeModel(PID, SID, hero, 't2i', 'paint', { paint: {} });
  canvasSpace.addEdge(PID, SID, { id: 'e-cover', source: photo, target: hero });
  return { hero, photo };
}

/**
 * A chip of the picture.
 * @param photo - The picture.
 * @returns The chip, its stored name the picture's.
 */
function chipOf(photo: string): Y.XmlElement {
  const chip = new Y.XmlElement('referenceMention');
  chip.setAttribute('sourceNodeId', photo);
  chip.setAttribute('label', 'Cover');
  chip.setAttribute('kind', 'image');
  return chip;
}

/**
 * A node's prompt, filled with one paragraph per line.
 * @param id - The node.
 * @param mode - The mode.
 * @param lines - Each paragraph's words and chips.
 * @returns The prompt.
 */
function fillPrompt(id: string, mode: string, lines: Array<Array<string | Y.XmlElement>>): Y.XmlFragment {
  const fragment = canvasSpace.getPromptFragment(PID, SID, id, mode);
  if (!fragment) throw new Error('no prompt fragment');
  fragment.insert(0, lines.map((line) => {
    const block = new Y.XmlElement('paragraph');
    block.insert(0, line.map((part) => (typeof part === 'string' ? new Y.XmlText(part) : part)));
    return block;
  }));
  return fragment;
}

/**
 * The canvas as the press reads it now.
 * @returns The graph and the readers.
 */
function canvasNow(): Parameters<typeof editConflicts>[1] {
  const doc = getDoc(docName.canvasSpace(PID, SID));
  return { graph: canvasSpace.readCanvasGraph(PID, SID), readers: { dataOf: (id) => canvasSpace.nodeDataMap(doc, id), catalog: CATALOG, firstVoiceOf: () => undefined }, busy: new Set(), recording: null };
}

/**
 * A proposal running a node again, carrying it as read now.
 * @param id - The node.
 * @returns The proposal.
 */
function rerunOf(id: string): CanvasProposal {
  const { graph, readers } = canvasNow();
  const entry = snapshotOfPick(graph, [id], readers)?.nodes[0];
  if (!entry) throw new Error('no snapshot entry');
  const { id: _id, type, locked: _locked, ...before } = nodeFieldsOf(entry);
  return { nodes: [{ existing: id, role: 'generate', type, name: before.name, rerun: true, before }], edges: [], rationale: '', spaceId: SID, spaceName: 'Poster' } as unknown as CanvasProposal;
}

/**
 * Open a node's prompt box and let it settle.
 * @param id - The node.
 * @param fragment - Its prompt.
 * @param dialogue - The speakers, on the dialogue side.
 */
async function open(id: string, fragment: Y.XmlFragment, dialogue?: { names: string[] }): Promise<void> {
  const { graph } = canvasNow();
  render(
    <PromptEditor
      fragment={fragment}
      placeholder=''
      onTextChange={vi.fn()}
      onAtMentionsChange={vi.fn()}
      references={deriveReferences(id, graph.nodes, graph.edges, new Map())}
      referenceKinds={['image']}
      mentionEmptyLabel=''
      {...(dialogue === undefined ? {} : { dialogue })}
    />,
    { wrapper: TooltipProvider },
  );
  await act(async () => {
    await new Promise((settled) => setTimeout(settled, 50));
  });
}

beforeEach(() => {
  _resetForTests();
  getDoc(docName.canvasSpace(PID, SID));
});

describe('a prompt box opening between the read and the press', () => {
  it.each([
    ['refreshes a chip to the name its source has', ({ hero, photo }: Seeded): Y.XmlFragment => {
      const prompt = fillPrompt(hero, 't2i', [['like ', chipOf(photo), ' at dusk']]);
      canvasSpace.setNodeName(PID, SID, photo, 'Front cover');
      return prompt;
    }],
    ['gives a chip its thumbnail', ({ hero, photo }: Seeded): Y.XmlFragment => fillPrompt(hero, 't2i', [['like ', chipOf(photo), ' at dusk']])],
    ['adds the spaces around a chip', ({ hero, photo }: Seeded): Y.XmlFragment => fillPrompt(hero, 't2i', [['like', chipOf(photo), 'at dusk']])],
    ['takes out a chip whose source was deleted', ({ hero, photo }: Seeded): Y.XmlFragment => {
      const prompt = fillPrompt(hero, 't2i', [['like ', chipOf(photo), ' at dusk']]);
      canvasSpace.removeElements(PID, SID, [photo], []);
      return prompt;
    }],
    ['takes out a chip whose source was unwired', ({ hero, photo }: Seeded): Y.XmlFragment => {
      const prompt = fillPrompt(hero, 't2i', [['like ', chipOf(photo), ' at dusk']]);
      canvasSpace.removeElements(PID, SID, [], ['e-cover']);
      return prompt;
    }],
    ['takes out an unwired chip that was all the prompt held', ({ hero, photo }: Seeded): Y.XmlFragment => {
      const prompt = fillPrompt(hero, 't2i', [[' ', chipOf(photo), ' ']]);
      canvasSpace.removeElements(PID, SID, [], ['e-cover']);
      return prompt;
    }],
  ])('%s, and the press lands', async (_name, seedPrompt) => {
    const seeded = seedHero();
    const prompt = seedPrompt(seeded);
    const proposal = rerunOf(seeded.hero);
    const stored = prompt.toJSON();

    await open(seeded.hero, prompt);

    expect(prompt.toJSON()).not.toBe(stored);
    expect(editConflicts(proposal, canvasNow())).toEqual([]);
  });

  it('takes a speaker\'s typed name off a dialogue line, and the press lands', async () => {
    const talk = seed('audio', { name: 'Dialogue' });
    const records = { gemini: { speakers: SPEAKERS, _stand_in_on: true } };
    canvasSpace.setNodeMode(PID, SID, talk, 'tts', 'gemini', records);
    canvasSpace.setNodeModel(PID, SID, talk, 'tts', 'gemini', records);
    const prompt = fillPrompt(talk, 'tts', [['Ava: Hi.'], ['Leo: Hello.']]);
    const proposal = rerunOf(talk);
    const stored = prompt.toJSON();

    await open(talk, prompt, { names: ['Ava', 'Leo'] });

    expect(prompt.toJSON()).not.toBe(stored);
    expect(editConflicts(proposal, canvasNow())).toEqual([]);
  });
});
