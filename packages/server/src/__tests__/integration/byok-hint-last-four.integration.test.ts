// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * A saved key is shown by its last four characters only (inner#2244). Keys
 * saved before that showed their first six as well, stored in `display_hint`;
 * migration 0146 rewrites those. Its statement is run again here on rows in
 * the old form, which it changes, and on rows in the new form, which it leaves.
 */

import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import crypto from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import postgres from "postgres";

let sql: ReturnType<typeof postgres>;

beforeAll(() => {
  sql = postgres(inject("DATABASE_URL"), { max: 1, prepare: false, connection: { application_name: "byok-hint-test-driver" } });
});

afterAll(async () => {
  await sql?.end({ timeout: 1 });
});

/**
 * Insert a user with one saved key showing the given hint.
 * @param hint - The stored hint.
 * @returns The key row's id.
 */
async function savedKey(hint: string): Promise<string> {
  const users = await sql<{ id: string }[]>`
    INSERT INTO users (email, email_verified) VALUES (${`hint-${crypto.randomUUID()}@example.com`}, true) RETURNING id
  `;
  const rows = await sql<{ id: string }[]>`
    INSERT INTO account_provider_keys (user_id, upstream, ciphertext, display_hint)
    VALUES (${users[0]!.id}, 'openrouter', 'v1:k1:00:00:00', ${hint}) RETURNING id
  `;
  return rows[0]!.id;
}

describe("migration 0146", () => {
  it("leaves only the last four characters of a hint saved in the old form", async () => {
    const old = await savedKey("sk-or-…a1B2");
    const current = await savedKey("…c3D4");
    const short = await savedKey("…");
    const statement = readFileSync(resolve(__dirname, "../../../../core/src/db/migrations/0146_byok_hint_last_four.sql"), "utf8");
    await sql.unsafe(statement);
    const rows = await sql<{ id: string; display_hint: string }[]>`
      SELECT id, display_hint FROM account_provider_keys WHERE id IN (${old}, ${current}, ${short})
    `;
    const hint = new Map(rows.map((row) => [row.id, row.display_hint]));
    expect(hint.get(old)).toBe("…a1B2");
    expect(hint.get(current)).toBe("…c3D4");
    expect(hint.get(short)).toBe("…");
  });
});
