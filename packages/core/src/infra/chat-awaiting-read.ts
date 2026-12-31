// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The Redis sets of conversations whose Agent turn is paused at a read of Spaces, one per user and project. The
 * server writes them as turns pause and resume; a deployment's resume of new generation reads every one to announce
 * each waiting read again (inner#2522). They have no TTL: a paused turn waits until the user comes back.
 */
import { env } from "@core/config/env.js";
import { getRedis } from "@core/infra/redis.js";

/** One conversation paused at a read. */
export interface ChatAwaitingRead {
  userId: string;
  projectId: string;
  conversationId: string;
}

/**
 * The key of one user's set of conversations paused at a read in one project.
 * @param userId - The user the turns belong to.
 * @param projectId - The project the conversations are in.
 * @returns The Redis key.
 */
export function chatAwaitingReadKey(userId: string, projectId: string): string {
  return `${env.REDIS_KEY_PREFIX}:server:chat-awaiting-read:${userId}:${projectId}`;
}

/**
 * List every conversation paused at a read, across all users and projects.
 * @returns Each one with its user and project.
 * @throws {Error} When Redis refuses or cannot be reached.
 */
export async function listChatAwaitingReads(): Promise<ChatAwaitingRead[]> {
  const redis = getRedis();
  const prefix = `${env.REDIS_KEY_PREFIX}:server:chat-awaiting-read:`;
  const found: ChatAwaitingRead[] = [];
  let cursor = "0";
  do {
    const [next, keys] = await redis.scan(cursor, "MATCH", `${prefix}*`, "COUNT", 100);
    cursor = next;
    for (const key of keys) {
      const [userId, projectId] = key.slice(prefix.length).split(":");
      if (userId === undefined || projectId === undefined) continue;
      for (const conversationId of await redis.smembers(key)) found.push({ userId, projectId, conversationId });
    }
  } while (cursor !== "0");
  return found;
}
