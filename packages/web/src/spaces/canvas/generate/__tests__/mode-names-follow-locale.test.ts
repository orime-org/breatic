// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';
import { INTERFACE_LOCALE_CODES, AUDIO_GENERATION_MODES, IMAGE_GENERATION_MODES, THREE_D_GENERATION_MODES, VIDEO_GENERATION_MODES } from '@breatic/shared';

/** The fifteen modes a picker shows (inner#2384). */
const PANEL_MODES = [...IMAGE_GENERATION_MODES, ...VIDEO_GENERATION_MODES, ...AUDIO_GENERATION_MODES, ...THREE_D_GENERATION_MODES];

/**
 * One catalog, parsed.
 * @param lang - Its locale code.
 * @returns The catalog.
 */
function catalog(lang: string): { canvas: { generatePanel: { mode?: Record<string, string> } } } {
  return JSON.parse(readFileSync(resolve(process.cwd(), `../../locales/${lang}.json`), 'utf8')) as never;
}

describe('generation mode names in every interface language', () => {
  it.each(INTERFACE_LOCALE_CODES)('%s names each of the fifteen panel modes', (lang) => {
    const modes = catalog(lang).canvas.generatePanel.mode ?? {};
    expect(Object.keys(modes).sort()).toEqual([...PANEL_MODES].sort());
    for (const name of Object.values(modes)) expect(name.trim()).not.toBe('');
  });

  // A language written in Latin letters spells its own names with them; repo-lint finds English left in its catalogs.
  it.each(INTERFACE_LOCALE_CODES.filter((code) => new Intl.Locale(code).maximize().script !== 'Latn'))('%s names them in its own language, 3D and AI aside', (lang) => {
    const modes = catalog(lang).canvas.generatePanel.mode ?? {};
    for (const [mode, name] of Object.entries(modes)) expect(name.replace(/3D|AI/g, ''), mode).not.toMatch(/[A-Za-z]/);
  });

  it.each(INTERFACE_LOCALE_CODES.filter((code) => code !== 'en'))('%s quotes a mode by its panel name wherever English quotes it', (lang) => {
    const en = catalog('en') as unknown as Record<string, unknown>;
    const local = catalog(lang) as unknown as Record<string, unknown>;
    const enModes = catalog('en').canvas.generatePanel.mode ?? {};
    const localModes = catalog(lang).canvas.generatePanel.mode ?? {};
    const off: string[] = [];
    for (const [key, text] of leaves(en)) {
      if (key.startsWith('canvas.generatePanel.mode.')) continue;
      const theirs = leafAt(local, key);
      if (theirs === undefined) continue;
      for (const [mode, name] of Object.entries(enModes)) {
        if (new RegExp(`\\b${name}\\b`).test(text) && !theirs.includes(localModes[mode] ?? '\u0000')) off.push(`${key} (${mode})`);
      }
    }
    expect(off).toEqual([]);
  });
});

/**
 * Every leaf string of a catalog, by dotted key.
 * @param tree - The catalog.
 * @param prefix - The key so far.
 * @returns Key and text pairs.
 */
function leaves(tree: Record<string, unknown>, prefix = ''): [string, string][] {
  return Object.entries(tree).flatMap(([k, v]): [string, string][] => {
    const key = prefix === '' ? k : `${prefix}.${k}`;
    if (typeof v === 'string') return [[key, v]];
    return v !== null && typeof v === 'object' ? leaves(v as Record<string, unknown>, key) : [];
  });
}

/**
 * One leaf of a catalog.
 * @param tree - The catalog.
 * @param key - The dotted key.
 * @returns The text, or undefined.
 */
function leafAt(tree: Record<string, unknown>, key: string): string | undefined {
  let at: unknown = tree;
  for (const part of key.split('.')) at = at !== null && typeof at === 'object' ? (at as Record<string, unknown>)[part] : undefined;
  return typeof at === 'string' ? at : undefined;
}

