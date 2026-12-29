// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { describe, expect, it, vi } from 'vitest';

import { textNodeHeight } from '@web/spaces/canvas/text-body-box';

describe('textNodeHeight', () => {
  it('lays out only the words that can show, however long the text is', () => {
    const laid: string[] = [];
    const height = vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) {
      laid.push(this.textContent ?? '');
      return 576;
    });

    expect(textNodeHeight(`start${'word '.repeat(200_000)}`)).toBe(578);

    expect(laid).toHaveLength(1);
    expect(laid[0].startsWith('start')).toBe(true);
    expect(laid[0].length).toBeLessThanOrEqual(10_000);
    height.mockRestore();
  });
});
