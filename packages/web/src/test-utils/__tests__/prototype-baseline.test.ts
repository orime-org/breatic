// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Putting prototypes back as they were when the baseline was taken. Every web
 * test file runs in one process and one jsdom window, so whatever a file
 * leaves on a prototype reaches every file after it.
 */
import { describe, expect, it } from 'vitest';

import { jsdomPrototypes, takePrototypeBaseline } from '@web/test-utils/prototype-baseline';

class Box {
  measure(): number {
    return 1;
  }
}

describe('takePrototypeBaseline', () => {
  it('puts a replaced method back, deletes an added one and brings back a deleted one', () => {
    const restore = takePrototypeBaseline([Box.prototype]);
    const proto = Box.prototype as unknown as Record<string, unknown>;
    const measure = Object.getOwnPropertyDescriptor(Box.prototype, 'measure');
    proto.measure = () => 2;
    proto.added = () => 3;
    restore();
    expect(Object.getOwnPropertyDescriptor(Box.prototype, 'measure')).toEqual(measure);
    expect(Object.hasOwn(Box.prototype, 'added')).toBe(false);
    Reflect.deleteProperty(Box.prototype, 'measure');
    restore();
    expect(new Box().measure()).toBe(1);
  });

  it('puts an inherited method back to being inherited', () => {
    const restore = takePrototypeBaseline([HTMLElement.prototype]);
    HTMLElement.prototype.scrollIntoView = () => {};
    restore();
    expect(Object.hasOwn(HTMLElement.prototype, 'scrollIntoView')).toBe(false);
  });
});

describe('jsdomPrototypes', () => {
  it('covers the prototypes of the window\'s DOM interfaces and none of the language\'s own', () => {
    const protos = jsdomPrototypes();
    const covered = (proto: object): boolean => protos.includes(proto);
    expect([Element, HTMLElement, HTMLMediaElement, Range, Selection, Storage].map((type) => covered(type.prototype))).toEqual([true, true, true, true, true, true]);
    expect([Object, Function].map((type) => covered(type.prototype))).toEqual([false, false]);
  });
});
