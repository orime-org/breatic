// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The two upload-mark sentences a canvas text node shows when its extracted
 * text is not written because the Space is out of room (inner#1790 doc-sync
 * checks D-09, and D-07 for these two messages).
 *
 * The key names are the implementation's to choose, so each key is found by
 * its exact English text; the other four catalogs are then read at that key.
 * The Chinese text is data the spec fixes, which is why CJK appears here.
 */

import { describe, expect, it } from 'vitest';

import { LOCALE_CATALOGS, readPath } from '@web/test-utils/locale-catalogs';

const [, EN] = LOCALE_CATALOGS[0];

/**
 * Every string leaf of a catalog, as dotted path and message.
 * @param node - A parsed catalog or a subtree of it.
 * @param prefix - The dotted path to `node`.
 * @returns The leaves.
 */
function leaves(node: unknown, prefix = ''): Array<[string, string]> {
  if (typeof node === 'string') return [[prefix, node]];
  if (!node || typeof node !== 'object') return [];
  return Object.entries(node as Record<string, unknown>).flatMap(([key, value]) =>
    leaves(value, prefix ? `${prefix}.${key}` : key),
  );
}

/**
 * The ICU argument names a plain message uses.
 * @param message - The message text.
 * @returns The sorted, de-duplicated names.
 */
function placeholders(message: string): string[] {
  return [...new Set([...message.matchAll(/\{\s*([A-Za-z_]\w*)\s*[,}]/g)].map((match) => match[1]))].sort();
}

/** The glossary name of the product noun Space in each translated language (inner#2384). */
const SPACE_NAME = { 'zh-CN': '空间', 'zh-TW': '空間', ja: 'スペース', ko: '스페이스' } as const;

const MESSAGES = [
  {
    name: 'full',
    en: 'Text not added: this Space is full.',
    zhCN: '文字没有添加：这个空间已满。',
    args: [],
  },
] as const;

describe.each(MESSAGES)('the text node upload mark for $name', ({ en, zhCN, args }) => {
  const keys = leaves(EN)
    .filter(([, message]) => message === en)
    .map(([key]) => key);

  it('has exactly one English key with the agreed text', () => {
    expect(keys).toHaveLength(1);
  });

  it('has the agreed Simplified Chinese text at that key', () => {
    const [, zh] = LOCALE_CATALOGS.find(([tag]) => tag === 'zh-CN')!;
    expect(readPath(zh, keys[0] ?? '')).toBe(zhCN);
  });

  it.each(LOCALE_CATALOGS.map(([tag, catalog]) => [tag, catalog] as const))(
    'is a non-empty message with the agreed placeholders in %s',
    (_tag, catalog) => {
      const message = readPath(catalog, keys[0] ?? '');
      expect(typeof message).toBe('string');
      expect((message as string).trim().length).toBeGreaterThan(0);
      expect(placeholders(message as string)).toEqual([...args]);
    },
  );

  it.each(
    LOCALE_CATALOGS.filter(([tag]) => tag !== 'en').map(([tag, catalog]) => [tag, catalog] as const),
  )('names the product noun Space by its glossary name in %s', (tag, catalog) => {
    expect(readPath(catalog, keys[0] ?? '')).toEqual(expect.stringContaining(SPACE_NAME[tag as keyof typeof SPACE_NAME]));
  });
});
