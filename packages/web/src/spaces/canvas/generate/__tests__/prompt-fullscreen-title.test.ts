// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/** The full-screen prompt box's title: the node's name, then the box's (inner#2115). */

import { describe, expect, it } from 'vitest';
import { setLocale } from '@breatic/shared';

import { promptFullscreenTitle } from '@web/spaces/canvas/generate/prompt-fullscreen-title';
import { pulledApart } from '@web/test-utils/__tests__/one-piece';

describe('promptFullscreenTitle', () => {
  it('keeps the node\'s name and the box\'s in one piece each in Arabic (inner#2466)', () => {
    setLocale('ar');
    const box = 'الموجه السلبي';
    expect(pulledApart(promptFullscreenTitle('Shot 3', 'image', box), ['Shot 3', box])).toEqual([]);
  });

  it('joins the two as they are in English, and stands alone without a box name', () => {
    expect(promptFullscreenTitle('Shot 3', 'image', 'Negative prompt')).toBe('Shot 3 · Negative prompt');
    expect(promptFullscreenTitle('Shot 3', 'image')).toBe('Shot 3');
  });
});
