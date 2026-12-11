// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { describe, expect, it } from 'vitest';

import { mentionInline } from '@breatic/shared';
import { commentBodyText } from '@web/lib/comment-body-text';

describe('commentBodyText', () => {
  it('reads a mention as @name among the words around it (inner#2342)', () => {
    const body = [{ type: 'paragraph', content: [{ type: 'text', text: 'ask ', styles: {} }, mentionInline('11111111-1111-4111-8111-111111111111', 'Ann'), { type: 'text', text: ' now', styles: {} }] }];
    expect(commentBodyText(body)).toBe('ask @Ann now');
  });
});
