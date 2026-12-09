// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { describe, expect, it } from 'vitest';

import { listAnchor } from '@web/features/reference-mention/mention-suggestion';

/** A box 8px of border and padding above its first line, lines 18px apart. */
const BOX = new DOMRect(100, 200, 240, 80);

describe('where the @ list measures its gap from (inner#2342 visual 1)', () => {
  it('measures from the visible top of the box when the @ is on its first line', () => {
    const caret = new DOMRect(150, 208, 1, 18);
    const anchor = listAnchor(caret, BOX);
    expect(anchor.top).toBe(200);
    expect(anchor.left).toBe(150);
    expect(anchor.bottom).toBe(226);
  });

  it('measures from the @ line itself when the @ is further down the box', () => {
    const caret = new DOMRect(150, 244, 1, 18);
    expect(listAnchor(caret, BOX)).toEqual(caret);
  });

  it('keeps the caret when it sits above the box (scrolled away)', () => {
    const caret = new DOMRect(150, 150, 1, 18);
    expect(listAnchor(caret, BOX)).toEqual(caret);
  });
});
