// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * inner#2466: a table wider than its frame on a page laid out right to left.
 * It starts at the right and scrolls to the left, where the browser counts
 * `scrollLeft` down from 0; the shade stands on the side of the screen that
 * has more.
 */

import { act, render } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import { frameStaticTable } from '@web/spaces/document/document-table-nodes';
import { DocumentTableScroller } from '@web/spaces/document/DocumentTableScroller';
import { layOutRightToLeft } from '@web/spaces/document/__tests__/rtl-fixtures';

afterEach(() => {
  document.body.innerHTML = '';
});

describe('a table frame on a page laid out right to left', () => {
  it.each([
    ['at the start, its first column at the right', 0, ['left']],
    ['in the middle', -300, ['left', 'right']],
    ['at the end', -600, ['right']],
    ['a fraction short of the end', -599.5, ['right']],
  ] as const)('shades the sides that have more: %s', (_where, scrollLeft, shaded) => {
    layOutRightToLeft();
    const { container } = render(
      <DocumentTableScroller>
        <div style={{ width: 1000 }} />
      </DocumentTableScroller>,
    );
    const viewport = container.querySelector<HTMLElement>('[data-radix-scroll-area-viewport]')!;
    Object.defineProperty(viewport, 'scrollWidth', { configurable: true, value: 1000 });
    Object.defineProperty(viewport, 'clientWidth', { configurable: true, value: 400 });

    viewport.scrollLeft = scrollLeft;
    act(() => {
      viewport.dispatchEvent(new Event('scroll'));
    });

    expect([...container.querySelectorAll('[data-overflow-edge][data-on]')].map((edge) => edge.getAttribute('data-overflow-edge'))).toEqual(shaded);
  });

  it('starts a copy of a scrolled table where the table stands', () => {
    layOutRightToLeft();
    document.body.innerHTML = '<table><tbody><tr><td>a1</td></tr></tbody></table>';

    let unmount = (): void => undefined;
    act(() => {
      const root = frameStaticTable(document.querySelector('table')!, -150);
      unmount = () => {
        root.unmount();
      };
    });

    expect(document.querySelector('[data-radix-scroll-area-viewport]')!.scrollLeft).toBe(-150);
    act(unmount);
  });
});
