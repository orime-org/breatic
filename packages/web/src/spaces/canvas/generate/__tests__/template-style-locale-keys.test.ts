// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The two new words of a template style shown in the prompt (inner#2196
 * design 5): the list's remove item and the hover line of an edited style,
 * written in every shipped locale.
 */

import { describe, expect, it } from 'vitest';

import { LOCALE_CATALOGS, readPath } from '@web/test-utils/locale-catalogs';

describe('the template style words in every locale', () => {
  it.each(LOCALE_CATALOGS)('%s says how to take the style off', (_locale, catalog) => {
    const words = readPath(catalog, 'canvas.template.styleRemove');
    expect(typeof words).toBe('string');
    expect((words as string).trim().length).toBeGreaterThan(0);
  });

  it.each(LOCALE_CATALOGS)('%s says an edited style by its name', (_locale, catalog) => {
    const words = readPath(catalog, 'canvas.template.styleEdited');
    expect(typeof words).toBe('string');
    expect(words as string).toContain('{name}');
  });

  it('writes the Simplified Chinese words the design gives', () => {
    const zh = LOCALE_CATALOGS.find(([locale]) => locale === 'zh-CN')?.[1];
    expect(readPath(zh, 'canvas.template.styleRemove')).toBe('去掉画风');
    expect(readPath(zh, 'canvas.template.styleEdited')).toBe('{name} · 已改');
  });
});
