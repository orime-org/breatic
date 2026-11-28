// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Changing and removing a template style from its thumbnail (inner#2196
 * design 4.2): every styled node of the template instance changes together,
 * in every mode's prompt, but only the style paragraphs of the clicked
 * template; the whole write is one canvas undo batch (`edit` to change,
 * `delete` to remove), held back entirely when any node is locked.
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
  addEdge,
  addNode,
  getCanvasUndoManager,
  getPromptFragment,
  runCanvasUndoBatch,
  setNodeLocked,
  setNodeTemplateNode,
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

const SHOT_OIL: Identity = { template: 'film-style-shot', set: 'film-styles', style: 'impasto-oil', part: 'shot' };
const STILL_OIL: Identity = { ...SHOT_OIL, part: 'still' };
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
 * A `film-style-shot` instance as a landing leaves it: the video anchor with
 * its shot words in i2v and a white flash from another template in t2v, the
 * still wired into it with its still words in i2i and plain words in t2i.
 */
function seedShotInstance(): void {
  seed('result', 'video', { mode: 'i2v' });
  seed('still', 'image', { mode: 'i2i', templateNode: { template: 'film-style-shot', key: 'still', anchor: 'result' } });
  addEdge('p', 's', { id: 'still->result', source: 'still', target: 'result', createdAt: 10_001 });
  fill('result', 'i2v', [{ text: 'The still moves.' }, { text: words('film-styles', 'impasto-oil', 'shot'), style: SHOT_OIL }, { text: 'Then rain.' }]);
  fill('result', 't2v', [{ text: 'Two fighters.' }, { text: words('impact-accents', 'white-flash', 'accent'), style: ACCENT }]);
  fill('still', 'i2i', [{ text: 'Redraw the subject.' }, { text: words('film-styles', 'impasto-oil', 'still'), style: STILL_OIL }]);
  fill('still', 't2i', [{ text: 'A plain prompt in another mode.' }]);
}

/**
 * Every prompt of the fixture instance, for before-and-after comparisons.
 * @returns The blocks by node and mode.
 */
function everyPrompt(): Record<string, Block[]> {
  return {
    'result.i2v': blocks('result', 'i2v'),
    'result.t2v': blocks('result', 't2v'),
    'still.i2i': blocks('still', 'i2i'),
    'still.t2i': blocks('still', 't2i'),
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

const WOODCUT_SHOT: Identity = { ...SHOT_OIL, style: 'expressionist-woodcut' };
const WOODCUT_STILL: Identity = { ...STILL_OIL, style: 'expressionist-woodcut' };

describe('changing a template style', () => {
  it('rewrites every styled node of the instance in the mode its style sat in, in its own part, with the words it writes', async () => {
    seedShotInstance();
    await writeTemplateStyle('p', 's', 'result', 'film-style-shot', 'expressionist-woodcut');
    expect(blocks('result', 'i2v')).toEqual([
      { text: 'The still moves.', templateStyle: null },
      { text: words('film-styles', 'expressionist-woodcut', 'shot'), templateStyle: written(WOODCUT_SHOT) },
      { text: 'Then rain.', templateStyle: null },
    ]);
    expect(blocks('still', 'i2i')).toEqual([
      { text: 'Redraw the subject.', templateStyle: null },
      { text: words('film-styles', 'expressionist-woodcut', 'still'), templateStyle: written(WOODCUT_STILL) },
    ]);
  });

  it('leaves another template\'s style and the modes without a style as they were', async () => {
    seedShotInstance();
    const before = everyPrompt();
    await writeTemplateStyle('p', 's', 'result', 'film-style-shot', 'expressionist-woodcut');
    expect(blocks('result', 't2v')).toEqual(before['result.t2v']);
    expect(blocks('still', 't2i')).toEqual(before['still.t2i']);
  });

  it('finds the whole instance from the still node too', async () => {
    seedShotInstance();
    await writeTemplateStyle('p', 's', 'still', 'film-style-shot', 'expressionist-woodcut');
    expect(blocks('result', 'i2v')[1]).toEqual({ text: words('film-styles', 'expressionist-woodcut', 'shot'), templateStyle: written(WOODCUT_SHOT) });
    expect(blocks('still', 'i2i')[1]).toEqual({ text: words('film-styles', 'expressionist-woodcut', 'still'), templateStyle: written(WOODCUT_STILL) });
  });

  it('changes only the clicked template\'s paragraphs on a node that holds two templates\' styles', async () => {
    seedShotInstance();
    const before = everyPrompt();
    await writeTemplateStyle('p', 's', 'result', 'impact-frame-hit', 'black-flash');
    expect(blocks('result', 't2v')).toEqual([
      { text: 'Two fighters.', templateStyle: null },
      { text: words('impact-accents', 'black-flash', 'accent'), templateStyle: written({ ...ACCENT, style: 'black-flash' }) },
    ]);
    expect(blocks('result', 'i2v')).toEqual(before['result.i2v']);
    expect(blocks('still', 'i2i')).toEqual(before['still.i2i']);
  });

  it('replaces an edited style split over two paragraphs with one paragraph in the first one\'s place', async () => {
    seed('solo', 'image', { mode: 'i2i' });
    const edited = { ...STILL_OIL, template: 'film-style-still' };
    fill('solo', 'i2i', [{ text: 'Redraw.' }, { text: 'Thick oil', style: edited }, { text: 'paint, mine.', style: edited }, { text: 'After.' }]);
    await writeTemplateStyle('p', 's', 'solo', 'film-style-still', 'expressionist-woodcut');
    expect(blocks('solo', 'i2i')).toEqual([
      { text: 'Redraw.', templateStyle: null },
      { text: words('film-styles', 'expressionist-woodcut', 'still'), templateStyle: written({ ...WOODCUT_STILL, template: 'film-style-still' }) },
      { text: 'After.', templateStyle: null },
    ]);
  });

  it('changes only the node itself when no instance is found around it', async () => {
    seedShotInstance();
    seed('loose', 'image', { mode: 'i2i', templateNode: { template: 'film-style-shot', key: 'still', anchor: 'gone' } });
    fill('loose', 'i2i', [{ text: words('film-styles', 'impasto-oil', 'still'), style: STILL_OIL }]);
    const before = everyPrompt();
    await writeTemplateStyle('p', 's', 'loose', 'film-style-shot', 'expressionist-woodcut');
    expect(blocks('loose', 'i2i')).toEqual([{ text: words('film-styles', 'expressionist-woodcut', 'still'), templateStyle: written(WOODCUT_STILL) }]);
    expect(everyPrompt()).toEqual(before);
  });

  it('finds the whole instance when the anchor keeps the mark of another template it was made by', async () => {
    // A template applied on a node another template made leaves that node's mark as it was.
    seedShotInstance();
    setNodeTemplateNode('p', 's', 'result', { template: 'mv-full', key: 'section-2' });
    for (const from of ['result', 'still'] as const) {
      const style = from === 'result' ? 'expressionist-woodcut' : 'impasto-oil';
      expect(await writeTemplateStyle('p', 's', from, 'film-style-shot', style)).toBe(true);
      expect(blocks('result', 'i2v')[1]).toEqual({ text: words('film-styles', style, 'shot'), templateStyle: written({ ...SHOT_OIL, style }) });
      expect(blocks('still', 'i2i')[1]).toEqual({ text: words('film-styles', style, 'still'), templateStyle: written({ ...STILL_OIL, style }) });
    }
  });

  it('takes as the anchor only a node holding the template\'s style, not another video the still also feeds', async () => {
    // A wired still records no anchor; the plain video it also feeds is wired first.
    seed('plain', 'video', { mode: 'i2v' });
    seed('result', 'video', { mode: 'i2v' });
    seed('still', 'image', { mode: 'i2i', templateNode: { template: 'film-style-shot', key: 'still' } });
    addEdge('p', 's', { id: 'still->plain', source: 'still', target: 'plain', createdAt: 10_000 });
    addEdge('p', 's', { id: 'still->result', source: 'still', target: 'result', createdAt: 10_001 });
    fill('plain', 'i2v', [{ text: 'Another use of the still.' }]);
    fill('result', 'i2v', [{ text: 'The still moves.' }, { text: words('film-styles', 'impasto-oil', 'shot'), style: SHOT_OIL }]);
    fill('still', 'i2i', [{ text: 'Redraw the subject.' }, { text: words('film-styles', 'impasto-oil', 'still'), style: STILL_OIL }]);
    expect(await writeTemplateStyle('p', 's', 'still', 'film-style-shot', 'expressionist-woodcut')).toBe(true);
    expect(blocks('result', 'i2v')[1]).toEqual({ text: words('film-styles', 'expressionist-woodcut', 'shot'), templateStyle: written(WOODCUT_SHOT) });
    expect(blocks('still', 'i2i')[1]).toEqual({ text: words('film-styles', 'expressionist-woodcut', 'still'), templateStyle: written(WOODCUT_STILL) });
    expect(blocks('plain', 'i2v')).toEqual([{ text: 'Another use of the still.', templateStyle: null }]);
  });

  it('writes the whole instance in one canvas undo batch of kind edit', async () => {
    seedShotInstance();
    vi.mocked(runCanvasUndoBatch).mockClear();
    await writeTemplateStyle('p', 's', 'result', 'film-style-shot', 'expressionist-woodcut');
    expect(vi.mocked(runCanvasUndoBatch)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(runCanvasUndoBatch).mock.calls[0]?.slice(0, 3)).toEqual(['p', 's', expect.objectContaining({ kind: 'edit' })]);
  });

  it('is taken back by one canvas undo, every node at once, and the words typed before it stay', async () => {
    seedShotInstance();
    fill('result', 'i2v', [{ text: 'Typed before the change.' }]);
    const before = everyPrompt();
    const steps = undoManager().undoStack.length;
    await writeTemplateStyle('p', 's', 'result', 'film-style-shot', 'expressionist-woodcut');
    expect(undoManager().undoStack.length).toBe(steps + 1);
    undoManager().undo();
    expect(everyPrompt()).toEqual(before);
    expect(blocks('result', 'i2v').at(-1)).toEqual({ text: 'Typed before the change.', templateStyle: null });
  });

  it('changes nothing, warns once and answers that it wrote nothing when any node of the instance is locked', async () => {
    seedShotInstance();
    setNodeLocked('p', 's', 'still', true);
    const before = everyPrompt();
    expect(await writeTemplateStyle('p', 's', 'result', 'film-style-shot', 'expressionist-woodcut')).toBe(false);
    expect(everyPrompt()).toEqual(before);
    expect(vi.mocked(warnNodeGate)).toHaveBeenCalledTimes(1);
  });
});

describe('removing a template style', () => {
  it('deletes the clicked template\'s style paragraphs from every node of the instance and keeps everything else', async () => {
    seedShotInstance();
    const before = everyPrompt();
    await writeTemplateStyle('p', 's', 'result', 'film-style-shot');
    expect(blocks('result', 'i2v')).toEqual([
      { text: 'The still moves.', templateStyle: null },
      { text: 'Then rain.', templateStyle: null },
    ]);
    expect(blocks('still', 'i2i')).toEqual([{ text: 'Redraw the subject.', templateStyle: null }]);
    expect(blocks('result', 't2v')).toEqual(before['result.t2v']);
    expect(blocks('still', 't2i')).toEqual(before['still.t2i']);
  });

  it('writes in one canvas undo batch of kind delete, taken back by one undo', async () => {
    seedShotInstance();
    const before = everyPrompt();
    const steps = undoManager().undoStack.length;
    vi.mocked(runCanvasUndoBatch).mockClear();
    await writeTemplateStyle('p', 's', 'still', 'film-style-shot');
    expect(vi.mocked(runCanvasUndoBatch)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(runCanvasUndoBatch).mock.calls[0]?.slice(0, 3)).toEqual(['p', 's', expect.objectContaining({ kind: 'delete' })]);
    expect(undoManager().undoStack.length).toBe(steps + 1);
    undoManager().undo();
    expect(everyPrompt()).toEqual(before);
  });

  it('removes nothing and warns once when any node of the instance is locked', async () => {
    seedShotInstance();
    setNodeLocked('p', 's', 'result', true);
    const before = everyPrompt();
    await writeTemplateStyle('p', 's', 'still', 'film-style-shot');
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
    seedShotInstance();
    const local = getDoc(docName.canvasSpace('p', 's'));
    const peer = new Y.Doc();
    Y.applyUpdate(peer, Y.encodeStateAsUpdate(local));
    // The collaborator types into the plain paragraph while the change is made here.
    const first = peerPrompt(peer, 'result', 'i2v').get(0) as Y.XmlElement;
    (first.get(0) as Y.XmlText).insert(0, 'Slowly, ');
    await writeTemplateStyle('p', 's', 'result', 'film-style-shot', 'expressionist-woodcut');
    Y.applyUpdate(peer, Y.encodeStateAsUpdate(local, Y.encodeStateVector(peer)));
    Y.applyUpdate(local, Y.encodeStateAsUpdate(peer, Y.encodeStateVector(local)));
    const expected = [
      { text: 'Slowly, The still moves.', templateStyle: null },
      { text: words('film-styles', 'expressionist-woodcut', 'shot'), templateStyle: written(WOODCUT_SHOT) },
      { text: 'Then rain.', templateStyle: null },
    ];
    expect(blocksOf(peerPrompt(peer, 'result', 'i2v'))).toEqual(expected);
    expect(blocks('result', 'i2v')).toEqual(expected);
    expect(blocksOf(peerPrompt(peer, 'still', 'i2i'))[1]).toEqual({ text: words('film-styles', 'expressionist-woodcut', 'still'), templateStyle: written(WOODCUT_STILL) });
  });
});

describe('the paragraphs a change or a removal never touches', () => {
  it('keeps every paragraph without the clicked template\'s style, in order, words and attributes alike', async () => {
    const paragraphs = fc.array(fc.string({ minLength: 1, maxLength: 12 }), { maxLength: 4 });
    await fc.assert(
      fc.asyncProperty(paragraphs, paragraphs, fc.boolean(), fc.boolean(), async (above, below, remove, accentToo) => {
        _resetForTests();
        seed('solo', 'video', { mode: 'i2v' });
        const style = { ...SHOT_OIL, template: 'film-style-shot' };
        fill('solo', 'i2v', [
          ...above.map((text) => ({ text })),
          { text: words('film-styles', 'impasto-oil', 'shot'), style },
          ...below.map((text) => ({ text })),
          ...(accentToo ? [{ text: words('impact-accents', 'white-flash', 'accent'), style: ACCENT }] : []),
        ]);
        const untouched = (list: Block[]): Block[] =>
          list.filter((block) => (block.templateStyle as Identity | null)?.template !== 'film-style-shot');
        const before = untouched(blocks('solo', 'i2v'));
        if (remove) await writeTemplateStyle('p', 's', 'solo', 'film-style-shot');
        else await writeTemplateStyle('p', 's', 'solo', 'film-style-shot', 'expressionist-woodcut');
        const after = blocks('solo', 'i2v');
        expect(untouched(after)).toEqual(before);
        expect(after.filter((block) => (block.templateStyle as Identity | null)?.template === 'film-style-shot')).toHaveLength(remove ? 0 : 1);
      }),
      { numRuns: 30 },
    );
  });
});
