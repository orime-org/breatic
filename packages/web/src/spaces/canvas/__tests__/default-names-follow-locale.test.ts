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
