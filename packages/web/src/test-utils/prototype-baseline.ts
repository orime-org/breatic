// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Every web test file runs in one process and one jsdom window, so a method a
 * file puts on a prototype, or replaces there, reaches every file after it and
 * makes their results depend on file order. vitest.setup.ts takes a baseline
 * of the DOM prototypes once and puts them back after each file, the way it
 * undoes stubbed globals.
 */

type PrototypeState = Map<PropertyKey, PropertyDescriptor>;

/**
 * The own properties of a prototype, by key.
 * @param proto - The prototype.
 * @returns Each own key with its descriptor.
 */
function ownState(proto: object): PrototypeState {
  return new Map(Reflect.ownKeys(proto).map((key) => [key, Object.getOwnPropertyDescriptor(proto, key)!]));
}

/**
 * Whether two descriptors describe the same property.
 * @param a - One descriptor.
 * @param b - The other.
 * @returns True when every field is identical.
 */
function sameDescriptor(a: PropertyDescriptor, b: PropertyDescriptor): boolean {
  return (
    a.value === b.value &&
    a.get === b.get &&
    a.set === b.set &&
    a.writable === b.writable &&
    a.enumerable === b.enumerable &&
    a.configurable === b.configurable
  );
}

/**
 * Records the own properties of each prototype as they are now.
 * @param protos - The prototypes.
 * @returns Puts every one of them back as recorded: a changed or deleted
 * property is defined again and an added one is deleted.
 */
export function takePrototypeBaseline(protos: readonly object[]): () => void {
  const baseline = protos.map((proto) => [proto, ownState(proto)] as const);
  return () => {
    for (const [proto, saved] of baseline) {
      for (const key of Reflect.ownKeys(proto)) {
        if (!saved.has(key)) Reflect.deleteProperty(proto, key);
      }
      for (const [key, descriptor] of saved) {
        const now = Object.getOwnPropertyDescriptor(proto, key);
        if (now === undefined || !sameDescriptor(now, descriptor)) Object.defineProperty(proto, key, descriptor);
      }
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
