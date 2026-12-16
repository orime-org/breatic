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
/** The same check, leaving the key to expire ARGV[2] ms from now. */
const KEEP_SCRIPT =
  "if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('pexpire', KEYS[1], ARGV[2]) else return 0 end";

/** Time to live, seconds: a crashed holder frees the key after this. Far above any critical section here. */
const LOCK_TTL_SECONDS = 30;
/**
 * Acquire attempts before giving up. With the 100 ms delay this waits about
 * five seconds, so requests fired at the same moment queue up behind each
 * other instead of being refused.
 */
const RETRY_ATTEMPTS = 50;
/** Delay between acquire attempts, ms. */
const RETRY_DELAY_MS = 100;

/** How a caller holds a lock; what is left out takes the values every lock here shares. */
export interface CollabLockOptions<T> {
  /** Time to live, seconds. */
  ttlSeconds?: number;
  /** Acquire attempts before giving up. */
  retryAttempts?: number;
  /** Delay between acquire attempts, ms. */
  retryDelayMs?: number;
  /**
   * How long to keep the lock after the section answered, ms. A section that
   * wrote a Yjs document keeps it until the write has spread: the Redis
   * extension sends a change after the transaction, so the next holder on
   * another instance would otherwise read a copy without it.
   */
  keepMs?: (result: T) => number;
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
 * @param busy - Builds the error thrown when the lock stays held.
 * @param options - TTL, retry budget, and how long the lock outlives the section.
 * @returns Whatever `fn` resolves to.
 * @throws {Error} What `busy` returns, when the lock cannot be acquired within the retry budget.
 */
export async function withCollabLock<T>(
  key: string,
  fn: () => Promise<T>,
  busy: () => Error,
  options: CollabLockOptions<T> = {},
): Promise<T> {
  const { ttlSeconds = LOCK_TTL_SECONDS, retryAttempts = RETRY_ATTEMPTS, retryDelayMs = RETRY_DELAY_MS, keepMs } = options;
  const redis = getCollabRedis();
  const token = randomUUID();

  let acquired = false;
  for (let attempt = 0; attempt < retryAttempts; attempt++) {
    const res = await redis.set(key, token, "EX", ttlSeconds, "NX");
    if (res === "OK") {
      acquired = true;
      break;
    }
    if (attempt < retryAttempts - 1) await delay(retryDelayMs);
  }
  if (!acquired) throw busy();

  let keep = 0;
  try {
    const result = await fn();
    keep = keepMs?.(result) ?? 0;
    return result;
  } finally {
    // Swallowed on purpose: a throw inside `finally` replaces what the critical
    // section returned, so an unreachable Redis would turn a write that already
    // broadcast into an internal error. A release that never happened costs a
    // wait of one TTL, not correctness.
    try {
      if (keep > 0) await redis.eval(KEEP_SCRIPT, 1, key, token, keep);
      else await redis.eval(RELEASE_SCRIPT, 1, key, token);
    } catch (releaseError) {
      logger.warn({ err: releaseError, key }, "collab_lock_release_failed");
    }
  }
}
