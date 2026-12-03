// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Putting prototypes back as they were when the baseline was taken. Every web
 * test file runs in one process and one jsdom window, so whatever a file
 * leaves on a prototype reaches every file after it.
 */
import { describe, expect, it } from 'vitest';

import { jsdomPrototypes, takeBaseline } from '@web/test-utils/prototype-baseline';

class Box {
  measure(): number {
    return 1;
  }
}

describe('takeBaseline', () => {
  it('puts a replaced method back, deletes an added one and brings back a deleted one', () => {
    const restore = takeBaseline([Box.prototype]);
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
    const restore = takeBaseline([HTMLElement.prototype]);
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

  it('leaves out an interface with no prototype object', () => {
    expect(typeof (NodeFilter as unknown as { prototype?: unknown }).prototype).not.toBe('object');
    expect(jsdomPrototypes().every((proto) => typeof proto === 'object')).toBe(true);
  });

  it('throws outside the jsdom environment', () => {
    const global = globalThis as { jsdom?: unknown };
    const jsdom = global.jsdom;
    global.jsdom = undefined;
    try {
      expect(() => jsdomPrototypes()).toThrow('no jsdom environment');
    } finally {
      global.jsdom = jsdom;
    }
  });
});

// Whether vitest.setup.ts registers the restore after every file can only be
// seen across two files; these cases check what it restores and the reset it
// runs after every test.
describe('the baseline vitest.setup.ts keeps', () => {
  it('puts back the DOM prototypes and the methods of URL itself', () => {
    const restore = (window as { restorePrototypes?: () => void }).restorePrototypes;
    expect(restore).toBeTypeOf('function');
    const createObjectURL = URL.createObjectURL;
    (HTMLElement.prototype as unknown as Record<string, unknown>).leftOver = 1;
    URL.createObjectURL = (): string => 'blob:left-over';
    restore!();
    expect(Object.hasOwn(HTMLElement.prototype, 'leftOver')).toBe(false);
    expect(URL.createObjectURL).toBe(createObjectURL);
  });

  it('lets a test give the document a copy command', () => {
    Object.defineProperty(document, 'execCommand', { configurable: true, value: () => true });
    expect(Object.hasOwn(document, 'execCommand')).toBe(true);
  });

  it('takes the copy command away after that test', () => {
    expect(Object.hasOwn(document, 'execCommand')).toBe(false);
  });
});
