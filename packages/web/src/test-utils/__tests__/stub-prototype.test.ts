// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Stubbing a prototype method for one test and putting it back. Every web
 * test file runs in one process, so a prototype left changed reaches every
 * file after it: a method an element only inherits must be inherited again
 * once the test is over, or a later patch on the parent prototype never
 * reaches it.
 */
import { describe, expect, it } from 'vitest';

import { stubPrototype } from '@web/test-utils/stub-prototype';

describe('stubPrototype', () => {
  it('puts an inherited method back to being inherited, so a later patch on the parent reaches it again', () => {
    const own = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'getBoundingClientRect');
    expect(own).toBeUndefined();
    const restore = stubPrototype(HTMLElement.prototype, { getBoundingClientRect: () => new DOMRect(1, 2, 3, 4) });
    expect(document.createElement('div').getBoundingClientRect().x).toBe(1);
    restore();
    expect(Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'getBoundingClientRect')).toBeUndefined();
  });

  it('puts an own method back as it was', () => {
    class Box {
      measure(): number {
        return 1;
      }
    }
    const before = Object.getOwnPropertyDescriptor(Box.prototype, 'measure');
    const restore = stubPrototype(Box.prototype, { measure: () => 2 });
    expect(new Box().measure()).toBe(2);
    restore();
    expect(Object.getOwnPropertyDescriptor(Box.prototype, 'measure')).toEqual(before);
    expect(new Box().measure()).toBe(1);
  });
});
