// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setLocale, setLocaleMessages, t } from '@breatic/shared';

import { batchGroupName } from '@web/spaces/canvas/drop-layout';
import { createAnnotationNode, createEmptyNode, createGroupNode } from '@web/spaces/canvas/node-factory';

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

  it('names a new note and a new group in the interface language', () => {
    expect(createAnnotationNode({ x: 0, y: 0 }, 'u', '').data.name).not.toMatch(/[A-Za-z]/);
    expect(createGroupNode('g', { x: 0, y: 0 }, 10, 10, 'u').data.name).not.toMatch(/[A-Za-z]/);
  });
});

/** A new note or group is named as the canvas names its kind (inner#2384). */
describe('default names match the kind names on screen', () => {
  it.each(['zh-CN', 'zh-TW', 'ja', 'ko'])('%s', (lang) => {
    const canvas = (JSON.parse(readFileSync(resolve(process.cwd(), `../../locales/${lang}.json`), 'utf8')) as { canvas: { defaultName: Record<string, string>; connection: Record<string, string> } }).canvas;
    expect(canvas.defaultName['note']).toBe(canvas.connection['kindAnnotation']);
    expect(canvas.defaultName['group']).toBe(canvas.connection['kindGroup']);
  });
});

/** An untitled Agent and an untitled picture say "untitled" the same way (inner#2384 visual review). */
describe('one word for untitled', () => {
  it.each([['ja', '無題の'], ['ko', '제목 없는']])('%s', (lang, word) => {
    const catalog = JSON.parse(readFileSync(resolve(process.cwd(), `../../locales/${lang}.json`), 'utf8')) as { chat: { agent: { untitled: string } }; spaces: { threeD: { picker: { unnamed: string } } } };
    expect(catalog.spaces.threeD.picker.unnamed.startsWith(word)).toBe(true);
    expect(catalog.chat.agent.untitled.startsWith(word)).toBe(true);
  });
});

