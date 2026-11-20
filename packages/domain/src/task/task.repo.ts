// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Task repository — data access for the tasks table.
 *
 * Handles task lifecycle tracking with conditional timestamp updates.
 */

import { and, eq, desc, inArray, isNull, sql, type SQL } from "drizzle-orm";
import { db, type DbTx } from "@breatic/core";
import { tasks } from "@breatic/core";
import type { GenerationSource, TaskEntity } from "@breatic/shared";

/**
 * A task completed and waiting on its cost: not yet billed, and marked by `markCompleted` (inner#1743).
 * @returns The condition.
 */
function waitingOnCost(): SQL {
  return sql`${tasks.billedAt} IS NULL AND ${tasks.result} ? 'costWait'`;
}

/**
 * Every task but one waiting on its cost.
 * @returns The condition.
 */
function notWaitingOnCost(): SQL {
  return sql`NOT (${tasks.billedAt} IS NULL AND coalesce(${tasks.result} ? 'costWait', false))`;
}

/**
 * Resolve one bounded set of task provenance without guessing from producers.
 * @param ids - The captured generation-task identities.
 * @returns Live task rows in immutable-id order.
 * @throws {Error} When the database read fails.
 */
export async function findLiveTasksByIds(ids: readonly string[]): Promise<TaskEntity[]> {
  if (ids.length === 0) return [];
  const rows = await db.select().from(tasks).where(and(inArray(tasks.id, [...new Set(ids)]), isNull(tasks.deletedAt))).orderBy(tasks.id);
  return rows.map(toEntity);
}

/**
 * Convert a Drizzle row to a TaskEntity.
 * @param row - The raw Drizzle row selected from the `tasks` table.
 * @returns The mapped `TaskEntity`.
 */
function toEntity(row: typeof tasks.$inferSelect): TaskEntity {
  return {
    id: row.id,
    userId: row.userId,
    projectId: row.projectId,
    spaceId: row.spaceId,
    taskType: row.taskType,
    mode: row.mode as "append" | "overwrite",
    model: row.model,
    status: row.status,
    params: (row.params ?? {}),
    result: row.result,
    errorMessage: row.errorMessage,
    arqJobId: row.arqJobId,
    startedAt: row.startedAt,
    completedAt: row.completedAt,
    creditsUsed: row.creditsUsed,
    durationMs: row.durationMs,
    source: row.source,
    providerResultUrl: row.providerResultUrl,
    providerTaskId: row.providerTaskId,
    billedAt: row.billedAt,
    billedCredits: row.billedCredits,
    deletedAt: row.deletedAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

/**
 * Get a task by ID (excludes soft-deleted).
 * @param id - UUID of the task to fetch.
 * @returns The `TaskEntity`, or null if not found or soft-deleted.
 */
export async function getTaskById(id: string): Promise<TaskEntity | null> {
  const rows = await db
    .select()
    .from(tasks)
    .where(and(eq(tasks.id, id), isNull(tasks.deletedAt)))
    .limit(1);
  return rows[0] ? toEntity(rows[0]) : null;
}

/**
 * List active (non-deleted) tasks for a user, ordered by most recent.
 * @param userId - ID of the user whose tasks to list.
 * @param limit - Maximum rows to return; capped at 100. Defaults to 20.
 * @param offset - Number of rows to skip for pagination. Defaults to 0.
 * @returns The matching `TaskEntity` records.
 */
export async function listTasksByUser(
  userId: string,
  limit = 20,
  offset = 0,
): Promise<TaskEntity[]> {
  const cappedLimit = Math.min(limit, 100);
  const rows = await db
    .select()
    .from(tasks)
    .where(and(eq(tasks.userId, userId), isNull(tasks.deletedAt)))
    .orderBy(desc(tasks.createdAt))
    .limit(cappedLimit)
    .offset(offset);
  return rows.map(toEntity);
}

/**
 * Soft-delete a task (reserved for future "clear history" UI).
 * @param id - UUID of the task to soft-delete.
 */
export async function softDeleteTask(id: string): Promise<void> {
  await db
    .update(tasks)
    .set({ deletedAt: new Date(), updatedAt: new Date() })
    .where(eq(tasks.id, id));
}

/**
 * Create a new task in the `queued` default state.
 * @param data - The task fields to insert.
 * @param data.userId - ID of the user who owns the task.
 * @param data.projectId - ID of the project the task targets, if any.
 * @param data.spaceId - Space within the project the task writes results to. Required: the
 *   Worker writes to `project-{projectId}/canvas-{spaceId}` (v10 multi-doc layout). Plain
 *   UUID, no FK in PG — Spaces live in the Yjs `meta` doc.
 * @param data.taskType - Task type discriminator (e.g. AIGC mini-tool / generation kind).
 * @param data.mode - Required (spec §10.13 + §10.15). `"append"` for new-sibling flows,
 *   `"overwrite"` for in-place replacement (caller must hold the canvas-node Redis lock
 *   before reaching here).
 * @param data.params - Provider/tool parameters for the task.
 * @param data.model - Model identifier to run the task with, if applicable.
 * @param data.source - Which lane opened this task; defaults to `"task"`.
 * @param data.id - The row's id, when the caller held credits under it first.
 * @param tx - Optional transaction shared with activity admission.
 * @returns The created `TaskEntity`.
 */
export async function createTask(data: {
  userId: string;
  projectId?: string;
  spaceId: string;
  taskType: string;
  mode: "append" | "overwrite";
  params: Record<string, unknown>;
  model?: string;
  /**
   * One word from the vocabulary, so a lane outside it cannot be written.
   * The column carries an older default (`"canvas"`), and this is the sole
   * insert into that table — every row therefore comes through here and the
   * column default is never what lands.
   */
  source?: GenerationSource;
  /**
   * The row's id when the caller had to know it before the row existed: the
   * canvas route holds the run's credits under it first (inner#1611).
   */
  id?: string;
}, tx?: DbTx): Promise<TaskEntity> {
  const rows = await (tx ?? db)
    .insert(tasks)
    .values({
      ...(data.id === undefined ? {} : { id: data.id }),
      userId: data.userId,
      projectId: data.projectId,
      spaceId: data.spaceId,
      taskType: data.taskType,
      mode: data.mode,
      params: data.params,
      model: data.model,
      source: data.source ?? "task",
    })
    .returning();
  return toEntity(rows[0]!);
}

/**
 * Move a task to an end state and set its completed_at.
 * @param id - UUID of the task to update.
 * @param status - The end state.
 * @param options - Optional result/error and usage metrics to persist alongside the status.
 * @param options.result - Provider/tool result payload to store.
 * @param options.error - Error message to store on failure.
 * @param options.creditsUsed - Credits consumed by the task.
 * @param options.durationMs - Wall-clock duration of the task in milliseconds.
 * @param options.settles - Whether this failure is the last word on the task: `result.settledAt` is merged into the
 *   result it already holds in the same write (#1532 design 4.7), which the worker's re-entry guard reads.
 * @returns True when the row was written; false for a task waiting on its cost, which no status write touches.
 */
export async function updateTaskStatus(
  id: string,
  status: "completed" | "failed" | "cancelled",
  options?: {
    result?: Record<string, unknown>;
    error?: string;
    creditsUsed?: number;
    durationMs?: number;
    settles?: boolean;
  },
): Promise<boolean> {
  const now = new Date();
  const updates: Record<string, unknown> = {
    status,
    updatedAt: now,
    completedAt: now,
  };
  if (options?.result !== undefined) updates.result = options.result;
  // Merged, so what the run recorded on the result (callbackMode, outputGrants, the model) stays.
  else if (options?.settles === true) {
    updates.result = sql`coalesce(${tasks.result}, '{}'::jsonb) || jsonb_build_object('settledAt', ${now.toISOString()}::text)`;
  }
  if (options?.error !== undefined) updates.errorMessage = options.error;
  if (options?.creditsUsed !== undefined) updates.creditsUsed = options.creditsUsed;
  if (options?.durationMs !== undefined) updates.durationMs = options.durationMs;

  const rows = await db.update(tasks).set(updates).where(and(eq(tasks.id, id), notWaitingOnCost())).returning({ id: tasks.id });
  return rows.length > 0;
}

/**
 * Record that a model run went to Cloudflare (#1532 design 4.7): `callbackMode` and the output grants it opened, in
 * one write merged into the task's result, before its ai_ instance starts. "Holds callbackMode" is "its grants are
 * open".
 * @param id - The task.
 * @param outputGrants - One grant per output, in output order.
 */
export async function recordCallbackMode(id: string, outputGrants: readonly unknown[]): Promise<void> {
  await db
    .update(tasks)
    .set({
      result: sql`coalesce(${tasks.result}, '{}'::jsonb) || ${JSON.stringify({ callbackMode: true, outputGrants })}::jsonb`,
      updatedAt: new Date(),
    })
    .where(eq(tasks.id, id));
}

/**
 * Set the ARQ/BullMQ job ID on a task.
 * @param id - UUID of the task to update.
 * @param jobId - Queue job ID linking the task to its enqueued worker job.
 */
export async function setJobId(id: string, jobId: string): Promise<void> {
  await db
    .update(tasks)
    .set({ arqJobId: jobId, updatedAt: new Date() })
    .where(eq(tasks.id, id));
}

/**
 * Mark a task running on a job and keep its first start.
 * @param id - UUID of the task.
 * @param jobId - The BullMQ job running it.
 * @param now - The start to keep when the row has none yet.
 * @returns The start the row holds after the write.
 * @throws {Error} When the task row does not exist.
 */
export async function markRunning(id: string, jobId: string, now: Date): Promise<Date> {
  const [row] = await db
    .update(tasks)
    .set({
      arqJobId: jobId,
      status: "running",
      startedAt: sql`coalesce(${tasks.startedAt}, ${now.toISOString()}::timestamptz)`,
      updatedAt: now,
    })
    .where(eq(tasks.id, id))
    .returning({ startedAt: tasks.startedAt });
  if (!row?.startedAt) throw new Error(`task ${id} has no row to mark running`);
  return row.startedAt;
}

/**
 * Record the provider result URL — marks the task as "past the point of
 * no provider retry". Subsequent Worker pickups of this task (e.g. after
 * a Worker crash) must check this field and fail-fast if it's set,
 * because the provider has already been invoked once.
 * @param id - Task UUID
 * @param providerResultUrl - URL returned by the provider (pre-persistence)
 */
export async function recordProviderResult(
  id: string,
  providerResultUrl: string,
): Promise<void> {
  await db
    .update(tasks)
    .set({ providerResultUrl, updatedAt: new Date() })
    .where(eq(tasks.id, id));
}

/**
 * CAS update: mark the task as completed AND set the billing guard in
 * a single atomic step. Returns `true` if this call was the one that
 * transitioned the task to completed (first winner), `false` if the
 * task was already completed by another Worker.
 *
 * The `billed_at` column is set here as the idempotency guard: only the
 * call that wins it records the task's charge request, in the same
 * transaction (inner#1617).
 * @param id - UUID of the task to mark completed.
 * @param result - Provider/tool result payload to persist on the task.
 * @param creditsUsed - Credits consumed; also written to the `billed_credits` guard column.
 * @param durationMs - Wall-clock duration of the task in milliseconds.
 * @param tx - The completion's transaction, which also records the charge request.
 * @returns `true` if this call performed the transition, `false` if already completed
 */
export async function markCompletedAndBill(
  id: string,
  result: Record<string, unknown>,
  creditsUsed: number,
  durationMs: number,
  tx: DbTx,
): Promise<boolean> {
  const now = new Date();
  const rows = await tx
    .update(tasks)
    .set({
      status: "completed",
      result,
      creditsUsed,
      durationMs,
      completedAt: now,
      billedAt: now,
      billedCredits: creditsUsed,
      updatedAt: now,
    })
    .where(and(eq(tasks.id, id), isNull(tasks.billedAt)))
    .returning({ id: tasks.id });
  return rows.length > 0;
}

/** What a task holds of its media run. */
export interface StoredTicket {
  /** provider's ticket, opaque here; null before the first one. */
  ticket: ({ version: number } & Record<string, unknown>) | null;
  /** When a send of it began, while one is in flight. */
  sendingAt: Date | null;
}

/**
 * The ticket a task holds and whether a send of it is in flight.
 * @param id - The task.
 * @returns What it holds; nothing for a missing row.
 */
export async function getProviderTicket(id: string): Promise<StoredTicket> {
  const [row] = await db
    .select({ ticket: tasks.providerTicket, sendingAt: tasks.providerSendingAt })
    .from(tasks)
    .where(eq(tasks.id, id));
  return { ticket: (row?.ticket as StoredTicket["ticket"] | undefined) ?? null, sendingAt: row?.sendingAt ?? null };
}

/**
 * Store a ticket over an older one: a run that kept an older ticket cannot write it back over a newer one.
 * @param id - The task.
 * @param ticket - provider's ticket.
 * @returns True when it was stored.
 */
export async function storeTicket(id: string, ticket: { version: number } & Record<string, unknown>): Promise<boolean> {
  const rows = await db
    .update(tasks)
    .set({ providerTicket: ticket, providerTicketVersion: ticket.version, updatedAt: new Date() })
    .where(and(eq(tasks.id, id), sql`coalesce(${tasks.providerTicketVersion}, -1) < ${ticket.version}`))
    .returning({ id: tasks.id });
  return rows.length > 0;
}

/**
 * Mark a send of the stored ticket in flight, before the paid request goes out.
 * @param id - The task.
 */
export async function markSending(id: string): Promise<void> {
  await db.update(tasks).set({ providerSendingAt: new Date(), updatedAt: new Date() }).where(eq(tasks.id, id));
}

/**
 * Clear the mark of a send in flight, once its answer is stored.
 * @param id - The task.
 */
export async function clearSending(id: string): Promise<void> {
  await db.update(tasks).set({ providerSendingAt: null, updatedAt: new Date() }).where(eq(tasks.id, id));
}

/**
 * Complete a task whose cost is still being looked up: status, result and duration, `billed_at` left empty. The
 * result carries `costWait`, which marks the wait.
 * @param id - The task.
 * @param result - Its result, with `costWait` and the pending lookups.
 * @param durationMs - How long the run took from its first start.
 * @returns True for the call that completed it; false once it is completed and waiting, or billed.
 */
export async function markCompleted(id: string, result: Record<string, unknown>, durationMs: number): Promise<boolean> {
  const now = new Date();
  const rows = await db
    .update(tasks)
    .set({ status: "completed", result, durationMs, completedAt: now, updatedAt: now })
    .where(and(eq(tasks.id, id), notWaitingOnCost(), isNull(tasks.billedAt)))
    .returning({ id: tasks.id });
  return rows.length > 0;
}

/**
 * Write back what the lookups of a task waiting on its cost found.
 * @param id - The task.
 * @param result - Its result with the lookups' answers.
 * @returns True when written; false once it is billed.
 */
export async function updateCostWait(id: string, result: Record<string, unknown>): Promise<boolean> {
  const rows = await db
    .update(tasks)
    .set({ result, updatedAt: new Date() })
    .where(and(eq(tasks.id, id), waitingOnCost()))
    .returning({ id: tasks.id });
  return rows.length > 0;
}

/**
 * CAS: bill a task completed earlier, setting the guard only the first call sets.
 * @param id - The task.
 * @param credits - What the run consumed.
 * @param tx - The billing's transaction, which also records the charge request.
 * @returns True for the call that billed it.
 */
export async function markBilled(id: string, credits: number, tx: DbTx): Promise<boolean> {
  const now = new Date();
  const rows = await tx
    .update(tasks)
    .set({ billedAt: now, billedCredits: credits, creditsUsed: credits, updatedAt: now })
    .where(and(eq(tasks.id, id), isNull(tasks.billedAt)))
    .returning({ id: tasks.id });
  return rows.length > 0;
}
