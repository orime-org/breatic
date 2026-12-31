// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Which of a user's conversations have an Agent turn running (#1394).
 *
 * A run goes on in the background, on whichever server instance opened it or,
 * for a local Agent, on the user's computer (inner#2487), so other tabs and
 * devices of the same user can only learn of it from Redis.
 * Each run holds one member of a sorted set keyed by user and project, named
 * `conversation id:run id` and scored by the moment it stops counting; the run
 * holds it from its opening stage, renews it with its hold on the conversation
 * and removes it once settled, whoever is reading (inner#1717). A process that
 * dies stops renewing, and its member runs out within one lease.
 *
 * The lease is the same span a run holds its conversation for:
 * `chat_run_lease_ms`, or `local_run_lease_ms` for a local Agent's run.
 */

import { env, getAgentConfig, getRedis } from "@breatic/core";
import { conversationRepo, REQUEST_SPACE_CONTENT } from "@breatic/domain";
import { awaitingCallIdOf, chatQueueKeys } from "@server/modules/chat-queue/chat-queue.service.js";
import * as messageRepo from "@server/modules/conversation/conversation-message.repo.js";

/** One running turn's hold on its conversation's place in the set. */
export interface RunningLease {
  /** Push the lease's end one lease length past now. */
  renew(): Promise<void>;
  /** Take the turn out of the set. */
  release(): Promise<void>;
}

/** Whose conversations, and in which project. */
interface RunningScope {
  userId: string;
  projectId: string;
}

/**
 * How long a lease counts without a renewal.
 * @returns The span in milliseconds.
 * @throws {never} Never.
 */
function leaseMs(): number {
  return getAgentConfig().chat_run_lease_ms;
}

/**
 * The key one user's leases in one project live under.
 * @param scope - Whose and which project.
 * @returns The Redis key.
 * @throws {never} Never.
 */
function keyOf(scope: RunningScope): string {
  return `${env.REDIS_KEY_PREFIX}:server:chat-running:${scope.userId}:${scope.projectId}`;
}

/**
 * Write a member's end time and keep the key alive as long as the newest lease.
 * @param key - The set.
 * @param member - The lease's member.
 * @param onlyExisting - Renewing: leave a member that is already gone gone.
 * @param ms - The lease's length.
 * @returns When both writes are done.
 * @throws {Error} When Redis refuses or cannot be reached.
 */
async function writeLease(key: string, member: string, onlyExisting: boolean, ms: number): Promise<void> {
  const until = Date.now() + ms;
  const tx = getRedis().multi();
  if (onlyExisting) tx.zadd(key, "XX", until, member);
  else tx.zadd(key, until, member);
  // The set holds leases of two lengths, a chat run's and a local run's
  // (inner#2487), so a shorter one never brings its end forward.
  tx.pexpire(key, ms, "NX");
  tx.pexpire(key, ms, "GT");
  await tx.exec();
}

/** A run and where it runs. */
type RunningRun = RunningScope & { conversationId: string; runId: string };

/**
 * A run's lease, whoever wrote it: any server instance may renew or release
 * a local run's (inner#2487).
 * @param run - The run.
 * @param ms - The lease's length.
 * @returns The lease.
 * @throws {never} Never.
 */
export function runningLeaseOf(run: RunningRun, ms: number = leaseMs()): RunningLease {
  const key = keyOf(run);
  // One member per run: a run that goes straight on to the next holds the
  // next one's before letting its own go, and neither takes the other's away.
  const member = `${run.conversationId}:${run.runId}`;
  return {
    renew: () => writeLease(key, member, true, ms),
    release: async () => {
      await getRedis().zrem(key, member);
    },
  };
}

/**
 * Mark a conversation as having a turn running.
 * @param scope - Whose conversation, in which project, and which one.
 * @param scope.userId - The user the turn belongs to.
 * @param scope.projectId - The project the conversation is in.
 * @param scope.conversationId - The conversation.
 * @param scope.runId - The run that holds it.
 * @param ms - The lease's length.
 * @returns The lease, to renew with the run's hold and release once it is settled.
 * @throws {Error} When Redis refuses or cannot be reached.
 */
export async function holdRunning(scope: RunningRun, ms: number = leaseMs()): Promise<RunningLease> {
  await writeLease(keyOf(scope), `${scope.conversationId}:${scope.runId}`, false, ms);
  return runningLeaseOf(scope, ms);
}

/**
 * The caller's conversations in a project with a turn running now.
 * @param scope - Whose and which project.
 * @param scope.userId - The signed-in user; only their own leases are read.
 * @param scope.projectId - The project.
 * @returns Each conversation once, in no particular order.
 * @throws {Error} When Redis refuses or cannot be reached.
 */
export async function runningConversationIds(scope: RunningScope): Promise<string[]> {
  const key = keyOf(scope);
  const now = Date.now();
  const redis = getRedis();
  await redis.zremrangebyscore(key, "-inf", now);
  const members = await redis.zrangebyscore(key, now, "+inf");
  return [...new Set(members.map((member) => member.slice(0, member.lastIndexOf(":"))))];
}

/**
 * The key one user's conversations paused at a read of Spaces live under, in
 * one project (inner#2258).
 * @param scope - Whose and which project.
 * @returns The Redis key.
 * @throws {never} Never.
 */
function awaitingKeyOf(scope: RunningScope): string {
  return `${env.REDIS_KEY_PREFIX}:server:chat-awaiting-read:${scope.userId}:${scope.projectId}`;
}

/**
 * Note whether a conversation's turn is paused at a read of Spaces, for a
 * page opened later to answer it (inner#2258). A turn that settles waiting at
 * a read marks it; one that settles any other way, and an answer to the read,
 * take it off; a deleted conversation is taken off when the list is read. It
 * has no lease: a paused turn waits until the user comes back.
 * @param scope - Whose conversation, in which project, and which one.
 * @param scope.userId - The user the turn belongs to.
 * @param scope.projectId - The project the conversation is in.
 * @param scope.conversationId - The conversation.
 * @param awaiting - Whether it is paused at a read now.
 * @returns When Redis has it.
 * @throws {Error} When Redis refuses or cannot be reached.
 */
export async function markAwaitingRead(scope: RunningScope & { conversationId: string }, awaiting: boolean): Promise<void> {
  const key = awaitingKeyOf(scope);
  if (awaiting) await getRedis().sadd(key, scope.conversationId);
  else await getRedis().srem(key, scope.conversationId);
}

/**
 * The caller's conversations in a project whose turn is paused at a read of
 * Spaces (inner#2258). One deleted, or no longer in the project, is taken off
 * as it is found: deleting a conversation does not touch the list.
 *
 * A turn paused at a read before the list was kept (the old card, same tool)
 * is on no list, so the conversations not on it are looked at too: one whose
 * turn waits on a `request_space_content` call is put on the list and listed,
 * and found there cheaply from then on. Every read of `GET /chat/agent-status`
 * looks: a Project page's read when it opens, comes back into view or comes
 * back from the back/forward cache, and the conversation list's poll; the
 * 3-second sync of the conversation on screen does not.
 * @param scope - Whose and which project.
 * @param scope.userId - The signed-in user; only their own are read.
 * @param scope.projectId - The project.
 * @returns Each conversation once, in no particular order.
 * @throws {Error} When Redis or the database refuses or cannot be reached.
 */
export async function awaitingReadConversationIds(scope: RunningScope): Promise<string[]> {
  const key = awaitingKeyOf(scope);
  const redis = getRedis();
  const [listed, live] = await Promise.all([
    redis.smembers(key),
    conversationRepo.liveIdsInProject(scope.userId, scope.projectId),
  ]);
  const liveSet = new Set(live);
  const gone = listed.filter((id) => !liveSet.has(id));
  if (gone.length > 0) await redis.srem(key, ...gone);
  const kept = listed.filter((id) => liveSet.has(id));
  const keptSet = new Set(kept);
  const unlisted = live.filter((id) => !keptSet.has(id));
  if (unlisted.length === 0) return kept;
  const waitsOn = await redis.mget(unlisted.map((id) => chatQueueKeys(id).awaiting));
  const found: string[] = [];
  for (const [i, id] of unlisted.entries()) {
    const toolCallId = awaitingCallIdOf(waitsOn[i] ?? null);
    if (toolCallId && (await messageRepo.awaitingCallTool(id, toolCallId)) === REQUEST_SPACE_CONTENT) found.push(id);
  }
  if (found.length > 0) await redis.sadd(key, ...found);
  return [...kept, ...found];
}
