// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { INTERFACE_LOCALE_CODES, setLocale, setLocaleMessages, t, type InterfaceLocale } from '@breatic/shared';

import { batchGroupName } from '@web/spaces/canvas/drop-layout';
import { cloneForPaste } from '@web/spaces/canvas/node-clipboard';
import { createEmptyNode, createGroupNode } from '@web/spaces/canvas/node-factory';
import { DIRECTION_MARKS } from '@web/test-utils/own-direction';

/** A new thing is named in its creator's interface language (inner#2384). */
describe('default names in the creator\'s language', () => {
  beforeEach(() => {
    setLocaleMessages('zh-CN', JSON.parse(readFileSync(resolve(process.cwd(), '../../locales/zh-CN.json'), 'utf8')) as Record<string, unknown>);
    setLocale('zh-CN');
  });
  afterEach(() => { setLocale('en'); });

  it.each(['text', 'image', 'audio', 'video'] as const)('names a new %s node by its type in the interface language', (type) => {
    const name = createEmptyNode(type, { x: 0, y: 0 }, 'u').data.name;
    expect(name).toBe(t(`canvas.handle.node${type.charAt(0).toUpperCase()}${type.slice(1)}`));
    expect(name).not.toMatch(/[A-Za-z]/);
  });

  it('names the group a batch of files arrives in, in the interface language', () => {
    expect(batchGroupName(3)).toContain('3');
    expect(batchGroupName(3)).not.toMatch(/[A-Za-z]/);
  });

  it('names a new group in the interface language', () => {
    expect(createGroupNode('g', { x: 0, y: 0 }, 10, 10, 'u').data.name).not.toMatch(/[A-Za-z]/);
  });
});

/** A name is stored and read in every language, so it holds none of the marks that turn text on a page (inner#2466). */
describe('the names a new thing is stored with', () => {
  afterEach(() => { setLocale('en'); });

  it.each(INTERFACE_LOCALE_CODES)('hold no direction mark in %s', (lang) => {
    setLocale(lang);
    const copy = cloneForPaste(
      { version: 2, picked: ['n'], nodes: [{ id: 'n', type: 'text', position: { x: 0, y: 0 }, data: { name: 'مشهد الميناء' } }], edges: [] },
      'u',
      { dx: 0, dy: 0 },
    ).nodes[0]!.data.name;
    expect(copy).toMatch(/-مشهد الميناء$/);
    const names = [
      copy,
      batchGroupName(3),
      createGroupNode('g', { x: 0, y: 0 }, 10, 10, 'u').data.name,
      ...(['text', 'image', 'audio', 'video'] as const).map((type) => createEmptyNode(type, { x: 0, y: 0 }, 'u').data.name),
    ];
    expect(names.filter((name) => DIRECTION_MARKS.test(String(name)))).toEqual([]);
  });
});

/** A new note or group is named as the canvas names its kind (inner#2384). */
describe('default names match the kind names on screen', () => {
  it.each(INTERFACE_LOCALE_CODES.filter((code) => code !== 'en'))('%s', (lang) => {
    const canvas = (JSON.parse(readFileSync(resolve(process.cwd(), `../../locales/${lang}.json`), 'utf8')) as { canvas: { defaultName: Record<string, string>; connection: Record<string, string> } }).canvas;
    expect(canvas.defaultName['note']).toBe(canvas.connection['kindAnnotation']);
    expect(canvas.defaultName['group']).toBe(canvas.connection['kindGroup']);
  });
});

/** An untitled Agent and an untitled picture say "untitled" the same way (inner#2384 visual review). */
describe('one word for untitled', () => {
  const UNTITLED: Record<InterfaceLocale, string> = {
    en: 'Untitled', 'zh-CN': '未命名', 'zh-TW': '未命名', ja: '無題の', ko: '제목 없는',
    ru: 'без названия', uk: 'без назви', th: 'ไม่มีชื่อ',
    es: 'sin nombre', 'pt-BR': 'sem nome', de: 'unbenannt', fr: 'sans nom', ar: 'بلا اسم', tr: 'adsız',
  };
  it.each(INTERFACE_LOCALE_CODES)('%s', (lang) => {
    const word = UNTITLED[lang];
    const catalog = JSON.parse(readFileSync(resolve(process.cwd(), `../../locales/${lang}.json`), 'utf8')) as { chat: { agent: { untitled: string } }; spaces: { threeD: { picker: { unnamed: string } } } };
    expect(catalog.spaces.threeD.picker.unnamed.toLowerCase()).toContain(word.toLowerCase());
    // Russian names an agent as it does a person (имя), a thing by its title (название).
    const agentWord = lang === 'ru' ? 'без имени' : word;
    expect(catalog.chat.agent.untitled.toLowerCase()).toContain(agentWord.toLowerCase());
  });
});

