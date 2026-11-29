// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { registerSecret, unregisterSecret } from "@breatic/shared";

/** Account keys registered for redaction, oldest opened first. */
const registered = new Set<string>();

/**
 * Register an account's own key for redaction (inner#2244), keeping the
 * `max` most recently opened and forgetting the oldest past that.
 * @param key - The plaintext key.
 * @param max - How many account keys stay registered.
 */
export function registerAccountKey(key: string, max: number): void {
  registered.delete(key);
  registered.add(key);
  registerSecret(key);
  for (const oldest of registered) {
    if (registered.size <= max) break;
    registered.delete(oldest);
    unregisterSecret(oldest);
  }
}
