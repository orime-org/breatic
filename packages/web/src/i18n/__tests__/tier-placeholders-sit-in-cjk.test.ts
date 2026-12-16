// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

import { LOCALE_CATALOGS } from '@web/test-utils/locale-catalogs';

/** A tier or a period reads as a word of the sentence's own script (inner#2384). */
const WORD_SLOTS = /\{(tier|period|role|mode|plan|toolName)\}/;

/** A space between a CJK character and a tier or period slot. */
const SPACED = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}] \{(tier|period|role|mode|plan|toolName)\}|\{(tier|period|role|mode|plan|toolName)\} [\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u;

/**
 * Every leaf string of a catalog, by dotted key.
 * @param tree - The catalog.
 * @param prefix - The key so far.
 * @returns Key and text pairs.
 */
function leaves(tree: unknown, prefix = ''): [string, string][] {
  if (typeof tree === 'string') return [[prefix, tree]];
  if (tree === null || typeof tree !== 'object') return [];
  return Object.entries(tree).flatMap(([k, v]) => leaves(v, prefix === '' ? k : `${prefix}.${k}`));
}

describe('tier and period slots sit inside Chinese and Japanese sentences with no space', () => {
  it.each(LOCALE_CATALOGS.filter(([tag]) => tag === 'zh-CN' || tag === 'zh-TW' || tag === 'ja'))('%s', (_tag, catalog) => {
    // Markup around a slot (<b>{tier}</b>) is not text, so it is read without it.
    const spaced = leaves(catalog).filter(([, text]) => WORD_SLOTS.test(text) && SPACED.test(text.replace(/<\/?[a-z]+>/g, ''))).map(([key]) => key);
    expect(spaced).toEqual([]);
  });
});

describe('Korean names a camera shot one way', () => {
  it('writes 샷 for a shot, leaving 숏드라마 (a short drama) and 숏 라이팅 (short lighting) as they are', () => {
    const ko = LOCALE_CATALOGS.find(([tag]) => tag === 'ko')?.[1];
    const words = (JSON.stringify(ko ?? {}) + ['model-catalog', 'template-styles', 'agent-roles'].map((dir) => readFileSync(resolve(process.cwd(), `../../locales/${dir}/ko.json`), 'utf8')).join('')).match(/[가-힣]*숏(?!드라마| 라이팅)[가-힣]*/g) ?? [];
    expect(readFileSync(resolve(process.cwd(), '../../locales/template-styles/ko.json'), 'utf8')).toContain('숏 라이팅');
    expect(words).toEqual([]);
  });
});

