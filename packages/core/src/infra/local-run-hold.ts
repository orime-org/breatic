// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Which users have a local Agent at work in a project (inner#2487).
 *
 * The server keeps it as it gives runs out and ends them; collab reads it
 * before it lets the page such an Agent works through edit without a seat.
 * One sorted set per user and project: a member per run, scored with the
 * moment its hold ends, so a run nobody ended stops counting by itself.
 */

import { env } from "@core/config/env.js";
import { getRedis } from "@core/infra/redis.js";

/** A run, and whose work in which project it is. */
export interface LocalRunHold {
  userId: string;
  projectId: string;
  runId: string;
}

/**
 * The key of a user's local runs in a project.
 * @param of - The user and the project.
 * @returns The key.
 * @throws {never} Never.
 */
const holdKey = (of: Omit<LocalRunHold, "runId">): string => `${env.REDIS_KEY_PREFIX}:local-runs:${of.projectId}:${of.userId}`;

/**
 * Say a run goes on, or goes on longer.
 * @param run - The run.
 * @param ms - For how long from now.
 * @throws {Error} When Redis refuses or cannot be reached.
 */
export async function holdLocalRun(run: LocalRunHold, ms: number): Promise<void> {
  const key = holdKey(run);
  // Every hold is given the same time, so the newest one outlasts the rest and the key with it.
  await getRedis().multi().zadd(key, Date.now() + ms, run.runId).pexpire(key, Math.max(ms, 1)).exec();
}

/**
 * Say a run is over.
 * @param run - The run.
 * @throws {Error} When Redis refuses or cannot be reached.
 */
export async function releaseLocalRun(run: LocalRunHold): Promise<void> {
  await getRedis().zrem(holdKey(run), run.runId);
}

/**
 * Whether a local Agent of a user is at work in a project.
 * @param of - The user and the project.
 * @returns True while at least one run goes on.
 * @throws {Error} When Redis refuses or cannot be reached.
 */
export async function hasLocalRun(of: Omit<LocalRunHold, "runId">): Promise<boolean> {
  return (await getRedis().zcount(holdKey(of), Date.now(), "+inf")) > 0;
}
