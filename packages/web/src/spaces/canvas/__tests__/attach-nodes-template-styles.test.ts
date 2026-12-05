// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * A node with a template style handed to the agent (inner#2196 design 4.1,
 * acceptance 12): the style's identity goes in a key of its own,
 * `templateStyles`, one entry per mode whose prompt holds a style paragraph,
 * while every mode's prompt stays the string it was, style words included.
 * Whether the style was edited is read from the paragraph's words against the
 * words the record was written with, never stored (design 4.2).
 */

import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import type { ModelCatalog } from '@breatic/shared';

import type { CanvasNodeView } from '@web/data/yjs/canvas-space';
import { itemForPick } from '@web/spaces/canvas/attach-nodes';

/** A record of a template taken out (inner#2274): it reads as no style. */
const OLD_SHOT = { template: 'film-style-shot', set: 'film-styles', style: 'impasto-oil', part: 'shot' };
const ACCENT = { template: 'impact-frame-hit', set: 'impact-accents', style: 'white-flash', part: 'accent' };
const STILL = { template: 'film-style-still', set: 'film-styles', style: 'impasto-oil', part: 'still' };

/**
 * A paragraph, carrying a style when given one.
 * @param text - Its words.
 * @param templateStyle - The style attribute, stored as the editor stores it.
 * @returns The block.
 */
function paragraph(text: string, templateStyle?: unknown): Y.XmlElement {
  const block = new Y.XmlElement('paragraph');
  if (text.length > 0) block.insert(0, [new Y.XmlText(text)]);
  if (templateStyle !== undefined) block.setAttribute('templateStyle', templateStyle as string);
  return block;
}

const CATALOG = { image: [], video: [], audio: [], tts: [], three_d: [], total: 0, credit_multiplier: 1 } as unknown as ModelCatalog;

/**
 * A paragraph holding a reference chip after its words, as the editor stores one.
 * @param text - The words before the chip.
 * @param templateStyle - The style attribute.
 * @returns The block.
 */
function paragraphWithReference(text: string, templateStyle: unknown): Y.XmlElement {
  const block = paragraph(text, templateStyle);
  const chip = new Y.XmlElement('referenceMention');
  chip.setAttribute('refId', 'e->v1');
  block.insert(block.length, [chip]);
  return block;
}

/**
 * A node stored in a canvas document, with each mode's prompt holding the given blocks.
 * @param type - The node's type.
 * @param byMode - Each mode's blocks.
 * @returns Each mode's prompt as stored, and a reader of the node's data as the agent is handed it.
 */
function storedNode(type: string, byMode: Record<string, Y.XmlElement[]>): { prompts: Record<string, Y.XmlFragment>; handed: () => Record<string, unknown> } {
  const doc = new Y.Doc();
  const root = doc.getMap<Y.Map<unknown>>('data');
  const prompts = new Y.Map<unknown>();
  const stored = new Y.Map<unknown>();
  root.set('v1', stored);
  stored.set('prompts', prompts);
  const out: Record<string, Y.XmlFragment> = {};
  for (const [mode, blocks] of Object.entries(byMode)) {
    prompts.set(mode, new Y.XmlFragment());
    const prompt = prompts.get(mode) as Y.XmlFragment;
    prompt.insert(0, blocks);
    out[mode] = prompt;
  }
  const view = { id: 'v1', type, position: { x: 0, y: 0 }, data: { name: 'Shot', mode: Object.keys(byMode)[0] } } as unknown as CanvasNodeView;
  return {
    prompts: out,
    handed: () => {
      const item = itemForPick({ nodes: [view], edges: [] }, ['v1'], { dataOf: (id) => root.get(id) ?? null, catalog: CATALOG, firstVoiceOf: () => undefined });
      const snapshot = item?.chip?.data_snapshot as { nodes: Array<{ data: Record<string, unknown> }> };
      return snapshot.nodes[0]?.data ?? {};
    },
  };
}

/**
 * A video node's snapshot data as the agent is handed it: one mode with its
 * style words as written, one with them typed over, one plain, one malformed.
 * @returns Its data.
 */
function handedData(): Record<string, unknown> {
  return storedNode('video', {
    i2v: [paragraph('A dock at night.'), paragraph('Thick oil paint.', { ...STILL, words: 'Thick oil paint.' })],
    ref: [paragraph('A slow push.', { ...OLD_SHOT, words: 'A slow push.' })],
    t2v: [paragraph('Two fighters.'), paragraph('A white flash. Twice.', { ...ACCENT, words: 'A white flash.' })],
    r2v: [paragraph('A plain prompt.')],
    // An attribute of the wrong shape reads as none (design 4.1).
    multi_shot: [paragraph('Not a style.', { template: 'storyboard-grid-25', set: 'film-styles', style: 'impasto-oil', part: 'still', words: 'Not a style.' })],
  }).handed();
}

/**
 * An image node whose prompt is a plain paragraph and then this style paragraph.
 * @param block - Its style paragraph.
 * @returns Its stored prompt, and a reader of what `templateStyles` holds for its mode.
 */
function styledImage(block: Y.XmlElement): { prompt: Y.XmlFragment; style: () => unknown } {
  const node = storedNode('image', { i2i: [paragraph('Redraw.'), block] });
  return { prompt: node.prompts.i2i as Y.XmlFragment, style: () => (node.handed().templateStyles as Record<string, unknown> | undefined)?.i2i };
}

/**
 * The style an image node with this style paragraph hands the agent.
 * @param block - Its style paragraph.
 * @returns What `templateStyles` holds for its mode.
 */
function handedStyle(block: Y.XmlElement): unknown {
  return styledImage(block).style();
}

describe('a node with a template style handed to the agent', () => {
  it('hands each mode\'s style identity under templateStyles, only for modes with a valid style paragraph', () => {
    expect(handedData().templateStyles).toEqual({ i2v: { ...STILL, edited: false }, t2v: { ...ACCENT, edited: true } });
  });

  it('hands the identity and whether it was edited, never the words it was written with', () => {
    const handed = handedStyle(paragraph('Thick oil paint.', { ...STILL, words: 'Thick oil paint.' }));
    expect(handed).toEqual({ ...STILL, edited: false });
    expect(Object.keys(handed as object)).not.toContain('words');
  });

  it('reads edited from the words now in the paragraph: just written, typed over, typed back', () => {
    const { prompt, style } = styledImage(paragraph('Thick oil paint.', { ...STILL, words: 'Thick oil paint.' }));
    const words = (prompt.get(1) as Y.XmlElement).get(0) as Y.XmlText;
    expect(style()).toEqual({ ...STILL, edited: false });
    words.insert(words.length, ' Gold.');
    expect(style()).toEqual({ ...STILL, edited: true });
    words.delete('Thick oil paint.'.length, ' Gold.'.length);
    expect(style()).toEqual({ ...STILL, edited: false });
  });

  it('counts a reference put in the paragraph as an edit', () => {
    expect(handedStyle(paragraphWithReference('Thick oil paint.', { ...STILL, words: 'Thick oil paint.' }))).toEqual({ ...STILL, edited: true });
  });

  it('judges by the words it was written with, whatever language the page is in now', () => {
    // Written in Chinese, read on a page now in English: still the words written.
    expect(handedStyle(paragraph('厚涂油画。', { ...STILL, words: '厚涂油画。' }))).toEqual({ ...STILL, edited: false });
  });

  // Unchanged by the design: each mode's prompt stays its words, style paragraph included.
  it('keeps every mode\'s prompt a string holding the style words', () => {
    expect(handedData().prompts).toEqual({
      i2v: 'A dock at night.\nThick oil paint.',
      t2v: 'Two fighters.\nA white flash. Twice.',
      r2v: 'A plain prompt.',
      multi_shot: 'Not a style.',
      ref: 'A slow push.',
    });
  });
});
