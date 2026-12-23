// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Conversations as Agents in the rail (inner#2250 design 3, 6, 7, 10.2):
 * the list in the user's own order, a new Agent on top with a colour unlike
 * the one below it, an edited emoji or role, and moving an Agent, which
 * rewrites the order under a lock on every one of the user's conversations
 * in the project.
 *
 * A role is a copy (design 5.5, 7, 10.4): an Agent the server makes on its
 * own gets the General template in the request's language, as
 * `Accept-Language` negotiates it, English when it names no interface language; one
 * made from the dialog keeps the text the dialog sent, untouched. The copy
 * stays as it is when the templates change, and editing one Agent's copy
 * changes no other Agent.
 *
 * The order is a data-integrity path: whatever sequence of creates, moves and
 * deletes a user makes, the live conversations keep one strict order that is
 * the same as those steps applied to an array, and the list's cursor reads it
 * back whole. fast-check drives that through the real routes and database.
 */

import { describe, it, expect, beforeAll, afterAll, inject } from "vitest";
import crypto from "node:crypto";
import fc from "fast-check";
import postgres from "postgres";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { initCore, loadLocales } from "@breatic/core";
import { INTERFACE_LOCALE_CODES } from "@breatic/shared";
import type { Hono } from "hono";
import { waitUntilBlockedOn } from "@server/__tests__/integration/lock-probe.js";
import {
  PALETTE,
  addMember,
  applyMove,
  call,
  createAgent,
  listAll,
  listPage,
  move,
  roleTemplate,
  seedOrdered,
  seedOtherProject,
  seedUser,
  seedWorld,
  type RailWorld,
} from "@server/__tests__/integration/agent-rail-harness.js";

try {
  initCore(process.env);
} catch {
  // Already initialised by a sibling suite in this worker.
}
loadLocales();

let sql: ReturnType<typeof postgres>;
let probe: ReturnType<typeof postgres>;
let app: Hono;

beforeAll(async () => {
  sql = postgres(inject("DATABASE_URL"), { max: 4, prepare: false, connection: { application_name: "agent-rail-conversations-test" } });
  probe = postgres(inject("DATABASE_URL"), { max: 2, prepare: false, connection: { application_name: "agent-rail-lock-probe" } });
  const { createApp } = await import("@server/app.js");
  app = createApp();
});

afterAll(async () => {
  await sql?.end({ timeout: 1 });
  await probe?.end({ timeout: 1 });
});

/**
 * Start a new Agent on purpose.
 * @param w - Whose project.
 * @param extra - The optional name, emoji and role.
 * @returns The status and the new conversation's id.
 */
async function create(w: RailWorld, extra: Record<string, unknown> = {}): Promise<{ status: number; id: string }> {
  const res = await createAgent(app, w, extra);
  if (res.status !== 200) return { status: res.status, id: "" };
  return { status: 200, id: ((await res.json()) as { data: { id: string } }).data.id };
}

/**
 * Open chat in the world's project.
 * @param w - Whose project.
 * @param headers - Extra headers, such as the interface language.
 * @returns The id of the conversation it lands on.
 */
async function open(w: RailWorld, headers: Record<string, string> = {}): Promise<string> {
  const res = await call(app, w.cookie, "POST", "/chat/open", { project_id: w.projectId }, headers);
  expect(res.status).toBe(200);
  return ((await res.json()) as { data: { current: { conversation: { id: string } } } }).data.current.conversation.id;
}

/**
 * Start a new Agent with no role, in an interface language.
 * @param w - Whose project.
 * @param language - The `Accept-Language` header, or undefined to send none.
 * @returns The new conversation's id.
 */
async function createIn(w: RailWorld, language: string | undefined): Promise<string> {
  const res = await call(app, w.cookie, "POST", "/chat/conversations", { project_id: w.projectId }, {
    "Idempotency-Key": crypto.randomUUID(),
    ...(language === undefined ? {} : { "Accept-Language": language }),
  });
  expect(res.status).toBe(200);
  return ((await res.json()) as { data: { id: string } }).data.id;
}

/**
 * Both role columns of a conversation.
 * @param id - The conversation.
 * @returns The template it came from and its text.
 */
async function roleColumns(id: string): Promise<{ role_preset: string | null; role_prompt: string | null }> {
  const [row] = await sql<{ role_preset: string | null; role_prompt: string | null }[]>`
    SELECT role_preset, role_prompt FROM conversations WHERE id = ${id}
  `;
  return row!;
}

/**
 * The live `sort_order` values of a user's conversations in a project.
 * @param w - Whose, and where.
 * @returns The values, in no particular order.
 */
async function liveOrders(w: RailWorld): Promise<number[]> {
  const rows = await sql<{ sort_order: number }[]>`
    SELECT sort_order FROM conversations WHERE user_id = ${w.userId} AND project_id = ${w.projectId} AND deleted_at IS NULL
  `;
  return rows.map((r) => r.sort_order);
}

describe("GET /chat/conversations, in the user's own order", () => {
  it("lists by sort_order then id, whatever was used last", async () => {
    const w = await seedWorld(sql);
    const ids = await seedOrdered(sql, w.userId, w.projectId, [2, 0, 1]);
    // The one at the bottom of the order is the one spoken in last; it stays at the bottom.
    await sql`UPDATE conversations SET updated_at = now() + interval '1 hour' WHERE id = ${ids[0]!}`;

    const rows = await listAll(app, w.cookie, w.projectId, 10);

    expect(rows.map((r) => r.id)).toEqual([ids[1], ids[2], ids[0]]);
    expect(rows.map((r) => r.sortOrder)).toEqual([0, 1, 2]);
  });

  it("pages through the (sort_order, id) cursor without repeating or skipping a row, negative orders and ties included", async () => {
    const w = await seedWorld(sql);
    await seedOrdered(sql, w.userId, w.projectId, [3, -2, 0, 0, 1, 0, -2]);
    const expected = await sql<{ id: string }[]>`
      SELECT id FROM conversations WHERE user_id = ${w.userId} AND project_id = ${w.projectId} ORDER BY sort_order ASC, id ASC
    `;

    const first = await listPage(app, w.cookie, w.projectId, { limit: 2 });
    const rows = await listAll(app, w.cookie, w.projectId, 2);

    expect(first.hasMore).toBe(true);
    expect(rows.map((r) => r.id)).toEqual(expected.map((r) => r.id));
  });

  it("says nothing follows a last page that came back exactly full", async () => {
    const w = await seedWorld(sql);
    await seedOrdered(sql, w.userId, w.projectId, [0, 1]);

    const page = await listPage(app, w.cookie, w.projectId, { limit: 2 });

    expect(page.conversations).toHaveLength(2);
    expect(page.hasMore).toBe(false);
  });

  it("carries each Agent's avatar, role, colour and upload state", async () => {
    const w = await seedWorld(sql);
    const [plain, emoji, storyboard, rewritten] = await seedOrdered(sql, w.userId, w.projectId, [0, 1, 2, 3]);
    await sql`UPDATE conversations SET avatar_emoji = '🎬', role_preset = 'director', role_prompt = ${roleTemplate("zh-CN", "director")} WHERE id = ${emoji!}`;
    await sql`UPDATE conversations SET role_preset = 'storyboard_artist', role_prompt = '' WHERE id = ${storyboard!}`;
    await sql`UPDATE conversations SET role_prompt = 'Be a harsh critic.', avatar_pending_key = 'image/pending.png' WHERE id = ${rewritten!}`;

    const rows = await listAll(app, w.cookie, w.projectId, 10);
    const by = Object.fromEntries(rows.map((r) => [r.id, r]));

    expect(by[plain!]).toMatchObject({
      avatar: { kind: "default" },
      role: { template: "general", prompt: roleTemplate("en", "general") },
      avatarColor: PALETTE[0],
      uploadingAvatar: false,
    });
    expect(by[emoji!]).toMatchObject({
      avatar: { kind: "emoji", emoji: "🎬" },
      role: { template: "director", prompt: roleTemplate("zh-CN", "director") },
      avatarColor: PALETTE[1],
    });
    expect(by[storyboard!]).toMatchObject({ avatar: { kind: "default" }, role: { template: "storyboard_artist", prompt: "" } });
    expect(by[rewritten!]).toMatchObject({ role: { template: "general", prompt: "Be a harsh critic." }, uploadingAvatar: true });
  });

  it("shows an uploaded picture over the emoji", async () => {
    const w = await seedWorld(sql);
    const [id] = await seedOrdered(sql, w.userId, w.projectId, [0]);
    const hash = crypto.randomBytes(32).toString("hex");
    const url = `https://cdn.test.invalid/${hash}.png`;
    const [asset] = await sql<{ id: string }[]>`
      INSERT INTO studio_assets (studio_id, content_hash, storage_key, file_url, size_bytes, mime_type, kind, source, produced_by_user_id)
      VALUES (${w.studioId}, ${hash}, ${`image/${hash}.png`}, ${url}, 4096, 'image/png', 'image', 'upload', ${w.userId}) RETURNING id
    `;
    await sql`UPDATE conversations SET avatar_emoji = '🎬', avatar_asset_id = ${asset!.id} WHERE id = ${id!}`;

    const [row] = await listAll(app, w.cookie, w.projectId, 10);

    expect(row!.avatar).toEqual({ kind: "image", url });
  });

  it("refuses a list without its project, and a cursor order past the column's range", async () => {
    const w = await seedWorld(sql);

    const unscoped = await app.request("/api/v1/chat/conversations", { headers: { cookie: w.cookie } });
    const pastRange = await app.request(
      `/api/v1/chat/conversations?project_id=${w.projectId}&after_sort_order=99999999999&after_id=${crypto.randomUUID()}`,
      { headers: { cookie: w.cookie } },
    );

    expect([unscoped.status, pastRange.status]).toEqual([422, 422]);
  });

  it("lists none of another user's Agents in the same project", async () => {
    const w = await seedWorld(sql);
    const other = await seedUser(sql);
    await addMember(sql, w, other.userId, "editor");
    await seedOrdered(sql, w.userId, w.projectId, [0, 1]);

    const theirs = await listAll(app, other.cookie, w.projectId, 10);

    expect(theirs).toEqual([]);
  });
});

describe("POST /chat/conversations — a new Agent", () => {
  it("goes on top at the smallest order minus one, with a colour unlike the Agent below it", async () => {
    const w = await seedWorld(sql);
    const [top] = await seedOrdered(sql, w.userId, w.projectId, [-4, 0, 3]);
    const below = (await sql<{ avatar_color: string }[]>`SELECT avatar_color FROM conversations WHERE id = ${top!}`)[0]!.avatar_color;

    const made = await create(w);
    const rows = await listAll(app, w.cookie, w.projectId, 10);

    expect(made.status).toBe(200);
    expect(rows[0]!.id).toBe(made.id);
    expect(rows[0]!.sortOrder).toBe(-5);
    expect(rows[1]!.id).toBe(top);
    expect(PALETTE).toContain(rows[0]!.avatarColor);
    expect(rows[0]!.avatarColor).not.toBe(below);
    expect(rows[0]).toMatchObject({
      avatar: { kind: "default" },
      role: { template: "general", prompt: roleTemplate("en", "general") },
      uploadingAvatar: false,
    });
  });

  it("picks a colour unlike the one below it for every one of the seven", async () => {
    for (const below of PALETTE) {
      const w = await seedWorld(sql);
      const [id] = await seedOrdered(sql, w.userId, w.projectId, [0]);
      await sql`UPDATE conversations SET avatar_color = ${below} WHERE id = ${id!}`;

      await create(w);
      const rows = await listAll(app, w.cookie, w.projectId, 10);

      expect(rows[0]!.avatarColor).not.toBe(below);
      expect(PALETTE).toContain(rows[0]!.avatarColor);
    }
  });

  it("keeps the name, emoji and role it was created with, the role's text exactly as the dialog sent it", async () => {
    const w = await seedWorld(sql);
    const edited = `${roleTemplate("zh-CN", "screenwriter")}\n\nWrite every line as a haiku.`;

    const writer = await create(w, { title: "Writer", avatar_emoji: "✍️", role: { template: "screenwriter", prompt: edited } });
    const emptied = await create(w, { role: { template: "director", prompt: "" } });
    const own = await create(w, { role: { template: "general", prompt: "Answer as a film critic." } });
    const rows = Object.fromEntries((await listAll(app, w.cookie, w.projectId, 10)).map((r) => [r.id, r]));

    expect(rows[writer.id]).toMatchObject({ title: "Writer", avatar: { kind: "emoji", emoji: "✍️" }, role: { template: "screenwriter", prompt: edited } });
    expect(rows[emptied.id]).toMatchObject({ title: null, avatar: { kind: "default" }, role: { template: "director", prompt: "" } });
    expect(rows[own.id]).toMatchObject({ role: { template: "general", prompt: "Answer as a film critic." } });
    expect(await roleColumns(writer.id)).toEqual({ role_preset: "screenwriter", role_prompt: edited });
    expect(await roleColumns(emptied.id)).toEqual({ role_preset: "director", role_prompt: "" });
    expect(await roleColumns(own.id)).toEqual({ role_preset: "general", role_prompt: "Answer as a film critic." });
  });

  it.each([
    ...INTERFACE_LOCALE_CODES.map((code) => [code, code] as const),
    ["zh-CN,zh;q=0.9,en;q=0.8", "zh-CN"],
    ["nl", "en"],
    [undefined, "en"],
  ] as const)("copies the General template of the request's language when no role is sent (Accept-Language %s)", async (language, locale) => {
    const w = await seedWorld(sql);

    const id = await createIn(w, language);

    expect(await roleColumns(id)).toEqual({ role_preset: "general", role_prompt: roleTemplate(locale, "general") });
  });

  it("refuses a template outside the five, a role without its template, a null template, a text over 12000 characters and the earlier shapes, and creates nothing", async () => {
    const w = await seedWorld(sql);

    const outcomes = [
      await create(w, { role: { template: "producer", prompt: "x" } }),
      await create(w, { role: { prompt: "x" } }),
      await create(w, { role: { template: null, prompt: "x" } }),
      await create(w, { role: { template: "general", prompt: "a".repeat(12001) } }),
      await create(w, { role: { kind: "preset", key: "director" } }),
      await create(w, { role: { kind: "custom", prompt: "Be a critic." } }),
    ];

    expect(outcomes.map((o) => o.status)).toEqual([422, 422, 422, 422, 422, 422]);
    expect(await liveOrders(w)).toEqual([]);
  });

  it("refuses a name or role text holding a NUL, which the database cannot store, and creates nothing", async () => {
    const w = await seedWorld(sql);

    const outcomes = [
      await create(w, { title: "Lan\u0000" }),
      await create(w, { role: { template: "general", prompt: "Lead\u0000 with the craft." } }),
    ];

    expect(outcomes.map((o) => o.status)).toEqual([422, 422]);
    expect(await liveOrders(w)).toEqual([]);
  });

  it("keeps a text of exactly 12000 characters whole", async () => {
    const w = await seedWorld(sql);
    const prompt = "a".repeat(12000);

    const made = await create(w, { role: { template: "general", prompt } });

    expect(made.status).toBe(200);
    expect(await roleColumns(made.id)).toEqual({ role_preset: "general", role_prompt: prompt });
  });
});

describe("a role copy outlives the template it came from", () => {
  const dirs: string[] = [];

  afterAll(() => {
    loadLocales();
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  it("keeps an Agent's copy when the template changes, while a new Agent copies the new template", async () => {
    const w = await seedWorld(sql);
    const before = await createIn(w, "en");
    const dir = mkdtempSync(join(tmpdir(), "agent-roles-"));
    dirs.push(dir);
    mkdirSync(join(dir, "agent-roles"));
    writeFileSync(join(dir, "en.json"), "{}");
    writeFileSync(join(dir, "agent-roles", "en.json"), JSON.stringify({ chat: { agent: { roleTemplate: { general: "A newer General template." } } } }));
    loadLocales([new URL("../../../../../locales", import.meta.url).pathname, dir]);

    const after = await createIn(w, "en");
    const rows = Object.fromEntries((await listAll(app, w.cookie, w.projectId, 10)).map((r) => [r.id, r]));
    loadLocales();

    expect(rows[before]!.role).toEqual({ template: "general", prompt: roleTemplate("en", "general") });
    expect(rows[after]!.role).toEqual({ template: "general", prompt: "A newer General template." });
  });
});

describe("POST /chat/open — the Agent it makes for a project with none", () => {
  it("is on top, with a palette colour, the default avatar and a copy of the English General template", async () => {
    const w = await seedWorld(sql);

    const id = await open(w);
    const rows = await listAll(app, w.cookie, w.projectId, 10);

    expect(rows.map((r) => r.id)).toEqual([id]);
    expect(PALETTE).toContain(rows[0]!.avatarColor);
    expect(rows[0]).toMatchObject({
      avatar: { kind: "default" },
      role: { template: "general", prompt: roleTemplate("en", "general") },
      uploadingAvatar: false,
    });
  });

  it.each(["zh-CN", "ja"])("copies the General template in %s when the page asks in it", async (locale) => {
    const w = await seedWorld(sql);

    const id = await open(w, { "Accept-Language": locale });

    expect(await roleColumns(id)).toEqual({ role_preset: "general", role_prompt: roleTemplate(locale, "general") });
  });

  it("still lands on the Agent spoken in last, even when another one is on top of the order", async () => {
    const w = await seedWorld(sql);
    const [top, lower] = await seedOrdered(sql, w.userId, w.projectId, [0, 1]);
    await sql`UPDATE conversations SET updated_at = now() - interval '1 day' WHERE id = ${top!}`;
    await sql`UPDATE conversations SET updated_at = now() WHERE id = ${lower!}`;

    const landed = await open(w);
    const rows = await listAll(app, w.cookie, w.projectId, 10);

    expect(landed).toBe(lower);
    expect(rows[0]!.id).toBe(top);
  });
});

describe("PATCH /chat/conversations/:id — the Agent's emoji and role", () => {
  it("sets an emoji, and null puts the default avatar back and drops an uploaded picture", async () => {
    const w = await seedWorld(sql);
    const [id] = await seedOrdered(sql, w.userId, w.projectId, [0]);
    const hash = crypto.randomBytes(32).toString("hex");
    const [asset] = await sql<{ id: string }[]>`
      INSERT INTO studio_assets (studio_id, content_hash, storage_key, file_url, size_bytes, mime_type, kind, source, produced_by_user_id)
      VALUES (${w.studioId}, ${hash}, ${`image/${hash}.png`}, ${`https://cdn.test.invalid/${hash}.png`}, 4096, 'image/png', 'image', 'upload', ${w.userId})
      RETURNING id
    `;

    const set = await call(app, w.cookie, "PATCH", `/chat/conversations/${id!}`, { project_id: w.projectId, avatar_emoji: "🐙" });
    expect(set.status).toBe(200);
    expect((await listAll(app, w.cookie, w.projectId))[0]!.avatar).toEqual({ kind: "emoji", emoji: "🐙" });

    await sql`UPDATE conversations SET avatar_asset_id = ${asset!.id} WHERE id = ${id!}`;
    const reset = await call(app, w.cookie, "PATCH", `/chat/conversations/${id!}`, { project_id: w.projectId, avatar_emoji: null });

    expect(reset.status).toBe(200);
    expect((await listAll(app, w.cookie, w.projectId))[0]!.avatar).toEqual({ kind: "default" });
    const [row] = await sql<{ avatar_emoji: string | null; avatar_asset_id: string | null }[]>`
      SELECT avatar_emoji, avatar_asset_id FROM conversations WHERE id = ${id!}
    `;
    expect(row).toEqual({ avatar_emoji: null, avatar_asset_id: null });
  });

  it("replaces both role columns together, an emptied text and a restored template included", async () => {
    const w = await seedWorld(sql);
    const [id] = await seedOrdered(sql, w.userId, w.projectId, [0]);
    /**
     * Patch the role and read both columns back.
     * @param role - The role to send.
     * @returns The template and text columns.
     */
    const patchRole = async (role: unknown): Promise<{ role_preset: string | null; role_prompt: string | null }> => {
      const res = await call(app, w.cookie, "PATCH", `/chat/conversations/${id!}`, { project_id: w.projectId, role });
      expect(res.status).toBe(200);
      return await roleColumns(id!);
    };

    expect(await patchRole({ template: "art_director", prompt: roleTemplate("en", "art_director") })).toEqual({
      role_preset: "art_director",
      role_prompt: roleTemplate("en", "art_director"),
    });
    expect(await patchRole({ template: "art_director", prompt: "Hold every frame to teal and orange." })).toEqual({
      role_preset: "art_director",
      role_prompt: "Hold every frame to teal and orange.",
    });
    expect(await patchRole({ template: "art_director", prompt: "" })).toEqual({ role_preset: "art_director", role_prompt: "" });
    expect(await patchRole({ template: "general", prompt: roleTemplate("ko", "general") })).toEqual({
      role_preset: "general",
      role_prompt: roleTemplate("ko", "general"),
    });
  });

  it("refuses the earlier role shapes and a role without its template, and changes nothing", async () => {
    const w = await seedWorld(sql);
    const [id] = await seedOrdered(sql, w.userId, w.projectId, [0]);

    const statuses = [];
    for (const role of [{ kind: "general" }, { kind: "custom", prompt: "x" }, { prompt: "x" }, { template: "general", prompt: "a".repeat(12001) }]) {
      statuses.push((await call(app, w.cookie, "PATCH", `/chat/conversations/${id!}`, { project_id: w.projectId, role })).status);
    }

    expect(statuses).toEqual([422, 422, 422, 422]);
    expect(await roleColumns(id!)).toEqual({ role_preset: "general", role_prompt: roleTemplate("en", "general") });
  });

  it("refuses a name or role text holding a NUL, and changes nothing", async () => {
    const w = await seedWorld(sql);
    const [id] = await seedOrdered(sql, w.userId, w.projectId, [0]);

    const statuses = [
      (await call(app, w.cookie, "PATCH", `/chat/conversations/${id!}`, { project_id: w.projectId, title: "Kai\u0000" })).status,
      (await call(app, w.cookie, "PATCH", `/chat/conversations/${id!}`, { project_id: w.projectId, role: { template: "director", prompt: "a\u0000b" } })).status,
    ];

    expect(statuses).toEqual([422, 422]);
    expect(await roleColumns(id!)).toEqual({ role_preset: "general", role_prompt: roleTemplate("en", "general") });
  });

  it("changes only the Agent it names", async () => {
    const w = await seedWorld(sql);
    const [edited, other] = await seedOrdered(sql, w.userId, w.projectId, [0, 1]);

    const res = await call(app, w.cookie, "PATCH", `/chat/conversations/${edited!}`, {
      project_id: w.projectId,
      role: { template: "director", prompt: "Direct it like a silent film." },
    });

    expect(res.status).toBe(200);
    expect(await roleColumns(edited!)).toEqual({ role_preset: "director", role_prompt: "Direct it like a silent film." });
    expect(await roleColumns(other!)).toEqual({ role_preset: "general", role_prompt: roleTemplate("en", "general") });
  });

  it("does not move the Agent in the order or in when it was last used", async () => {
    const w = await seedWorld(sql);
    const ids = await seedOrdered(sql, w.userId, w.projectId, [0, 1]);
    const [before] = await sql<{ updated_at: string }[]>`SELECT updated_at::text FROM conversations WHERE id = ${ids[1]!}`;

    await call(app, w.cookie, "PATCH", `/chat/conversations/${ids[1]!}`, { project_id: w.projectId, avatar_emoji: "🐙", role: { template: "director", prompt: "Direct it." } });
    const [after] = await sql<{ updated_at: string }[]>`SELECT updated_at::text FROM conversations WHERE id = ${ids[1]!}`;

    expect((await listAll(app, w.cookie, w.projectId)).map((r) => r.id)).toEqual(ids);
    expect(after!.updated_at).toBe(before!.updated_at);
  });
});

describe("whose Agent it is", () => {
  it("answers 404 to a patch or move of another user's conversation, and changes nothing", async () => {
    const w = await seedWorld(sql);
    const other = await seedUser(sql);
    await addMember(sql, w, other.userId, "editor");
    const ids = await seedOrdered(sql, w.userId, w.projectId, [0, 1]);
    const asOther = { cookie: other.cookie, projectId: w.projectId };

    const patched = await call(app, other.cookie, "PATCH", `/chat/conversations/${ids[0]!}`, { project_id: w.projectId, avatar_emoji: "🐙" });
    const moved = await move(app, asOther, ids[0]!, null);

    expect(patched.status).toBe(404);
    expect(moved.status).toBe(404);
    expect(await listAll(app, w.cookie, w.projectId)).toMatchObject([{ id: ids[0], avatar: { kind: "default" } }, { id: ids[1] }]);
  });

  it("answers 404 to a move before another user's conversation, or one in another project", async () => {
    const w = await seedWorld(sql);
    const other = await seedUser(sql);
    await addMember(sql, w, other.userId, "editor");
    const mine = await seedOrdered(sql, w.userId, w.projectId, [0, 1]);
    const [theirs] = await seedOrdered(sql, other.userId, w.projectId, [0]);
    const elsewhere = await seedOtherProject(sql, w);
    const [mineElsewhere] = await seedOrdered(sql, w.userId, elsewhere, [0]);

    const beforeTheirs = await move(app, w, mine[1]!, theirs!);
    const beforeElsewhere = await move(app, w, mine[1]!, mineElsewhere!);
    const wrongProject = await move(app, { cookie: w.cookie, projectId: elsewhere }, mine[1]!, null);

    expect([beforeTheirs.status, beforeElsewhere.status, wrongProject.status]).toEqual([404, 404, 404]);
    expect((await listAll(app, w.cookie, w.projectId)).map((r) => r.id)).toEqual(mine);
  });

  it("answers 404 to a move of a deleted conversation", async () => {
    const w = await seedWorld(sql);
    const ids = await seedOrdered(sql, w.userId, w.projectId, [0, 1]);
    await sql`UPDATE conversations SET deleted_at = now() WHERE id = ${ids[0]!}`;

    expect((await move(app, w, ids[0]!, null)).status).toBe(404);
  });
});

describe("POST /chat/conversations/:id/move", () => {
  it("puts the Agent before the one named, or at the bottom for null, and rewrites a strict order", async () => {
    const w = await seedWorld(sql);
    const ids = await seedOrdered(sql, w.userId, w.projectId, [0, 1, 2, 3]);

    expect((await move(app, w, ids[3]!, ids[1]!)).status).toBe(200);
    expect((await listAll(app, w.cookie, w.projectId)).map((r) => r.id)).toEqual([ids[0], ids[3], ids[1], ids[2]]);

    expect((await move(app, w, ids[0]!, null)).status).toBe(200);
    expect((await listAll(app, w.cookie, w.projectId)).map((r) => r.id)).toEqual([ids[3], ids[1], ids[2], ids[0]]);
    const orders = await liveOrders(w);
    expect(new Set(orders).size).toBe(orders.length);
  });

  it("leaves the conversation's last-used time alone", async () => {
    const w = await seedWorld(sql);
    const ids = await seedOrdered(sql, w.userId, w.projectId, [0, 1]);
    const [before] = await sql<{ updated_at: string }[]>`SELECT updated_at::text FROM conversations WHERE id = ${ids[1]!}`;

    await move(app, w, ids[1]!, ids[0]!);
    const [after] = await sql<{ updated_at: string }[]>`SELECT updated_at::text FROM conversations WHERE id = ${ids[1]!}`;

    expect(after!.updated_at).toBe(before!.updated_at);
  });

  it("waits on the lock over all of the user's conversations in the project, so two moves run one after the other", async () => {
    const w = await seedWorld(sql);
    const [a, b, c] = await seedOrdered(sql, w.userId, w.projectId, [0, 1, 2]);
    let release = (): void => {};
    const released = new Promise<void>((r) => {
      release = r;
    });
    let held = (): void => {};
    const holding = new Promise<void>((r) => {
      held = r;
    });
    // Hold every row of the set from a connection of our own, the way a move
    // already inside its transaction would.
    const gate = sql.begin(async (tx) => {
      await tx`SELECT id FROM conversations WHERE user_id = ${w.userId} AND project_id = ${w.projectId} FOR UPDATE`;
      held();
      await released;
    });
    await holding;

    const first = move(app, w, a!, null);
    const second = move(app, w, b!, a!);
    try {
      await waitUntilBlockedOn(probe, ["conversations", "for update", "user_id", "project_id"], 2);
    } finally {
      release();
      await gate;
    }
    const [r1, r2] = await Promise.all([first, second]);

    expect([r1.status, r2.status]).toEqual([200, 200]);
    const order = (await listAll(app, w.cookie, w.projectId)).map((r) => r.id);
    // One applied after the other, in either order; never a mix of the two.
    const aThenB = applyMove(applyMove([a!, b!, c!], a!, null), b!, a!);
    const bThenA = applyMove(applyMove([a!, b!, c!], b!, a!), a!, null);
    expect([aThenB, bThenA]).toContainEqual(order);
    const orders = await liveOrders(w);
    expect(new Set(orders).size).toBe(3);
  });
});

/** One step a user takes on their rail. `pick` and `before` choose among the live Agents. */
type Step =
  | { kind: "create" }
  | { kind: "move"; pick: number; before: number | null }
  | { kind: "delete"; pick: number };

const stepArb: fc.Arbitrary<Step> = fc.oneof(
  fc.constant<Step>({ kind: "create" }),
  fc.record({ kind: fc.constant("move" as const), pick: fc.nat(), before: fc.option(fc.nat(), { nil: null }) }),
  fc.record({ kind: fc.constant("move" as const), pick: fc.nat(), before: fc.option(fc.nat(), { nil: null }) }),
  fc.record({ kind: fc.constant("delete" as const), pick: fc.nat() }),
);

describe("the order under any sequence of creates, moves and deletes", () => {
  it("stays one strict order of exactly the live Agents, equal to the same steps applied to an array", async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(stepArb, { minLength: 1, maxLength: 8 }), async (steps) => {
        const w = await seedWorld(sql);
        let model: string[] = [await open(w)];

        for (const step of steps) {
          if (step.kind === "create") {
            const made = await create(w);
            expect(made.status).toBe(200);
            model = [made.id, ...model];
          } else if (step.kind === "move") {
            if (model.length === 0) continue;
            const id = model[step.pick % model.length]!;
            const others = model.filter((x) => x !== id);
            const beforeId = step.before === null || others.length === 0 ? null : others[step.before % others.length]!;
            expect((await move(app, w, id, beforeId)).status).toBe(200);
            model = applyMove(model, id, beforeId);
          } else {
            if (model.length === 0) continue;
            const id = model[step.pick % model.length]!;
            expect((await call(app, w.cookie, "DELETE", `/chat/conversations/${id}`)).status).toBe(200);
            model = model.filter((x) => x !== id);
          }

          const listed = await listAll(app, w.cookie, w.projectId, 2);
          expect(listed.map((r) => r.id)).toEqual(model);
          for (let i = 0; i + 1 < listed.length; i++) expect(listed[i]!.sortOrder).toBeLessThan(listed[i + 1]!.sortOrder);
          const orders = await liveOrders(w);
          expect(orders).toHaveLength(model.length);
          expect(new Set(orders).size).toBe(orders.length);
          if (step.kind === "create" && listed.length >= 2) {
            expect(listed[0]!.avatarColor).not.toBe(listed[1]!.avatarColor);
          }
        }
      }),
      { numRuns: 12 },
    );
  });
});
