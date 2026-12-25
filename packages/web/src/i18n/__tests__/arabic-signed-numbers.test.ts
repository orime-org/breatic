// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * A number with a sign or a multiplication sign before it keeps that order in Arabic (inner#2466): U+200E stands before
 * the sign, as CLDR writes Arabic minus signs. A number with a Latin unit after a space needs the same: `5 MiB` after an
 * Arabic word is drawn as `MiB 5`. Prompts go to a model, not on screen as interface text.
 */

import { describe, expect, it } from 'vitest';

import ar from '@locales/ar.json';

/** A sign that starts a word, right before a digit or a placeholder, with no U+200E in front. */
const BARE_SIGN = /(?<![\p{L}\p{N}}\u200E])[−+×](?=[\d{])/u;

/** A number or a placeholder with a Latin unit after a space, with no left-to-right mark or isolate in front. */
const BARE_READING = /(?<![\u200E\u2066\u2068][−+]?)(?<![\d.])(?:\{\w+\}|\d+(?:\.\d+)?) (?:px|[KMGT]i?B|s|ms|mm|cm|fps|dB|dBTP|LUFS|k?Hz)(?![\p{L}\p{N}])/u;

/**
 * Every leaf string of a catalog, by dotted key.
 * @param tree - The catalog.
 * @param prefix - The key so far.
 * @returns Key and text pairs.
 */
function leaves(tree: unknown, prefix = ''): [string, string][] {
  if (typeof tree === 'string') return [[prefix, tree]];
  return Object.entries(tree as Record<string, unknown>).flatMap(([key, value]) => leaves(value, prefix === '' ? key : `${prefix}.${key}`));
}

describe('a signed number in the Arabic catalog', () => {
  it('starts with a left-to-right mark', () => {
    const bare = leaves(ar).filter(([key, text]) => !key.endsWith('.prompt') && BARE_SIGN.test(text)).map(([key]) => key);
    expect(bare).toEqual([]);
  });
});

describe('a number with a Latin unit in the Arabic catalog', () => {
  it('starts with a left-to-right mark', () => {
    const bare = leaves(ar).filter(([key, text]) => !key.endsWith('.prompt') && BARE_READING.test(text)).map(([key]) => key);
    expect(bare).toEqual([]);
  });
});
