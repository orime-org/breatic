// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The actor template (inner#2322 design 2.3): a conversation's role may now
 * come from a sixth template, `character`, and from nothing else. Run against
 * the migrated test database, inside a transaction that is always rolled back.
 */
import { describe, it, expect, beforeAll, afterAll, inject } from "vitest";
import postgres from "postgres";

let sql: ReturnType<typeof postgres>;

beforeAll(() => {
  sql = postgres(inject("DATABASE_URL"), { max: 2, prepare: false, connection: { application_name: "agent-role-character-migration-test" } });
});

afterAll(async () => {
  await sql?.end({ timeout: 5 });
});

class Rollback extends Error {}

/**
 * Seed a conversation and say which role templates the database takes for it.
 * @param templates - The templates to try.
 * @returns Each template and whether it was taken.
 * @throws {Error} When seeding fails.
 */
async function taken(templates: readonly string[]): Promise<Record<string, boolean>> {
  const result: Record<string, boolean> = {};
  await sql
    .begin(async (tx) => {
      const tag = `arc-${Date.now().toString(36)}`;
      const [user] = await tx<{ id: string }[]>`INSERT INTO users (email, email_verified) VALUES (${`${tag}@example.com`}, true) RETURNING id`;
      const [studio] = await tx<{ id: string }[]>`
        INSERT INTO studios (created_by_user_id, slug, type, name) VALUES (${user!.id}, ${`${tag}-s`}, 'personal', ${tag}) RETURNING id
      `;
      const [project] = await tx<{ id: string }[]>`
        INSERT INTO projects (studio_id, created_by_user_id, name, slug) VALUES (${studio!.id}, ${user!.id}, ${tag}, ${`${tag}-p`}) RETURNING id
      `;
      const [conversation] = await tx<{ id: string }[]>`
        INSERT INTO conversations (user_id, project_id, role_preset, role_prompt) VALUES (${user!.id}, ${project!.id}, 'general', '') RETURNING id
      `;
      for (const template of templates) {
        try {
          await tx.savepoint(async (sp) => {
            await sp`UPDATE conversations SET role_preset = ${template} WHERE id = ${conversation!.id}`;
          });
          result[template] = true;
        } catch {
          result[template] = false;
        }
      }
      throw new Rollback();
    })
    .catch((err: unknown) => {
      if (!(err instanceof Rollback)) throw err;
    });
  return result;
}

describe("the role templates a conversation may come from", () => {
  it("are the six, the actor included, and nothing else", async () => {
    expect(await taken(["general", "screenwriter", "director", "art_director", "storyboard_artist", "character", "actor", "producer"])).toEqual({
      general: true,
      screenwriter: true,
      director: true,
      art_director: true,
      storyboard_artist: true,
      character: true,
      actor: false,
      producer: false,
    });
  });
});
