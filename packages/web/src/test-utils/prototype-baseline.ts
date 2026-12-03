// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Every web test file runs in one process and one jsdom window, so a method a
 * file puts on a prototype, or replaces there, reaches every file after it and
 * makes their results depend on file order. vitest.setup.ts takes a baseline
 * of the DOM prototypes and of `URL`'s own methods once and puts them back
 * after each file, the way it undoes stubbed globals.
 */

/**
 * Records the own properties of each object as they are now.
 * @param objects - The objects, prototypes or classes.
 * @returns Puts every one of them back as recorded: an added property is
 * deleted and every recorded one is defined again.
 */
export function takeBaseline(objects: readonly object[]): () => void {
  const baseline = objects.map((object) => [object, Object.getOwnPropertyDescriptors(object)] as const);
  return () => {
    for (const [object, saved] of baseline) {
      for (const key of Reflect.ownKeys(object)) {
        if (!Object.hasOwn(saved, key)) Reflect.deleteProperty(object, key);
      }
      Object.defineProperties(object, saved);
    }
  };
}

/**
 * The prototypes of the DOM interfaces jsdom puts on the global object:
 * the ones vitest's jsdom environment copied from its window.
 * @returns The prototypes.
 * @throws {Error} When the jsdom environment is not running.
 */
export function jsdomPrototypes(): object[] {
  const global = globalThis as unknown as Record<string, unknown> & { jsdom?: { window: Record<string, unknown> } };
  if (global.jsdom === undefined) throw new Error('no jsdom environment');
  const win = global.jsdom.window;
  return Object.getOwnPropertyNames(win).flatMap((name) => {
    const value = win[name];
    return typeof value === 'function' && global[name] === value && typeof value.prototype === 'object' ? [value.prototype as object] : [];
  });
}
