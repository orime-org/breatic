// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The migration that says where an Agent runs (inner#2487): every
 * conversation already there runs online, and from then on a local one always
 * names its computer and an online one never does. Its columns are dropped
 * and the file replayed inside a transaction that is rolled back.
 */

import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import postgres from "postgres";

let sql: ReturnType<typeof postgres>;
let statements: string[];

beforeAll(async () => {
  sql = postgres(inject("DATABASE_URL"), { max: 2, prepare: false });
  const file = new URL("../../../../core/src/db/migrations/0167_local_agents.sql", import.meta.url);
  statements = (await readFile(file, "utf8")).split("--> statement-breakpoint");
});

afterAll(async () => {
  await sql?.end({ timeout: 5 });
});

class Rollback extends Error {}

/**
 * Run a case on a user's conversation made before the migration.
 * @param body - The case, given the transaction after the replay and the conversation's id.
 * @throws {Error} What the case throws.
 */
async function migrated(body: (tx: postgres.TransactionSql, conversationId: string) => Promise<void>): Promise<void> {
  await sql.begin(async (tx) => {
    const [user] = await tx<{ id: string }[]>`INSERT INTO users (email, email_verified) VALUES (${`local-${randomUUID()}@example.com`}, true) RETURNING id`;
    const [row] = await tx<{ id: string }[]>`
      INSERT INTO conversations (user_id, title, role_preset, role_prompt, avatar_color) VALUES (${user!.id}, 'Old', 'general', '', 'red') RETURNING id`;
    await tx.unsafe("ALTER TABLE conversations DROP COLUMN runs_on CASCADE, DROP COLUMN computer_id CASCADE, DROP COLUMN computer_name CASCADE");
    for (const statement of statements) await tx.unsafe(statement);
    await body(tx, row!.id);
    throw new Rollback();
  }).catch((err: unknown) => {
    if (!(err instanceof Rollback)) throw err;
  });
}

describe("the local Agents migration", () => {
  it("leaves every existing conversation online with no computer", async () => {
    await migrated(async (tx, id) => {
      expect(await tx`SELECT runs_on, computer_id, computer_name FROM conversations WHERE id = ${id}`).toEqual([
        { runs_on: "online", computer_id: null, computer_name: null },
      ]);
    });
  });

  it.each([
    ["a local one without a computer", { runs_on: "local", computer_id: null, computer_name: null }],
    ["a local one without its computer's name", { runs_on: "local", computer_id: randomUUID(), computer_name: null }],
    ["an online one with a computer", { runs_on: "online", computer_id: randomUUID(), computer_name: "Mac" }],
    ["a place that is neither", { runs_on: "elsewhere", computer_id: null, computer_name: null }],
  ])("refuses %s", async (_case, row) => {
    await expect(migrated(async (tx, id) => {
      await tx`UPDATE conversations SET ${tx(row)} WHERE id = ${id}`;
    })).rejects.toThrow(/check constraint/);
  });

  it("takes a local one that names its computer", async () => {
    await migrated(async (tx, id) => {
      const { count } = await tx`UPDATE conversations SET runs_on = 'local', computer_id = ${randomUUID()}, computer_name = 'Mac' WHERE id = ${id}`;
      expect(count).toBe(1);
    });
  });
});
