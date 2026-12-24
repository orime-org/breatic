// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Migration 0165 (inner#2461, inner#2464): a pick of a model the picker no
 * longer offers becomes a pick of the one that replaced it. Its statements run
 * on the migrated test database, inside a transaction that is always rolled back.
 */
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";

const MIGRATION = fileURLToPath(new URL("../../../../core/src/db/migrations/0165_chat_models_claude_5_6_deepseek_1214.sql", import.meta.url));
let sql: ReturnType<typeof postgres>;

beforeAll(() => {
  sql = postgres(inject("DATABASE_URL"), { max: 1, prepare: false, connection: { application_name: "chat-models-migration-test" } });
});

afterAll(async () => {
  await sql?.end({ timeout: 5 });
});

class Rollback extends Error {}

const PICKS: [before: string | null, after: string | null][] = [
  ["deepseek/deepseek-v4.1-flash-1017", "deepseek/deepseek-v4.1-flash-1214"],
  ["anthropic/claude-opus-5.5", "anthropic/claude-opus-5.6"],
  ["anthropic/claude-sonnet-5.5", "anthropic/claude-sonnet-5.6"],
  ["minimax/minimax-m4", "minimax/minimax-m4"],
  ["anthropic/claude-opus-5.55", "anthropic/claude-opus-5.55"],
  [null, null],
];

describe("migration 0165, the models users picked", () => {
  it("moves each retired pick of a conversation and of a user to its successor, and leaves other picks and every updated_at alone", async () => {
    await sql
      .begin(async (tx) => {
        const seeded: { user: string; conversation: string; after: string | null }[] = [];
        for (const [i, [before, after]] of PICKS.entries()) {
          const tag = `cm-${String(i)}-${Date.now().toString(36)}`;
          const [user] = await tx<{ id: string }[]>`
            INSERT INTO users (email, email_verified, agent_model, updated_at) VALUES (${`${tag}@example.com`}, true, ${before}, '2026-01-02T03:04:05Z') RETURNING id
          `;
          const [conversation] = await tx<{ id: string }[]>`
            INSERT INTO conversations (user_id, role_preset, role_prompt, agent_model, updated_at)
            VALUES (${user!.id}, 'general', '', ${before}, '2026-01-02T03:04:05Z') RETURNING id
          `;
          seeded.push({ user: user!.id, conversation: conversation!.id, after });
        }

        for (const statement of (await readFile(MIGRATION, "utf8")).split("--> statement-breakpoint")) await tx.unsafe(statement);

        const kept = new Date("2026-01-02T03:04:05Z");
        for (const { user, conversation, after } of seeded) {
          expect(await tx`SELECT agent_model, updated_at FROM users WHERE id = ${user}`).toMatchObject([{ agent_model: after, updated_at: kept }]);
          expect(await tx`SELECT agent_model, updated_at FROM conversations WHERE id = ${conversation}`).toMatchObject([{ agent_model: after, updated_at: kept }]);
        }
        throw new Rollback();
      })
      .catch((err: unknown) => {
        if (!(err instanceof Rollback)) throw err;
      });
  });
});
