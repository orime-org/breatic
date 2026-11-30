// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { and, desc, eq, isNull, sql } from "drizzle-orm";
import { db, textToolRuns, LIVE_UPDATES_CHANNEL, type DbTx, type LiveUpdate } from "@breatic/core";
import { TEXT_TOOL_LANGUAGES, TEXT_TOOL_TONES, type TextToolRunSummary, type TextToolRunDetail, type TextToolRunPage, type TextToolRunStatus } from "@breatic/shared";

const summarySelection = {
  id: textToolRuns.id, spaceId: textToolRuns.spaceId, tool: textToolRuns.tool,
  status: textToolRuns.status, options: textToolRuns.options,
  createdAt: sql<string>`to_char(${textToolRuns.createdAt} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`,
  finishedAt: textToolRuns.finishedAt,
};

/**
 * Keep choices only; original instructions, selections and context are not recovery metadata.
 * @param value - The original tool choices.
 * @returns Known public choices.
 */
function choices(value: Record<string, unknown>): TextToolRunSummary["options"] {
  const language = TEXT_TOOL_LANGUAGES.find((item) => item === value.language);
  const style = TEXT_TOOL_TONES.find((item) => item === value.style);
  return { ...(language === undefined ? {} : { language }), ...(style === undefined ? {} : { style }) };
}

/**
 * Map one SQL summary without returning actor identifiers or private columns.
 * @param row - Metadata selected from the result table.
 * @param row.id - The accepted run ID.
 * @param row.spaceId - The source Document ID.
 * @param row.tool - The original tool.
 * @param row.status - The persisted production state.
 * @param row.options - Its stored public choices.
 * @param row.createdAt - The full-precision database timestamp.
 * @param row.finishedAt - The terminal time, if known.
 * @returns The wire summary.
 */
function summary(row: {
  id: string; spaceId: string; tool: string; status: string;
  options: Record<string, unknown>; createdAt: string; finishedAt: Date | null;
}): TextToolRunSummary {
  return { id: row.id, spaceId: row.spaceId, tool: row.tool, status: row.status as TextToolRunStatus, options: choices(row.options), createdAt: row.createdAt, finishedAt: row.finishedAt?.toISOString() ?? null };
}

/** Facts accepted under the actor's account admission lock. */
export interface AcceptedTextRun {
  readonly id: string;
  readonly userId: string;
  readonly projectId: string;
  readonly spaceId: string;
  readonly accessVersion: number;
  readonly tool: string;
  readonly options: Record<string, unknown>;
}

/** Current-person lookup criteria; the caller has checked Project viewing. */
export interface TextRunQuery {
  readonly userId: string;
  readonly projectId: string;
  readonly spaceId?: string;
  readonly cursor?: { createdAt: string; id: string };
  readonly pageSize: number;
}

/**
 * Persist an accepted run before its computation begins.
 * @param input - The accepted facts.
 * @param tx - The account admission transaction.
 * @throws {Error} When the database refuses the write.
 */
export async function insertAcceptedTextRun(input: AcceptedTextRun, tx?: DbTx): Promise<void> {
  await (tx ?? db).insert(textToolRuns).values({
    id: input.id, actorUserId: input.userId, projectId: input.projectId,
    spaceId: input.spaceId, admittedAccessVersion: input.accessVersion,
    tool: input.tool, options: choices(input.options),
  });
}

/**
 * Read one current person's result without comparing the old admission epoch.
 * @param userId - The current actor.
 * @param projectId - Their current Project.
 * @param id - The requested run.
 * @returns Their result or null.
 * @throws {Error} When the database cannot read it.
 */
export async function getTextRun(userId: string, projectId: string, id: string): Promise<TextToolRunDetail | null> {
  const [row] = await db.select({ ...summarySelection, result: textToolRuns.result, knownUsage: textToolRuns.knownUsage })
    .from(textToolRuns).where(and(eq(textToolRuns.id, id), eq(textToolRuns.actorUserId, userId), eq(textToolRuns.projectId, projectId), isNull(textToolRuns.deletedAt))).limit(1);
  if (row === undefined) return null;
  const tokens = row.knownUsage?.tokens;
  return { ...summary(row), result: row.result, knownUsage: typeof tokens === "number" && Number.isSafeInteger(tokens) && tokens >= 0 ? { tokens } : null };
}

/**
 * Read metadata only, with a full precision timestamp cursor.
 * @param query - The actor, Project and optional Document.
 * @returns The bounded page.
 * @throws {Error} When the database cannot read it.
 */
export async function listTextRuns(query: TextRunQuery): Promise<TextToolRunPage> {
  if (!Number.isSafeInteger(query.pageSize) || query.pageSize <= 0) throw new RangeError("Invalid text run page size");
  const rows = await db.select(summarySelection).from(textToolRuns).where(and(
    eq(textToolRuns.actorUserId, query.userId), eq(textToolRuns.projectId, query.projectId), isNull(textToolRuns.deletedAt),
    query.spaceId === undefined ? undefined : eq(textToolRuns.spaceId, query.spaceId),
    query.cursor === undefined ? undefined : sql`(${textToolRuns.createdAt}, ${textToolRuns.id}) < (${query.cursor.createdAt}::timestamptz, ${query.cursor.id}::uuid)`,
  )).orderBy(desc(textToolRuns.createdAt), desc(textToolRuns.id)).limit(query.pageSize + 1);
  const runs = rows.slice(0, query.pageSize).map(summary);
  const hasMore = rows.length > query.pageSize;
  const last = runs[runs.length - 1];
  return { runs, hasMore, nextCursor: hasMore && last !== undefined ? JSON.stringify({ id: last.id, createdAt: last.createdAt }) : null };
}

/** The first finalizer alone writes a durable terminal state. */
export interface TextRunFinalization {
  readonly id: string;
  readonly status: "completed" | "failed" | "aborted";
  readonly result: string;
  readonly tokens: number | null;
  readonly stopReason: "freeze" | "client_left_or_stop" | null;
}

/**
 * Commit a terminal result before its invalidation signal or terminal frame.
 * @param input - Facts produced by the original run.
 * @returns Whether this invocation owned the terminal transition.
 * @throws {Error} When saving the result fails.
 */
export async function finalizeTextToolRun(input: TextRunFinalization): Promise<boolean> {
  return db.transaction(async (tx): Promise<boolean> => {
    const [changed] = await tx.update(textToolRuns).set({
      status: input.status, result: input.result,
      knownUsage: input.tokens === null ? null : { tokens: input.tokens },
      outputStopReason: input.stopReason, finishedAt: sql`now()`, updatedAt: sql`now()`,
    }).where(and(eq(textToolRuns.id, input.id), eq(textToolRuns.status, "running"), isNull(textToolRuns.deletedAt))).returning({ userId: textToolRuns.actorUserId });
    if (changed === undefined) return false;
    const update: LiveUpdate = { k: "text-tool-run", u: changed.userId, runId: input.id };
    await tx.execute(sql`select pg_notify(${LIVE_UPDATES_CHANNEL}, ${JSON.stringify(update)})`);
    return true;
  });
}
