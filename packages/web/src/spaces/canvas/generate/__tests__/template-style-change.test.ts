// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Changing and removing a template style from its thumbnail (inner#2196
 * design 4.2): the clicked node's style paragraphs of the clicked template
 * change, in every mode's prompt; every styled template has one styled node
 * (inner#2274), so no other node is written. The write is one canvas undo
 * batch (`edit` to change, `delete` to remove), held back when the node is
 * locked.
 *
 * These cases run on a real canvas-space document. The functions under test
 * are named here by this test (design 4.2 names none):
 * `writeTemplateStyle(projectId, spaceId, nodeId, template, style?)`, which
 * changes the style to the one given or, given none, removes it, exported from
 * `use-apply-template.ts` beside the apply it follows.
 */

import fc from 'fast-check';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';

import { CANVAS_NODES_KEY, mergeLocaleMessages, setLocaleMessages, t, templateStyleKey } from '@breatic/shared';
import en from '@locales/en.json';
import stylesEn from '@locales/template-styles/en.json';

vi.mock('@web/lib/toast', () => ({
  toast: { error: vi.fn(), info: vi.fn(), warning: vi.fn(), success: vi.fn() },
}));
vi.mock('@web/spaces/canvas/node-gate-toast', () => ({ warnNodeGate: vi.fn() }));
vi.mock('@web/spaces/canvas/generate/template-style-messages', () => ({ ensureTemplateStyleMessages: vi.fn(() => Promise.resolve(true)) }));
vi.mock('@web/data/yjs/canvas-space', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@web/data/yjs/canvas-space')>();
  return { ...actual, runCanvasUndoBatch: vi.fn(actual.runCanvasUndoBatch) };
});

import {
  addNode,
  getCanvasUndoManager,
  getPromptFragment,
  runCanvasUndoBatch,
  setNodeLocked,
} from '@web/data/yjs/canvas-space';
import { _resetForTests, docName, getDoc } from '@web/data/yjs/manager';
import { warnNodeGate } from '@web/spaces/canvas/node-gate-toast';
import { writeTemplateStyle } from '@web/spaces/canvas/generate/use-apply-template';

/** A style's identity; the attribute stores it with the words it was written with. */
interface Identity {
  template: string;
  set: string;
  style: string;
  part: string;
}

/** One block of a prompt as these cases read it. */
interface Block {
  text: string;
  templateStyle: unknown;
}

/** What an editor's own typing is tagged with: anything but the canvas undo origin. */
const TYPING = 'prompt-editor-typing';

const STILL_OIL: Identity = { template: 'film-style-still', set: 'film-styles', style: 'impasto-oil', part: 'still' };
const ACCENT: Identity = { template: 'impact-frame-hit', set: 'impact-accents', style: 'white-flash', part: 'accent' };

/**
 * The words of one part of one style, in the current locale.
 * @param set - The set.
 * @param style - The style.
 * @param part - The part.
 * @returns The words.
 */
function words(set: string, style: string, part: string): string {
  return t(templateStyleKey(set, style, part));
}

/**
 * The attribute a change writes for a style: its identity and its words in the current locale.
 * @param identity - The style's identity.
 * @returns The attribute.
 */
function written(identity: Identity): Identity & { words: string } {
  return { ...identity, words: words(identity.set, identity.style, identity.part) };
}

/**
 * Seeds a node on the real canvas-space document.
 * @param id - Node id.
 * @param type - Node type.
 * @param extra - Further data fields.
 */
function seed(id: string, type: 'image' | 'video', extra: Record<string, unknown> = {}): void {
  addNode('p', 's', {
    id,
    type,
    position: { x: 0, y: 0 },
    data: { name: id, createdAt: 1000, createdBy: 'u1', locked: false, attachments: [], ...extra },
  } as Parameters<typeof addNode>[2]);
}

/**
 * The prompt of one node in one mode.
 * @param id - The node.
 * @param mode - The mode.
 * @returns Its fragment.
 */
function prompt(id: string, mode: string): Y.XmlFragment {
  const fragment = getPromptFragment('p', 's', id, mode);
  if (fragment === null) throw new Error(`no ${mode} prompt on ${id}`);
  return fragment;
}

/**
 * Writes blocks into a prompt as the user's typing does: outside the canvas undo stack.
 * @param id - The node.
 * @param mode - The mode.
 * @param blocks - Each paragraph's words and style; a styled one records its own words as written.
 */
function fill(id: string, mode: string, blocks: ReadonlyArray<{ text: string; style?: Identity }>): void {
  const fragment = prompt(id, mode);
  (fragment.doc as Y.Doc).transact(() => {
    fragment.insert(
      fragment.length,
      blocks.map(({ text, style }) => {
        const paragraph = new Y.XmlElement('paragraph');
        if (text.length > 0) paragraph.insert(0, [new Y.XmlText(text)]);
        if (style !== undefined) paragraph.setAttribute('templateStyle', { ...style, words: text } as unknown as string);
        return paragraph;
      }),
    );
  }, TYPING);
}

/**
 * Each paragraph of a prompt as its words and its style attribute.
 * @param fragment - The prompt.
 * @returns One entry per block.
 */
function blocksOf(fragment: Y.XmlFragment): Block[] {
  return fragment.toArray().map((block) => {
    const element = block as Y.XmlElement;
    const text = element.toArray().map((child) => (child instanceof Y.XmlText ? child.toString() : '')).join('');
    const templateStyle: unknown = element.getAttribute('templateStyle');
    return { text, templateStyle: templateStyle ?? null };
  });
}

/**
 * The blocks of one node's prompt in one mode.
 * @param id - The node.
 * @param mode - The mode.
 * @returns Its blocks.
 */
function blocks(id: string, mode: string): Block[] {
  return blocksOf(prompt(id, mode));
}

/**
 * The canvas undo manager of the fixture Space.
 * @returns It.
 */
function undoManager(): Y.UndoManager {
  const name = docName.canvasSpace('p', 's');
  return getCanvasUndoManager(getDoc(name), name);
}

/**
 * A node holding a film style in two modes' prompts with the user's words
 * around it, a white flash from another template in a third, a plain fourth,
 * and a second node holding the same template's style.
 */
function seedStill(): void {
  seed('still', 'video', { mode: 't2v' });
  seed('other', 'image', { mode: 't2i' });
  fill('still', 't2v', [{ text: 'A lighthouse.' }, { text: words('film-styles', 'impasto-oil', 'still'), style: STILL_OIL }, { text: 'Then rain.' }]);
  fill('still', 'i2v', [{ text: 'Redraw it.' }, { text: words('film-styles', 'impasto-oil', 'still'), style: STILL_OIL }]);
  fill('still', 'ref', [{ text: 'Two fighters.' }, { text: words('impact-accents', 'white-flash', 'accent'), style: ACCENT }]);
  fill('still', 'first_last', [{ text: 'A plain prompt in another mode.' }]);
  fill('other', 't2i', [{ text: 'A harbour.' }, { text: words('film-styles', 'impasto-oil', 'still'), style: STILL_OIL }]);
}

/**
 * Every prompt of the fixture, for before-and-after comparisons.
 * @returns The blocks by node and mode.
 */
function everyPrompt(): Record<string, Block[]> {
  return {
    'still.t2v': blocks('still', 't2v'),
    'still.i2v': blocks('still', 'i2v'),
    'still.ref': blocks('still', 'ref'),
    'still.first_last': blocks('still', 'first_last'),
    'other.t2i': blocks('other', 't2i'),
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  _resetForTests();
  mergeLocaleMessages('en', stylesEn as Record<string, unknown>);
});

afterEach(() => {
  setLocaleMessages('en', en as Record<string, unknown>);
});

const WOODCUT: Identity = { ...STILL_OIL, style: 'expressionist-woodcut' };

describe('changing a template style', () => {
  it('rewrites the style paragraph in every mode of the clicked node, with the words of the picked style', async () => {
    seedStill();
    await writeTemplateStyle('p', 's', 'still', 'film-style-still', 'expressionist-woodcut');
    expect(blocks('still', 't2v')).toEqual([
      { text: 'A lighthouse.', templateStyle: null },
      { text: words('film-styles', 'expressionist-woodcut', 'still'), templateStyle: written(WOODCUT) },
      { text: 'Then rain.', templateStyle: null },
    ]);
    expect(blocks('still', 'i2v')).toEqual([
      { text: 'Redraw it.', templateStyle: null },
      { text: words('film-styles', 'expressionist-woodcut', 'still'), templateStyle: written(WOODCUT) },
    ]);
  });

  it('leaves another template\'s style, the modes without a style and every other node as they were', async () => {
    seedStill();
    const before = everyPrompt();
    await writeTemplateStyle('p', 's', 'still', 'film-style-still', 'expressionist-woodcut');
    expect(blocks('still', 'ref')).toEqual(before['still.ref']);
    expect(blocks('still', 'first_last')).toEqual(before['still.first_last']);
    expect(blocks('other', 't2i')).toEqual(before['other.t2i']);
  });

  it('changes only the clicked template\'s paragraphs on a node that holds two templates\' styles', async () => {
    seedStill();
    const before = everyPrompt();
    await writeTemplateStyle('p', 's', 'still', 'impact-frame-hit', 'black-flash');
    expect(blocks('still', 'ref')).toEqual([
      { text: 'Two fighters.', templateStyle: null },
      { text: words('impact-accents', 'black-flash', 'accent'), templateStyle: written({ ...ACCENT, style: 'black-flash' }) },
    ]);
    expect(blocks('still', 't2v')).toEqual(before['still.t2v']);
  });

  it('replaces an edited style split over two paragraphs with one paragraph in the first one\'s place', async () => {
    seed('solo', 'image', { mode: 't2i' });
    fill('solo', 't2i', [{ text: 'Draw.' }, { text: 'Thick oil', style: STILL_OIL }, { text: 'paint, mine.', style: STILL_OIL }, { text: 'After.' }]);
    await writeTemplateStyle('p', 's', 'solo', 'film-style-still', 'expressionist-woodcut');
    expect(blocks('solo', 't2i')).toEqual([
      { text: 'Draw.', templateStyle: null },
      { text: words('film-styles', 'expressionist-woodcut', 'still'), templateStyle: written(WOODCUT) },
      { text: 'After.', templateStyle: null },
    ]);
  });

  it('writes in one canvas undo batch of kind edit', async () => {
    seedStill();
    vi.mocked(runCanvasUndoBatch).mockClear();
    await writeTemplateStyle('p', 's', 'still', 'film-style-still', 'expressionist-woodcut');
    expect(vi.mocked(runCanvasUndoBatch)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(runCanvasUndoBatch).mock.calls[0]?.slice(0, 3)).toEqual(['p', 's', expect.objectContaining({ kind: 'edit' })]);
  });

  it('is taken back by one canvas undo, and the words typed before it stay', async () => {
    seedStill();
    fill('still', 't2v', [{ text: 'Typed before the change.' }]);
    const before = everyPrompt();
    const steps = undoManager().undoStack.length;
    await writeTemplateStyle('p', 's', 'still', 'film-style-still', 'expressionist-woodcut');
    expect(undoManager().undoStack.length).toBe(steps + 1);
    undoManager().undo();
    expect(everyPrompt()).toEqual(before);
    expect(blocks('still', 't2v').at(-1)).toEqual({ text: 'Typed before the change.', templateStyle: null });
  });

  it('changes nothing, warns once and answers that it wrote nothing when the node is locked', async () => {
    seedStill();
    setNodeLocked('p', 's', 'still', true);
    const before = everyPrompt();
    expect(await writeTemplateStyle('p', 's', 'still', 'film-style-still', 'expressionist-woodcut')).toBe(false);
    expect(everyPrompt()).toEqual(before);
    expect(vi.mocked(warnNodeGate)).toHaveBeenCalledTimes(1);
  });

  it('writes a locked other node\'s style no matter, as it is not the clicked one', async () => {
    seedStill();
    setNodeLocked('p', 's', 'other', true);
    expect(await writeTemplateStyle('p', 's', 'still', 'film-style-still', 'expressionist-woodcut')).toBe(true);
    expect(vi.mocked(warnNodeGate)).not.toHaveBeenCalled();
  });
});

describe('removing a template style', () => {
  it('deletes the clicked template\'s style paragraphs from every mode of the node and keeps everything else', async () => {
    seedStill();
    const before = everyPrompt();
    await writeTemplateStyle('p', 's', 'still', 'film-style-still');
    expect(blocks('still', 't2v')).toEqual([
      { text: 'A lighthouse.', templateStyle: null },
      { text: 'Then rain.', templateStyle: null },
    ]);
    expect(blocks('still', 'i2v')).toEqual([{ text: 'Redraw it.', templateStyle: null }]);
    expect(blocks('still', 'ref')).toEqual(before['still.ref']);
    expect(blocks('other', 't2i')).toEqual(before['other.t2i']);
  });

  it('writes in one canvas undo batch of kind delete, taken back by one undo', async () => {
    seedStill();
    const before = everyPrompt();
    const steps = undoManager().undoStack.length;
    vi.mocked(runCanvasUndoBatch).mockClear();
    await writeTemplateStyle('p', 's', 'still', 'film-style-still');
    expect(vi.mocked(runCanvasUndoBatch)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(runCanvasUndoBatch).mock.calls[0]?.slice(0, 3)).toEqual(['p', 's', expect.objectContaining({ kind: 'delete' })]);
    expect(undoManager().undoStack.length).toBe(steps + 1);
    undoManager().undo();
    expect(everyPrompt()).toEqual(before);
  });

  it('removes nothing and warns once when the node is locked', async () => {
    seedStill();
    setNodeLocked('p', 's', 'still', true);
    const before = everyPrompt();
    await writeTemplateStyle('p', 's', 'still', 'film-style-still');
    expect(everyPrompt()).toEqual(before);
    expect(vi.mocked(warnNodeGate)).toHaveBeenCalledTimes(1);
  });
});

describe('a style change seen by a collaborator', () => {
  /**
   * The prompt of a node in a mode, read from another client's copy of the Space.
   * @param doc - That client's document.
   * @param id - The node.
   * @param mode - The mode.
   * @returns Its fragment.
   */
  function peerPrompt(doc: Y.Doc, id: string, mode: string): Y.XmlFragment {
    const node = doc.getMap<Y.Map<unknown>>(CANVAS_NODES_KEY).get(id);
    const data = node?.get('data') as Y.Map<unknown> | undefined;
    const prompts = data?.get('prompts') as Y.Map<unknown> | undefined;
    return prompts?.get(mode) as Y.XmlFragment;
  }

  it('reaches the other client with the identity, and the words the other client typed meanwhile stay', async () => {
    seedStill();
    const local = getDoc(docName.canvasSpace('p', 's'));
    const peer = new Y.Doc();
    Y.applyUpdate(peer, Y.encodeStateAsUpdate(local));
    // The collaborator types into the plain paragraph while the change is made here.
    const first = peerPrompt(peer, 'still', 't2v').get(0) as Y.XmlElement;
    (first.get(0) as Y.XmlText).insert(0, 'At dawn, ');
    await writeTemplateStyle('p', 's', 'still', 'film-style-still', 'expressionist-woodcut');
    Y.applyUpdate(peer, Y.encodeStateAsUpdate(local, Y.encodeStateVector(peer)));
    Y.applyUpdate(local, Y.encodeStateAsUpdate(peer, Y.encodeStateVector(local)));
    const expected = [
      { text: 'At dawn, A lighthouse.', templateStyle: null },
      { text: words('film-styles', 'expressionist-woodcut', 'still'), templateStyle: written(WOODCUT) },
      { text: 'Then rain.', templateStyle: null },
    ];
    expect(blocksOf(peerPrompt(peer, 'still', 't2v'))).toEqual(expected);
    expect(blocks('still', 't2v')).toEqual(expected);
  });
});

describe('the paragraphs a change or a removal never touches', () => {
  it('keeps every paragraph without the clicked template\'s style, in order, words and attributes alike', async () => {
    const paragraphs = fc.array(fc.string({ minLength: 1, maxLength: 12 }), { maxLength: 4 });
    await fc.assert(
      fc.asyncProperty(paragraphs, paragraphs, fc.boolean(), fc.boolean(), async (above, below, remove, accentToo) => {
        _resetForTests();
        seed('solo', 'image', { mode: 't2i' });
        fill('solo', 't2i', [
          ...above.map((text) => ({ text })),
          { text: words('film-styles', 'impasto-oil', 'still'), style: STILL_OIL },
          ...below.map((text) => ({ text })),
          ...(accentToo ? [{ text: words('impact-accents', 'white-flash', 'accent'), style: ACCENT }] : []),
        ]);
        const untouched = (list: Block[]): Block[] =>
          list.filter((block) => (block.templateStyle as Identity | null)?.template !== 'film-style-still');
        const before = untouched(blocks('solo', 't2i'));
        if (remove) await writeTemplateStyle('p', 's', 'solo', 'film-style-still');
        else await writeTemplateStyle('p', 's', 'solo', 'film-style-still', 'expressionist-woodcut');
        const after = blocks('solo', 't2i');
        expect(untouched(after)).toEqual(before);
        expect(after.filter((block) => (block.templateStyle as Identity | null)?.template === 'film-style-still')).toHaveLength(remove ? 0 : 1);
      }),
      { numRuns: 30 },
    );
  });
});
