// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The migration that makes every conversation an Agent (inner#2250 design 6,
 * acceptance 13 and 17).
 *
 * It adds the Agent's columns to `conversations` and fills them for the rows
 * already there: each user's conversations in a project keep the order they
 * were shown in before the upgrade (`updated_at DESC, id DESC`) as
 * `sort_order` 0, 1, 2…; their default colours run through the seven palette
 * hues in that order, so neighbours never share one; and every conversation is
 * marked read up to its newest turn, so nothing shows a new result the moment
 * the upgrade lands. Every existing conversation gets the English General
 * role template as its own copy, so it reads the same working method it read
 * before the split (inner#2250 design 6); after that, both role columns are
 * required on every insert.
 *
 * The migration is found by content rather than by number, since its number
 * is taken when it is written. Each case drops the columns it adds inside a
 * transaction that is rolled back, seeds rows the way the old schema held
 * them, and replays the migration.
 */

import { describe, it, expect, beforeAll, afterAll, inject } from "vitest";
import { readdir, readFile } from "node:fs/promises";
import postgres from "postgres";

const MIGRATIONS = new URL("../../../../core/src/db/migrations/", import.meta.url);

/** The columns the migration adds; dropping them returns the table to its old shape. */
const ADDED = [
  "avatar_emoji",
  "avatar_asset_id",
  "avatar_pending_key",
  "role_preset",
  "role_prompt",
  "avatar_color",
  "sort_order",
  "read_turn_index",
] as const;

const PALETTE = ["red", "orange", "green", "blue", "violet", "pink", "teal"];

/**
 * The English General role template as this migration shipped it: its own
 * literal, which every existing conversation keeps as its copy whatever the
 * catalog says later (inner#2322 adds a sentence to the catalog's).
 * @returns Its text.
 */
function englishGeneral(): string {
  const literal = /\$role\$([\s\S]*?)\$role\$/.exec(statements.join("--> statement-breakpoint"))?.[1];
  if (literal === undefined) throw new Error("the migration holds no $role$ literal");
  return literal;
}

let sql: ReturnType<typeof postgres>;
let statements: string[] = [];

beforeAll(async () => {
  sql = postgres(inject("DATABASE_URL"), { max: 2, prepare: false, connection: { application_name: "agent-rail-migration-test" } });
  for (const name of (await readdir(MIGRATIONS)).filter((n) => n.endsWith(".sql")).sort()) {
    const text = await readFile(new URL(name, MIGRATIONS), "utf8");
    if (/read_turn_index/.test(text) && /sort_order/.test(text) && /conversations/.test(text)) {
      statements = text.split("--> statement-breakpoint");
    }
  }
});

afterAll(async () => {
  await sql?.end({ timeout: 5 });
});

class Rollback extends Error {}

/**
 * Run `body` against the table as it stood before the migration, in a
 * transaction that is always rolled back.
 * @param body - Seeds, replays the migration and reads what it left.
 * @returns What `body` returned.
 * @throws {Error} when no migration adds the Agent's columns
 */
async function beforeMigration<T>(body: (tx: postgres.TransactionSql) => Promise<T>): Promise<T> {
  if (statements.length === 0) throw new Error("no migration under core/src/db/migrations adds read_turn_index and sort_order to conversations");
  let result: T | undefined;
  await sql
    .begin(async (tx) => {
      for (const column of ADDED) await tx.unsafe(`ALTER TABLE conversations DROP COLUMN IF EXISTS ${column} CASCADE`);
      result = await body(tx);
      throw new Rollback();
    })
    .catch((err: unknown) => {
      if (!(err instanceof Rollback)) throw err;
    });
  return result as T;
}

/**
 * Replay every statement of the migration.
 * @param tx - The transaction to run them in.
 */
async function migrate(tx: postgres.TransactionSql): Promise<void> {
  for (const statement of statements) await tx.unsafe(statement);
}

let seq = 0;

/**
 * Seed a user with a project, in the old schema.
 * @param tx - Where to write.
 * @returns The ids.
 */
async function seedOwner(tx: postgres.TransactionSql): Promise<{ userId: string; projectId: string }> {
  const tag = `arm-${seq++}-${Date.now().toString(36)}`;
  const [user] = await tx<{ id: string }[]>`
    INSERT INTO users (email, email_verified) VALUES (${`${tag}@example.com`}, true) RETURNING id
  `;
  const [studio] = await tx<{ id: string }[]>`
    INSERT INTO studios (created_by_user_id, slug, type, name) VALUES (${user!.id}, ${`${tag}-s`}, 'personal', ${tag}) RETURNING id
  `;
  const [project] = await tx<{ id: string }[]>`
    INSERT INTO projects (studio_id, created_by_user_id, name, slug) VALUES (${studio!.id}, ${user!.id}, ${tag}, ${`${tag}-p`}) RETURNING id
  `;
  return { userId: user!.id, projectId: project!.id };
}

/**
 * Seed a conversation last used `secondsAgo` seconds before a fixed instant.
 * @param tx - Where to write.
 * @param owner - Whose, and where.
 * @param owner.userId - Its owner.
 * @param owner.projectId - Its project.
 * @param secondsAgo - How long before the instant it was last used.
 * @returns Its id.
 */
async function seedConversation(
  tx: postgres.TransactionSql,
  owner: { userId: string; projectId: string },
  secondsAgo: number,
): Promise<string> {
  const [row] = await tx<{ id: string }[]>`
    INSERT INTO conversations (user_id, project_id, updated_at)
    VALUES (${owner.userId}, ${owner.projectId}, '2026-06-01T00:00:00Z'::timestamptz - ${`${secondsAgo} seconds`}::interval)
    RETURNING id
  `;
  return row!.id;
}

/**
 * The order the list showed before the upgrade.
 * @param tx - Where to read.
 * @param owner - Whose, and where.
 * @param owner.userId - Their owner.
 * @param owner.projectId - Their project.
 * @returns Ids, top first.
 */
async function oldOrder(tx: postgres.TransactionSql, owner: { userId: string; projectId: string }): Promise<string[]> {
  const rows = await tx<{ id: string }[]>`
    SELECT id FROM conversations WHERE user_id = ${owner.userId} AND project_id = ${owner.projectId} AND deleted_at IS NULL
    ORDER BY updated_at DESC, id DESC
  `;
  return rows.map((r) => r.id);
}

/**
 * What the migration left on a user's conversations in a project.
 * @param tx - Where to read.
 * @param owner - Whose, and where.
 * @param owner.userId - Their owner.
 * @param owner.projectId - Their project.
 * @returns Each row's id, order and colour, by the new order.
 */
async function backfilled(
  tx: postgres.TransactionSql,
  owner: { userId: string; projectId: string },
): Promise<Array<{ id: string; sort_order: number; avatar_color: string }>> {
  return await tx.unsafe<Array<{ id: string; sort_order: number; avatar_color: string }>>(
    `SELECT id, sort_order, avatar_color FROM conversations
     WHERE user_id = $1 AND project_id = $2 AND deleted_at IS NULL ORDER BY sort_order ASC, id ASC`,
    [owner.userId, owner.projectId],
  );
}

describe("the order every user already saw", () => {
  it("becomes sort_order 0, 1, 2… per user and project, last used first", async () => {
    const result = await beforeMigration(async (tx) => {
      const owner = await seedOwner(tx);
      for (const ago of [50, 10, 30, 40, 20]) await seedConversation(tx, owner, ago);
      const before = await oldOrder(tx, owner);
      await migrate(tx);
      return { before, after: await backfilled(tx, owner) };
    });

    expect(result.after.map((r) => r.id)).toEqual(result.before);
    expect(result.after.map((r) => r.sort_order)).toEqual([0, 1, 2, 3, 4]);
  });

  it("breaks a tie in last use by id, descending, as the old list did", async () => {
    const result = await beforeMigration(async (tx) => {
      const owner = await seedOwner(tx);
      for (let i = 0; i < 4; i++) await seedConversation(tx, owner, 5);
      const before = await oldOrder(tx, owner);
      await migrate(tx);
      return { before, after: await backfilled(tx, owner) };
    });

    expect(result.after.map((r) => r.id)).toEqual(result.before);
    expect(result.after.map((r) => r.sort_order)).toEqual([0, 1, 2, 3]);
  });

  it("numbers each user's project on its own, from zero", async () => {
    const result = await beforeMigration(async (tx) => {
      const a = await seedOwner(tx);
      const b = await seedOwner(tx);
      const aSecond = { userId: a.userId, projectId: b.projectId };
      for (const ago of [3, 1, 2]) await seedConversation(tx, a, ago);
      for (const ago of [7, 6]) await seedConversation(tx, b, ago);
      for (const ago of [9]) await seedConversation(tx, aSecond, ago);
      await migrate(tx);
      return {
        a: (await backfilled(tx, a)).map((r) => r.sort_order),
        b: (await backfilled(tx, b)).map((r) => r.sort_order),
        aSecond: (await backfilled(tx, aSecond)).map((r) => r.sort_order),
      };
    });

    expect(result).toEqual({ a: [0, 1, 2], b: [0, 1], aSecond: [0] });
  });
});

describe("the default colours the migration hands out", () => {
  it("run through the seven palette hues in order, so no two neighbours share one", async () => {
    const after = await beforeMigration(async (tx) => {
      const owner = await seedOwner(tx);
      for (let ago = 1; ago <= 16; ago++) await seedConversation(tx, owner, ago);
      await migrate(tx);
      return backfilled(tx, owner);
    });

    const colours = after.map((r) => r.avatar_color);
    expect(colours).toHaveLength(16);
    for (const colour of colours) expect(PALETTE).toContain(colour);
    expect(new Set(colours.slice(0, 7)).size).toBe(7);
    for (let i = 0; i + 7 < colours.length; i++) expect(colours[i + 7]).toBe(colours[i]);
    for (let i = 0; i + 1 < colours.length; i++) expect(colours[i + 1]).not.toBe(colours[i]);
  });
});

describe("what the user has read", () => {
  it("is every conversation's newest turn, and zero for one with no messages", async () => {
    const result = await beforeMigration(async (tx) => {
      const owner = await seedOwner(tx);
      const talked = await seedConversation(tx, owner, 2);
      const silent = await seedConversation(tx, owner, 1);
      for (const turn of [1, 2, 3]) {
        await tx`
          INSERT INTO conversation_messages (conversation_id, user_id, role, turn_index, seq, parts)
          VALUES (${talked}, ${owner.userId}, 'user', ${turn}, 0, ${tx.json([{ type: "text", text: "hi" }])}),
                 (${talked}, ${owner.userId}, 'assistant', ${turn}, 1, ${tx.json([{ type: "text", text: "hello" }])})
        `;
      }
      await migrate(tx);
      const rows = await tx<{ id: string; read_turn_index: number }[]>`
        SELECT id, read_turn_index FROM conversations WHERE id IN (${talked}, ${silent})
      `;
      return Object.fromEntries(rows.map((r) => [r.id === talked ? "talked" : "silent", r.read_turn_index]));
    });

    expect(result).toEqual({ talked: 3, silent: 0 });
  });
});

describe("the Agent's columns after the migration", () => {
  it("start with no emoji, picture or upload on an existing conversation", async () => {
    const row = await beforeMigration(async (tx) => {
      const owner = await seedOwner(tx);
      const id = await seedConversation(tx, owner, 1);
      await migrate(tx);
      const [r] = await tx<Record<string, unknown>[]>`
        SELECT avatar_emoji, avatar_asset_id, avatar_pending_key FROM conversations WHERE id = ${id}
      `;
      return r;
    });

    expect(row).toEqual({ avatar_emoji: null, avatar_asset_id: null, avatar_pending_key: null });
  });

  it("give every existing conversation, deleted ones included, a copy of the English General template", async () => {
    const rows = await beforeMigration(async (tx) => {
      const owner = await seedOwner(tx);
      await seedConversation(tx, owner, 1);
      const gone = await seedConversation(tx, owner, 2);
      await tx`UPDATE conversations SET deleted_at = now() WHERE id = ${gone}`;
      await migrate(tx);
      return await tx<{ role_preset: string | null; role_prompt: string | null }[]>`
        SELECT role_preset, role_prompt FROM conversations WHERE user_id = ${owner.userId}
      `;
    });

    expect(rows).toHaveLength(2);
    for (const row of rows) expect(row).toEqual({ role_preset: "general", role_prompt: englishGeneral() });
  });

  it("allow only the five templates, require both role columns, and take an emptied text", async () => {
    const outcome = await beforeMigration(async (tx) => {
      const owner = await seedOwner(tx);
      const id = await seedConversation(tx, owner, 1);
      await migrate(tx);
      /**
       * Try a write inside a savepoint and say whether the database refused it.
       * @param write - The statement.
       * @returns True when it was refused.
       */
      const refused = async (write: string): Promise<boolean> => {
        try {
          await tx.savepoint(async (sp) => {
            await sp.unsafe(write, [id]);
          });
          return false;
        } catch {
          return true;
        }
      };
      return {
        unknownTemplate: await refused(`UPDATE conversations SET role_preset = 'producer' WHERE id = $1`),
        custom: await refused(`UPDATE conversations SET role_preset = 'custom' WHERE id = $1`),
        noTemplate: await refused(`UPDATE conversations SET role_preset = NULL WHERE id = $1`),
        noText: await refused(`UPDATE conversations SET role_prompt = NULL WHERE id = $1`),
        general: await refused(`UPDATE conversations SET role_preset = 'general', role_prompt = 'Be a critic.' WHERE id = $1`),
        director: await refused(`UPDATE conversations SET role_preset = 'director', role_prompt = 'x' WHERE id = $1`),
        screenwriter: await refused(`UPDATE conversations SET role_preset = 'screenwriter' WHERE id = $1`),
        artDirector: await refused(`UPDATE conversations SET role_preset = 'art_director' WHERE id = $1`),
        storyboard: await refused(`UPDATE conversations SET role_preset = 'storyboard_artist' WHERE id = $1`),
        emptied: await refused(`UPDATE conversations SET role_prompt = '' WHERE id = $1`),
      };
    });

    expect(outcome).toEqual({
      unknownTemplate: true,
      custom: true,
      noTemplate: true,
      noText: true,
      general: false,
      director: false,
      screenwriter: false,
      artDirector: false,
      storyboard: false,
      emptied: false,
    });
  });

  it("leave no default on either role column, so an insert that names neither is refused", async () => {
    const outcome = await beforeMigration(async (tx) => {
      const owner = await seedOwner(tx);
      await migrate(tx);
      const defaults = await tx<{ column_name: string; column_default: string | null }[]>`
        SELECT column_name, column_default FROM information_schema.columns
        WHERE table_name = 'conversations' AND column_name IN ('role_preset', 'role_prompt') ORDER BY column_name
      `;
      /**
       * Try an insert inside a savepoint and say whether the database refused it.
       * @param write - The statement.
       * @returns True when it was refused.
       */
      const refused = async (write: string): Promise<boolean> => {
        try {
          await tx.savepoint(async (sp) => {
            await sp.unsafe(write, [owner.userId, owner.projectId]);
          });
          return false;
        } catch {
          return true;
        }
      };
      return {
        defaults,
        neither: await refused(`INSERT INTO conversations (user_id, project_id) VALUES ($1, $2)`),
        onlyTemplate: await refused(`INSERT INTO conversations (user_id, project_id, role_preset) VALUES ($1, $2, 'general')`),
        both: await refused(`INSERT INTO conversations (user_id, project_id, role_preset, role_prompt) VALUES ($1, $2, 'general', '')`),
      };
    });

    expect(outcome.defaults).toEqual([
      { column_name: "role_preset", column_default: null },
      { column_name: "role_prompt", column_default: null },
    ]);
    expect(outcome).toMatchObject({ neither: true, onlyTemplate: true, both: false });
  });

  it("are indexed by user, project and order over live rows", async () => {
    const defs = await beforeMigration(async (tx) => {
      await migrate(tx);
      const rows = await tx<{ indexdef: string }[]>`SELECT indexdef FROM pg_indexes WHERE tablename = 'conversations'`;
      return rows.map((r) => r.indexdef);
    });

    expect(
      defs.some((d) => /\(user_id, project_id, sort_order\)/.test(d) && /WHERE \(deleted_at IS NULL\)/.test(d)),
    ).toBe(true);
  });
});
