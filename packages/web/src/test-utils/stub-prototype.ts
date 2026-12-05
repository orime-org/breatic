// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Replaces methods on a prototype for one test and hands back what puts them
 * back. Every web test file runs in one process, so the prototype a test
 * leaves is the one every later file gets. Putting a method back by
 * assignment leaves an own copy where the method was only inherited, and a
 * later patch on the parent prototype then never reaches those elements; the
 * own descriptor is saved instead, and a method that had none is deleted.
 * @param proto - The prototype.
 * @param stubs - The methods to put in place, by name.
 * @returns Restores every replaced method.
 */
export function stubPrototype<T extends object>(proto: T, stubs: { [K in keyof T]?: T[K] }): () => void {
  const saved = Object.keys(stubs).map((name) => [name, Object.getOwnPropertyDescriptor(proto, name)] as const);
  for (const [name, value] of Object.entries(stubs)) {
    Object.defineProperty(proto, name, { configurable: true, writable: true, value });
  }
  return () => {
    for (const [name, descriptor] of saved) {
      if (descriptor === undefined) Reflect.deleteProperty(proto, name);
      else Object.defineProperty(proto, name, descriptor);
    }
  };
}
