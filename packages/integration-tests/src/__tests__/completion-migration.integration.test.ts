// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The #1532 hand-written migration (design 4.11 "长媒体唤醒机制删除" and
 * "本改动删除（我们的服务）"; acceptance 13b, verification row 13b).
 *
 * `media_understanding_operations` loses its wake columns
 * (`dispatch_sequence`, `dispatch_state`, `dispatch_due_at`) with their index,
 * and the unread `local_abort_sequence`, `delivery_revision_cursor` and
 * `delivery_publications`. Dropping a column drops every constraint that
 * names it, so the migration drops `media_understanding_operations_input_revision_check`
 * first and rebuilds it as `CHECK (request_input_revision > 0 AND revision > 0)`.
 * `tasks` loses the ticket columns (`provider_ticket`, `provider_ticket_version`,
 * `provider_sending_at`) and `provider_task_id`.
 */

import { describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { db, initCore, users } from "@breatic/core";
import { getUnderstandOperation, openUnderstandOperation } from "@breatic/domain";

initCore(process.env);

const DROPPED_OPERATION_COLUMNS = [
  "dispatch_sequence",
  "dispatch_state",
  "dispatch_due_at",
  "local_abort_sequence",
  "delivery_revision_cursor",
  "delivery_publications",
];

const DROPPED_TASK_COLUMNS = ["provider_ticket", "provider_ticket_version", "provider_sending_at", "provider_task_id"];

/**
 * The columns of one table that are among the given names.
 * @param table - The table.
 * @param names - The column names to look for.
 * @returns The ones that exist, sorted.
 */
async function presentColumns(table: string, names: readonly string[]): Promise<string[]> {
  const rows = await db.execute(sql`
    SELECT column_name FROM information_schema.columns
    WHERE table_schema = current_schema() AND table_name = ${table}
      AND column_name IN (${sql.join(names.map((name) => sql`${name}`), sql`, `)})
  `);
  return rows.map((row) => String(row.column_name)).sort();
}

describe("the #1532 migration on media_understanding_operations", () => {
  it("drops the three wake columns and the three unread delivery columns", async () => {
    expect(await presentColumns("media_understanding_operations", DROPPED_OPERATION_COLUMNS)).toEqual([]);
  });

  it("drops the wake index", async () => {
    const rows = await db.execute(sql`
      SELECT indexname FROM pg_indexes
      WHERE schemaname = current_schema() AND indexname = 'media_understanding_operations_dispatch_idx'
    `);
    expect(rows).toHaveLength(0);
  });

  it("rebuilds the input-revision check on the remaining columns, so new code writes and revision 0 is still refused", async () => {
    const check = await db.execute(sql`
      SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint
      WHERE conname = 'media_understanding_operations_input_revision_check'
    `);
    expect(check).toHaveLength(1);
    const def = String(check[0]!.def);
    expect(def).toContain("request_input_revision > 0");
    expect(def).toContain("revision > 0");
    expect(def).not.toContain("dispatch_sequence");
    expect(def).not.toContain("delivery_revision_cursor");

    const userRows = await db.insert(users).values({
      email: `completion-migration-${randomUUID()}@example.test`,
      emailVerified: true,
    }).returning({ id: users.id });
    const opened = await openUnderstandOperation({
      actorUserId: userRows[0]!.id,
      originKind: "agent_turn",
      originKey: `turn:${randomUUID()}`,
      requestDigest: "sha256:completion-migration",
      sources: [{ sourceIndex: 0, assetId: randomUUID() }],
      question: "Describe the recording.",
      mode: "understand",
      locale: "en",
      model: "test-model",
      promptVersion: "test-v1",
      deadlineAt: new Date("2099-01-01T00:00:00.000Z"),
      recoveryGroupId: randomUUID(),
      logicalRequestId: randomUUID(),
      userActionId: randomUUID(),
    });
    expect((await getUnderstandOperation(opened.id))?.revision).toBe(1);

    const refused = await db.execute(sql`UPDATE media_understanding_operations SET revision = 0 WHERE id = ${opened.id}`)
      .then(() => null, (err: unknown) => err as { code?: string; cause?: { code?: string } });
    // A check violation, whether drizzle hands back the driver's error or wraps it.
    expect(refused?.code ?? refused?.cause?.code).toBe("23514");
  });
});

describe("the #1532 migration on tasks", () => {
  it("drops the provider ticket columns and provider_task_id", async () => {
    expect(await presentColumns("tasks", DROPPED_TASK_COLUMNS)).toEqual([]);
  });
});
