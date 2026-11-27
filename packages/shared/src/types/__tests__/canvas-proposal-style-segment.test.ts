// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * A style paragraph in a proposed prompt (inner#2196 design 4.3): the proposal
 * shape takes only the full identity domain hands out, and the lines and text
 * a prompt lays out start the style on a line of its own, taking off the one
 * line break domain puts in front of it.
 */
import { describe, expect, it } from 'vitest';

import { canvasProposalSchema, promptLines, promptTextOf, type PromptSegment } from '@shared/types/canvas-proposal.js';

/** A full style identity, as domain hands it out. */
const IDENTITY = { template: 'film-style-still', set: 'film-styles', style: 'impasto-oil', part: 'still' };

/** The style's words, as a single paragraph. */
const WORDS = 'Impasto oil painting laid with a palette knife.';

/**
 * A one-node proposal sending this prompt.
 * @param prompt - The prompt's segments, as they would arrive in storage or over the wire.
 * @returns The proposal, unchecked.
 */
function proposalWith(prompt: unknown[]): unknown {
  return {
    nodes: [{ role: 'generate', type: 'image', name: 'Still', mode: 'i2i', model: 'nano-banana-pro-edit-ultra', prompt }],
    edges: [],
    rationale: 'r',
  };
}

/**
 * The prompt a proposal parses to, or the parse failing.
 * @param prompt - The prompt's segments.
 * @returns The parsed prompt, or `"refused"`.
 */
function parsedPrompt(prompt: unknown[]): unknown {
  const parsed = canvasProposalSchema.safeParse(proposalWith(prompt));
  return parsed.success ? parsed.data.nodes[0]?.prompt : 'refused';
}

/** The style segment domain hands out, typed through the current schema's type. */
const styleSegment = (text: string): PromptSegment => ({ style: IDENTITY, text }) as unknown as PromptSegment;

describe('promptSegmentSchema with a style segment', () => {
  it("keeps domain's full identity and its words", () => {
    const prompt = [{ text: 'Redraw it.' }, { style: IDENTITY, text: `\n${WORDS}` }];
    expect(parsedPrompt(prompt)).toEqual(prompt);
  });

  it("refuses the agent's own form, a style named by its id alone", () => {
    expect(parsedPrompt([{ text: 'Redraw it.' }, { style: 'impasto-oil', text: WORDS }])).toBe('refused');
  });

  it('refuses an identity missing its part', () => {
    expect(parsedPrompt([{ style: { template: 'film-style-still', set: 'film-styles', style: 'impasto-oil' }, text: WORDS }])).toBe('refused');
  });

  it('refuses an identity whose parts are not strings', () => {
    expect(parsedPrompt([{ style: { ...IDENTITY, part: 3 }, text: WORDS }])).toBe('refused');
  });

  it('still strips an unknown key off a text segment, as it did before', () => {
    // Unchanged behaviour that must stay: the text item is not strict.
    expect(parsedPrompt([{ text: 'a', extra: 1 }])).toEqual([{ text: 'a' }]);
  });
});

describe('promptLines with a style segment', () => {
  it('starts the style on a line of its own, carrying its identity, without an empty line for the leading break', () => {
    expect(promptLines([{ text: 'Redraw it.' }, styleSegment(`\n${WORDS}`)])).toEqual([[{ text: 'Redraw it.' }], [{ style: IDENTITY, text: WORDS }]]);
  });

  it('starts the style on a line of its own even when its words carry no leading break', () => {
    expect(promptLines([{ text: 'Redraw it.' }, styleSegment(WORDS)])).toEqual([[{ text: 'Redraw it.' }], [{ style: IDENTITY, text: WORDS }]]);
  });

  it('takes off exactly one leading break, after several lines of the node’s own', () => {
    expect(promptLines([{ text: 'One.\nTwo.' }, styleSegment(`\n${WORDS}`)])).toEqual([[{ text: 'One.' }], [{ text: 'Two.' }], [{ style: IDENTITY, text: WORDS }]]);
  });

  it("lays domain's output out with the style as its own last line on a page that drops the style key", () => {
    // Unchanged behaviour that must stay (design 4.3 "单独成段", acceptance 24):
    // an old page strips the key it does not know and splits on the break.
    const { style: _dropped, ...asOldPageReadsIt } = { style: IDENTITY, text: `\n${WORDS}` };
    const lines = promptLines([{ text: 'Redraw it.' }, asOldPageReadsIt]);
    expect(lines).toHaveLength(2);
    expect(lines.at(-1)).toEqual([{ text: WORDS }]);
    expect(lines[0]?.map((segment) => segment.text).join('')).toBe('Redraw it.');
  });
});

describe('promptTextOf with a style segment', () => {
  const noRefs = (): string => '';

  it('puts one block break before the style, the leading break taken off', () => {
    // Already true before the change for the leading-break form; must stay so.
    expect(promptTextOf([{ text: 'Redraw it.' }, styleSegment(`\n${WORDS}`)], noRefs)).toBe(`Redraw it.\n\n${WORDS}`);
  });

  it('puts the same block break before a style whose words carry no leading break', () => {
    expect(promptTextOf([{ text: 'Redraw it.' }, styleSegment(WORDS)], noRefs)).toBe(`Redraw it.\n\n${WORDS}`);
  });
});
