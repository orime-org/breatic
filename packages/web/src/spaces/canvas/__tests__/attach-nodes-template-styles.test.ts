// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * A node with a template style handed to the agent (inner#2196 design 4.1,
 * acceptance 12): the style's identity goes in a key of its own,
 * `templateStyles`, one entry per mode whose prompt holds a style paragraph,
 * while every mode's prompt stays the string it was, style words included.
 */

import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import type { ModelCatalog } from '@breatic/shared';

import type { CanvasNodeView } from '@web/data/yjs/canvas-space';
import { itemForPick } from '@web/spaces/canvas/attach-nodes';

const SHOT = { template: 'film-style-shot', set: 'film-styles', style: 'impasto-oil', part: 'shot', edited: true };
const ACCENT = { template: 'impact-frame-hit', set: 'impact-accents', style: 'white-flash', part: 'accent', edited: false };

/**
 * A paragraph, carrying a style when given one.
 * @param text - Its words.
 * @param templateStyle - The style attribute, stored as the editor stores it.
 * @returns The block.
 */
function paragraph(text: string, templateStyle?: unknown): Y.XmlElement {
  const block = new Y.XmlElement('paragraph');
  block.insert(0, [new Y.XmlText(text)]);
  if (templateStyle !== undefined) block.setAttribute('templateStyle', templateStyle as string);
  return block;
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

const CATALOG = { image: [], video: [], audio: [], tts: [], three_d: [], total: 0, credit_multiplier: 1 } as unknown as ModelCatalog;

/**
 * The video node's snapshot data as the agent is handed it.
 * @returns Its data.
 */
function handedData(): Record<string, unknown> {
  const doc = new Y.Doc();
  const root = doc.getMap<Y.Map<unknown>>('data');
  const prompts = new Y.Map<unknown>();
  const stored = new Y.Map<unknown>();
  root.set('v1', stored);
  stored.set('prompts', prompts);
  prompts.set('i2v', fragment(paragraph('A dock at night.'), paragraph('Thick oil paint.', SHOT)));
  prompts.set('t2v', fragment(paragraph('Two fighters.'), paragraph('A white flash.', ACCENT)));
  prompts.set('r2v', fragment(paragraph('A plain prompt.')));
  // An attribute of the wrong shape reads as none (design 4.1).
  prompts.set('multi_shot', fragment(paragraph('Not a style.', { template: 'storyboard-grid-25', set: 'film-styles', style: 'impasto-oil', part: 'still', edited: false })));
  const view = { id: 'v1', type: 'video', position: { x: 0, y: 0 }, data: { name: 'Shot', mode: 'i2v' } } as unknown as CanvasNodeView;
  const item = itemForPick({ nodes: [view], edges: [] }, ['v1'], { dataOf: (id) => root.get(id) ?? null, catalog: CATALOG, firstVoiceOf: () => undefined });
  const snapshot = item?.chip?.data_snapshot as { nodes: Array<{ data: Record<string, unknown> }> };
  return snapshot.nodes[0]?.data ?? {};
}

describe('a node with a template style handed to the agent', () => {
  it('hands each mode\'s style identity under templateStyles, only for modes with a valid style paragraph', () => {
    expect(handedData().templateStyles).toEqual({ i2v: SHOT, t2v: ACCENT });
  });

  // Unchanged by the design: each mode's prompt stays its words, style paragraph included.
  it('keeps every mode\'s prompt a string holding the style words', () => {
    expect(handedData().prompts).toEqual({
      i2v: 'A dock at night.\nThick oil paint.',
      t2v: 'Two fighters.\nA white flash.',
      r2v: 'A plain prompt.',
      multi_shot: 'Not a style.',
    });
  });
});
