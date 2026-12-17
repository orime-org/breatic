// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Distributed lock that serializes every Space RPC that changes a project's
 * Space count — `space:create`, `space:restore`, `space:delete` — per
 * project ACROSS collab instances.
 *
 * Production runs multiple collab instances synced via Redis pub/sub.
 * Both count guards — "a project keeps at least one Space" and "a project
 * holds at most `MAX_SPACES_PER_PROJECT`" — read a count and then write, a
 * classic read-modify-write. Two collaborators on DIFFERENT instances each
 * see their own not-yet-synced meta doc, so without this lock both could pass
 * a guard and the project could race to zero Spaces or past the cap. The lock
 * makes each critical section (authoritative PG count + meta mutation + PG
 * content-row write) mutually exclusive per project across every instance.
 *
 * It lives on the collab-coordination Redis (`REDIS_COLLAB_URL`, DB3) —
 * the same connection family as the Hocuspocus cross-instance pub/sub —
 * not on the app-tier lock DB (DB0) or the cross-service Streams (DB2).
 *
 * The lock itself (token, release, TTL) is `collab-lock.ts`. This section, a
 * PG count, a meta transact and a PG row write, stays far under its TTL.
 */
import { env } from "@breatic/core";
import { withCollabLock } from "@collab/services/collab-lock.js";

/**
 * Thrown when the per-project Space count lock could not be acquired within
 * the retry budget — other Space changes held it the whole time. The caller
 * maps this to `BUSY` so the user is told to try again.
 */
export class SpaceCountLockBusyError extends Error {
  /**
   * Build the busy error for a project whose Space count lock is held.
   * @param projectId - Project whose lock was contended.
   */
  constructor(projectId: string) {
    super(`space count lock busy for project ${projectId}`);
    this.name = "SpaceCountLockBusyError";
  }
}

/**
 * Build the per-project Space count lock key. The key keeps its original
 * `space-delete` segment so instances on either side of a deploy share it.
 * @param projectId - Project the lock scopes.
 * @returns Redis key `{env}:collab:lock:space-delete:{projectId}`.
 */
export function spaceCountLockKey(projectId: string): string {
  return `${env.ENV}:collab:lock:space-delete:${projectId}`;
}

/**
 * Run `fn` while holding a per-project distributed lock so the Space RPCs that
 * change the Space count are serialized across collab instances.
 *
 * See `withCollabLock` for how it is taken and let go.
 * @param projectId - Project whose Space count changes are serialized.
 * @param fn - The critical section (count + write) to run under the lock.
 * @param opts - Optional retry/TTL overrides (mainly for tests).
 * @param opts.ttlSeconds - Lock TTL in seconds.
 * @param opts.retryAttempts - Acquire attempts before giving up.
 * @param opts.retryDelayMs - Delay between acquire attempts.
 * @returns Whatever `fn` resolves to.
 * @throws {SpaceCountLockBusyError} When the lock cannot be acquired within the retry budget.
 */
export async function withSpaceCountLock<T>(
  projectId: string,
  fn: () => Promise<T>,
  opts?: { ttlSeconds?: number; retryAttempts?: number; retryDelayMs?: number },
): Promise<T> {
  return await withCollabLock(spaceCountLockKey(projectId), fn, () => new SpaceCountLockBusyError(projectId), opts);
}
