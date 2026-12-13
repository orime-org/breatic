// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { describe, expect, it } from 'vitest';

import { LOCALE_CATALOGS } from '@web/test-utils/locale-catalogs';

/** A tier or a period reads as a word of the sentence's own script (inner#2384). */
const WORD_SLOTS = /\{(tier|period)\}/;

/** A space between a CJK character and a tier or period slot. */
const SPACED = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}] \{(tier|period)\}|\{(tier|period)\} [\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u;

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
    const spaced = leaves(catalog).filter(([, text]) => WORD_SLOTS.test(text) && SPACED.test(text)).map(([key]) => key);
    expect(spaced).toEqual([]);
  });
});
