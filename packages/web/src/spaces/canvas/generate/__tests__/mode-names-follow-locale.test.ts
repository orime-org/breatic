// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';
import { AUDIO_GENERATION_MODES, IMAGE_GENERATION_MODES, THREE_D_GENERATION_MODES, VIDEO_GENERATION_MODES } from '@breatic/shared';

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
  it.each(['en', 'zh-CN', 'zh-TW', 'ja', 'ko'])('%s names each of the fifteen panel modes', (lang) => {
    const modes = catalog(lang).canvas.generatePanel.mode ?? {};
    expect(Object.keys(modes).sort()).toEqual([...PANEL_MODES].sort());
    for (const name of Object.values(modes)) expect(name.trim()).not.toBe('');
  });

  it.each(['zh-CN', 'zh-TW', 'ja', 'ko'])('%s names them in its own language, 3D and AI aside', (lang) => {
    const modes = catalog(lang).canvas.generatePanel.mode ?? {};
    for (const [mode, name] of Object.entries(modes)) expect(name.replace(/3D|AI/g, ''), mode).not.toMatch(/[A-Za-z]/);
  });
});
