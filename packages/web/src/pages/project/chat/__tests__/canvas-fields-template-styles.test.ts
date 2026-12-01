// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * A template style's identity on an over-limit canvas (inner#2196 design 4.1,
 * acceptance 21): `templateStyles` is an identity field, so the slim and the
 * cut-text levels both keep it whole, and it is never a text to cut.
 */

import { describe, expect, it } from 'vitest';

import { FIELD_RULES, fitPartsOf } from '@web/pages/project/chat/canvas-fields';
import { fitCanvas, fitNodeOf } from '@web/pages/project/chat/canvas-fit';

const STYLES = {
  i2v: { template: 'film-style-still', set: 'film-styles', style: 'impasto-oil', part: 'still', edited: false },
  t2v: { template: 'impact-frame-hit', set: 'impact-accents', style: 'white-flash', part: 'accent', edited: true },
};

const LONG = 'Thick oil paint laid with a palette knife. '.repeat(60);

/**
 * A video node entry as the snapshot hands it over.
 * @returns The entry.
 */
function shot(): Record<string, unknown> & { id: string } {
  return {
    id: 'v1',
    type: 'video',
    position: { x: 0, y: 0 },
    data: { name: 'Shot', createdAt: 1, createdBy: 'u1', mode: 'i2v', prompts: { i2v: LONG, t2v: 'Two fighters.' }, templateStyles: STYLES },
  };
}

describe('templateStyles on an over-limit canvas', () => {
  it('is an identity field', () => {
    expect((FIELD_RULES as Record<string, unknown>).templateStyles).toBe('identity');
  });

  it('stays whole in the slim entry and is no text to cut', () => {
    const { slim, texts } = fitPartsOf(shot(), undefined);
    expect((slim.data as Record<string, unknown>).templateStyles).toEqual(STYLES);
    expect(texts.map((text) => text.path.join('.'))).toEqual(['data.prompts.i2v']);
  });

  it('is still handed over once the prompt is cut', () => {
    const input = { nodes: [fitNodeOf(shot(), {}, false)], edges: [] };
    const slimLength = JSON.stringify({ edges: [], nodes: [input.nodes[0]?.slim] }).length;
    const out = fitCanvas(input, slimLength - 400);
    expect(out.detail.texts_cut).toBe(1);
    const [node] = (JSON.parse(out.text) as { nodes: Array<{ data: Record<string, unknown> }> }).nodes;
    expect(node?.data.templateStyles).toEqual(STYLES);
  });
});
