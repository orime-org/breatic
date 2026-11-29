// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * A style segment of a proposal or a template landing in the prompt
 * (inner#2196 design 4.3): its line becomes a paragraph carrying the
 * `templateStyle` attribute, the identity copied as domain filled it and
 * `words` the line's own words; every other line stays a plain paragraph, and
 * the leading newline the segment's text carries makes no empty paragraph
 * and is not part of the words.
 */

import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';

import type { PromptSegment } from '@breatic/shared';

import { writeProposalPrompt } from '@web/spaces/canvas/generate/proposal-prompt';

/** The identity domain hands over for a film style on a still. */
const OIL_STILL = { template: 'film-style-still', set: 'film-styles', style: 'impasto-oil', part: 'still' } as const;

/**
 * A style segment as shared's schema carries it after domain filled it in.
 * @param identity - The style's full identity.
 * @param text - Its words, leading newline included.
 * @returns The segment.
 */
function styleSegment(identity: typeof OIL_STILL, text: string): PromptSegment {
  return { style: { ...identity }, text } as unknown as PromptSegment;
}

/**
 * Each block of a written prompt as its words and its style attribute.
 * @param fragment - The prompt.
 * @returns One entry per block.
 */
function blocksOf(fragment: Y.XmlFragment): Array<{ name: string; text: string; templateStyle: unknown }> {
  return fragment.toArray().map((block) => {
    const element = block as Y.XmlElement;
    const text = element.toArray().map((child) => (child instanceof Y.XmlText ? child.toString() : '')).join('');
    // Yjs types attributes as strings; this one is stored as an object.
    const templateStyle: unknown = element.getAttribute('templateStyle');
    return { name: element.nodeName, text, templateStyle: templateStyle ?? null };
  });
}

describe('a style segment landing in the prompt', () => {
  it('becomes the last paragraph, carrying the identity as given and its words, with no empty paragraph before it', () => {
    const fragment = new Y.Doc().getXmlFragment('prompt');
    writeProposalPrompt(fragment, [{ text: 'Redraw the subject as a dock at night.' }, styleSegment(OIL_STILL, '\nThick oil paint.')]);
    expect(blocksOf(fragment)).toEqual([
      { name: 'paragraph', text: 'Redraw the subject as a dock at night.', templateStyle: null },
      { name: 'paragraph', text: 'Thick oil paint.', templateStyle: { ...OIL_STILL, words: 'Thick oil paint.' } },
    ]);
  });

  it('gives no other line the attribute, even one with the same words written as plain text', () => {
    const fragment = new Y.Doc().getXmlFragment('prompt');
    writeProposalPrompt(fragment, [{ text: 'Thick oil paint.\nA dock.' }, styleSegment(OIL_STILL, '\nThick oil paint.')]);
    expect(blocksOf(fragment).map((block) => block.templateStyle)).toEqual([null, null, { ...OIL_STILL, words: 'Thick oil paint.' }]);
  });
});
