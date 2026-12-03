// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The record a prompt paragraph keeps of its template style (inner#2196
 * design 4.1, 4.2): the attribute's name, how a stored value is read, the
 * words it was written with, whether the paragraph's words still are them,
 * and which part of a style each template node takes. web writes and reads
 * it, collab writes it on load, so all of it lives here once.
 */
import { describe, expect, it } from 'vitest';

import * as shared from '@shared/index.js';
import { GENERATION_TEMPLATES } from '@shared/canvas/generation-templates.js';

/** A record as the attribute holds it. */
interface Record_ {
  template: string;
  set: string;
  style: string;
  part: string;
  words: string;
}

const api = shared as unknown as {
  TEMPLATE_STYLE_ATTR: string;
  readTemplateStyle: (value: unknown) => Record_ | null;
  setTemplateStyle: (element: { setAttribute: (name: string, value: unknown) => void }, identity: Omit<Record_, 'words'>, words: string) => void;
  templateStyleEdited: (record: Record_, text: string | null) => boolean;
  templateStylePart: (template: (typeof GENERATION_TEMPLATES)[number], key: string) => { set: { id: string }; part: string } | undefined;
};

/**
 * A registered template by id.
 * @param id - The id.
 * @returns The template.
 */
function template(id: string): (typeof GENERATION_TEMPLATES)[number] {
  const found = GENERATION_TEMPLATES.find((one) => one.id === id);
  if (found === undefined) throw new Error(`no template ${id}`);
  return found;
}

const STILL: Record_ = { template: 'film-style-still', set: 'film-styles', style: 'impasto-oil', part: 'still', words: 'Thick oil paint.' };

describe('the template style record', () => {
  it('lives in the paragraph attribute templateStyle', () => {
    expect(api.TEMPLATE_STYLE_ATTR).toBe('templateStyle');
  });

  it('reads a well-formed record as it is', () => {
    expect(api.readTemplateStyle(STILL)).toEqual(STILL);
  });

  it('keeps no edited mark: a stored one is not read back', () => {
    expect(api.readTemplateStyle({ ...STILL, edited: true })).toEqual(STILL);
  });

  it('reads a value naming no style a template node takes as no record', () => {
    expect(api.readTemplateStyle(null)).toBeNull();
    expect(api.readTemplateStyle('templateStyle')).toBeNull();
    const { words: _words, ...noWords } = STILL;
    expect(api.readTemplateStyle(noWords)).toBeNull();
    expect(api.readTemplateStyle({ ...noWords, edited: false })).toBeNull();
    expect(api.readTemplateStyle({ ...STILL, words: 3 })).toBeNull();
    expect(api.readTemplateStyle({ ...STILL, template: 'no-such-template' })).toBeNull();
    expect(api.readTemplateStyle({ ...STILL, set: 'impact-accents' })).toBeNull();
    expect(api.readTemplateStyle({ ...STILL, style: 'no-such-style' })).toBeNull();
    expect(api.readTemplateStyle({ ...STILL, part: 'sound' })).toBeNull();
    expect(api.readTemplateStyle({ ...STILL, part: 'shot' })).toBeNull();
  });

  it('reads a record of a template that was taken out as no record, so its paragraph stays plain text (inner#2274)', () => {
    expect(api.readTemplateStyle({ ...STILL, template: 'film-style-shot' })).toBeNull();
    expect(api.readTemplateStyle({ ...STILL, template: 'style-sound-bed', part: 'sound' })).toBeNull();
  });

  it('is written from an identity with the words written for it', () => {
    const { words, ...identity } = STILL;
    const written = new Map<string, unknown>();
    api.setTemplateStyle({ setAttribute: (name, value) => written.set(name, value) }, identity, words);
    expect([...written]).toEqual([['templateStyle', STILL]]);
  });
});

describe('templateStyleEdited', () => {
  it('is false while the paragraph holds exactly the words it was written with', () => {
    expect(api.templateStyleEdited(STILL, 'Thick oil paint.')).toBe(false);
  });

  it('is true once the words differ in any way', () => {
    expect(api.templateStyleEdited(STILL, 'Thick oil paint.!')).toBe(true);
    expect(api.templateStyleEdited(STILL, 'Thick oil')).toBe(true);
    expect(api.templateStyleEdited(STILL, ' Thick oil paint.')).toBe(true);
    expect(api.templateStyleEdited(STILL, '')).toBe(true);
  });

  it('is true for a paragraph holding more than words, such as a reference', () => {
    expect(api.templateStyleEdited(STILL, null)).toBe(true);
  });
});

describe('templateStylePart', () => {
  it("gives each styled node its set and the part it takes", () => {
    expect(api.templateStylePart(template('film-style-still'), 'result')).toMatchObject({ set: { id: 'film-styles' }, part: 'still' });
    expect(api.templateStylePart(template('impact-frame-hit'), 'result')).toMatchObject({ set: { id: 'impact-accents' }, part: 'accent' });
  });

  it('gives nothing for a node or template that takes no style', () => {
    expect(api.templateStylePart(template('film-style-still'), 'subject')).toBeUndefined();
    const plain = GENERATION_TEMPLATES.find((one) => one.styles === undefined);
    if (plain === undefined) throw new Error('every template has styles');
    expect(api.templateStylePart(plain, plain.anchor)).toBeUndefined();
  });
});
