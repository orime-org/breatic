// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * A fenced lock on the collab-coordination Redis, held across collab
 * instances around a read-then-write that `conn.transact` alone cannot make
 * atomic: `transact` is atomic within one instance only, so two instances each
 * read their own copy of a document and both pass the same guard.
 *
 * FENCING: each acquire writes a unique token (`SET key <token> EX ttl NX`)
 * and releases through a check-and-del script, so a holder whose lock expired
 * and was taken elsewhere never deletes the new holder's lock.
 *
 * RESIDUAL (any TTL lock): a critical section that runs past the TTL lets a
 * second instance in; callers keep the TTL far above their section.
 */
import { randomUUID } from "node:crypto";
import { createLogger, getCollabRedis } from "@breatic/core";

const logger = createLogger("collab-lock");

/** Check-and-del release: DEL the key only while it still holds our token. */
const RELEASE_SCRIPT =
  "if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end";

/** How a caller holds a lock. */
export interface CollabLockOptions {
  /** Time to live, seconds: a crashed holder frees the key after this. */
  ttlSeconds: number;
  /** Acquire attempts before giving up. */
  retryAttempts: number;
  /** Delay between acquire attempts, ms. */
  retryDelayMs: number;
}

/**
 * Sleep for `ms` milliseconds.
 * @param ms - Delay in milliseconds.
 * @returns Resolves after the delay.
 */
function delay(ms: number): Promise<void> {
  return new Promise<void>((resolve) => setTimeout(resolve, ms));
}

/**
 * Run `fn` while holding `key` on the collab Redis.
 *
 * Retries the acquire a bounded number of times, then throws what `busy`
 * builds; releases in a `finally`, and only a lock it acquired.
 * @param key - The Redis key.
 * @param fn - The critical section.
 * @param options - TTL and retry budget.
 * @param busy - Builds the error thrown when the lock stays held.
 * @returns Whatever `fn` resolves to.
 * @throws {Error} What `busy` returns, when the lock cannot be acquired within the retry budget.
 */
export async function withCollabLock<T>(
  key: string,
  fn: () => Promise<T>,
  options: CollabLockOptions,
  busy: () => Error,
): Promise<T> {
  const redis = getCollabRedis();
  const token = randomUUID();

  let acquired = false;
  for (let attempt = 0; attempt < options.retryAttempts; attempt++) {
    const res = await redis.set(key, token, "EX", options.ttlSeconds, "NX");
    if (res === "OK") {
      acquired = true;
      break;
    }
    if (attempt < options.retryAttempts - 1) await delay(options.retryDelayMs);
  }
  if (!acquired) throw busy();

  try {
    return await fn();
  } finally {
    // Swallowed on purpose: a throw inside `finally` replaces what the critical
    // section returned, so an unreachable Redis would turn a write that already
    // broadcast into an internal error. A release that never happened costs a
    // wait of one TTL, not correctness.
    try {
      await redis.eval(RELEASE_SCRIPT, 1, key, token);
    } catch (releaseError) {
      logger.warn({ err: releaseError, key }, "collab_lock_release_failed");
    }
  }
}
