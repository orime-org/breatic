// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * inner#2342: the page that writes an annotation asks for its notices here, naming whom it mentions and whom the reply
 * concerns. The endpoint lets in only members who may write annotations, tells only members of the project, never the
 * writer, and anyone named twice once, as a mention.
 */

import { describe, it, expect, beforeAll, afterAll, inject, vi } from "vitest";

vi.mock("ai", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  generateText: async () => ({ text: "", steps: [], usage: { totalTokens: 0 } }),
  streamText: () => ({
    fullStream: (async function* () {})(),
    text: Promise.resolve(""),
    usage: Promise.resolve({ totalTokens: 0 }),
  }),
  stepCountIs: (_n: number) => () => false,
  tool: (config: Record<string, unknown>) => config,
}));

import crypto from "node:crypto";
import postgres from "postgres";
import { initCore, getRedis, setSession, sessionCookieName, loadLocales } from "@breatic/core";
import type { NotificationListView } from "@breatic/shared";
import type { Hono } from "hono";

try {
  initCore(process.env);
} catch {
  // already initialised by a sibling suite in this worker — fine.
}
loadLocales();

let sql: ReturnType<typeof postgres>;
let app: Hono;

beforeAll(async () => {
  sql = postgres(inject("DATABASE_URL"), { max: 2, prepare: false, connection: { application_name: "annotation-notices-test" } });
  const { createApp } = await import("@server/app.js");
  app = createApp();
});

afterAll(async () => {
  await sql?.end({ timeout: 1 });
});

let seq = 0;

/**
 * A user with a personal studio.
 * @returns The user's id.
 */
async function insertUser(): Promise<string> {
  const handle = `an-${Date.now().toString(36)}-${seq++}`;
  const rows = await sql<{ id: string }[]>`INSERT INTO users (email, email_verified) VALUES (${`${handle}@example.com`}, true) RETURNING id`;
  const userId = rows[0]!.id;
  await sql`INSERT INTO studios (created_by_user_id, slug, type, name) VALUES (${userId}, ${handle}, 'personal', ${handle})`;
  return userId;
}

/**
 * A project owned by one user, with the given members beside the owner.
 * @param owner - Its owner.
 * @param members - Its other members and their roles.
 * @returns The project's id.
 */
async function insertProject(owner: string, members: Array<[string, "editor" | "commenter" | "viewer"]>): Promise<string> {
  const studio = await sql<{ id: string }[]>`SELECT id FROM studios WHERE created_by_user_id = ${owner} LIMIT 1`;
  const projectId = crypto.randomUUID();
  await sql`INSERT INTO projects (id, name, slug, studio_id, created_by_user_id) VALUES (${projectId}, 'Notices', ${`an-${projectId}`}, ${studio[0]!.id}, ${owner})`;
  await sql`INSERT INTO project_members (project_id, user_id, role) VALUES (${projectId}, ${owner}, 'owner')`;
  for (const [userId, role] of members) await sql`INSERT INTO project_members (project_id, user_id, role) VALUES (${projectId}, ${userId}, ${role})`;
  return projectId;
}

/**
 * A logged-in cookie for a user.
 * @param userId - The user.
 * @returns The Cookie header.
 */
async function loginCookie(userId: string): Promise<string> {
  const token = crypto.randomBytes(24).toString("hex");
  await setSession(getRedis(), token, userId);
  return `${sessionCookieName()}=${token}`;
}

/**
 * Ask for notices as a user.
 * @param cookie - The writer's cookie.
 * @param projectId - The project.
 * @param over - What differs from a plain document mention.
 * @returns The response.
 */
async function ask(cookie: string, projectId: string, over: Record<string, unknown>): Promise<Response> {
  return app.request(`/api/v1/projects/${projectId}/annotation-notices`, {
    method: "POST",
    headers: { Cookie: cookie, "content-type": "application/json" },
    body: JSON.stringify({
      mentions: [],
      replies: [],
      space: { id: crypto.randomUUID(), name: "Script", type: "document" },
      target: { surface: "document", threadId: "t1" },
      excerpt: "please look",
      ...over,
    }),
  });
}

/**
 * The notices of one type a user holds.
 * @param userId - The user.
 * @param type - The type.
 * @returns Their payloads.
 */
async function noticesOf(userId: string, type: string): Promise<Array<Record<string, unknown>>> {
  const rows = await sql<{ payload: Record<string, unknown> }[]>`SELECT payload FROM notifications WHERE user_id = ${userId} AND type = ${type} AND deleted_at IS NULL`;
  return rows.map((row) => row.payload);
}

describe("POST /projects/:pid/annotation-notices", () => {
  it("tells the members it names, a mention once even when also named for the reply, and never the writer", async () => {
    const [owner, editor, viewer] = [await insertUser(), await insertUser(), await insertUser()];
    const projectId = await insertProject(owner, [[editor, "editor"], [viewer, "viewer"]]);
    const res = await ask(await loginCookie(editor), projectId, { mentions: [viewer, editor, viewer], replies: [owner, viewer, editor] });
    expect(res.status).toBe(202);

    expect(await noticesOf(viewer, "annotation.mention")).toHaveLength(1);
    expect(await noticesOf(viewer, "annotation.reply")).toHaveLength(0);
    expect(await noticesOf(owner, "annotation.reply")).toHaveLength(1);
    expect(await noticesOf(editor, "annotation.mention")).toHaveLength(0);
    expect(await noticesOf(editor, "annotation.reply")).toHaveLength(0);
    const [payload] = await noticesOf(viewer, "annotation.mention");
    expect(payload).toMatchObject({ fromUserId: editor, excerpt: "please look", space: { name: "Script", type: "document" }, target: { surface: "document", threadId: "t1" } });
  });

  it("tells no one outside the project", async () => {
    const [owner, stranger] = [await insertUser(), await insertUser()];
    const projectId = await insertProject(owner, []);
    expect((await ask(await loginCookie(owner), projectId, { mentions: [stranger] })).status).toBe(202);
    expect(await noticesOf(stranger, "annotation.mention")).toHaveLength(0);
  });

  it("tells the members a commenter names, since a commenter writes annotations", async () => {
    const [owner, commenter] = [await insertUser(), await insertUser()];
    const projectId = await insertProject(owner, [[commenter, "commenter"]]);
    expect((await ask(await loginCookie(commenter), projectId, { mentions: [owner] })).status).toBe(202);
    expect(await noticesOf(owner, "annotation.mention")).toHaveLength(1);
  });

  it("refuses a viewer, who cannot write annotations, and someone outside the project", async () => {
    const [owner, viewer, stranger] = [await insertUser(), await insertUser(), await insertUser()];
    const projectId = await insertProject(owner, [[viewer, "viewer"]]);
    expect((await ask(await loginCookie(viewer), projectId, { mentions: [owner] })).status).toBe(403);
    expect((await ask(await loginCookie(stranger), projectId, { mentions: [owner] })).status).toBe(403);
    expect(await noticesOf(owner, "annotation.mention")).toHaveLength(0);
  });

  it("refuses a body that is not the shape of a notice", async () => {
    const owner = await insertUser();
    const projectId = await insertProject(owner, []);
    const cookie = await loginCookie(owner);
    expect((await ask(cookie, projectId, { mentions: ["not-an-id"] })).status).toBe(422);
    expect((await ask(cookie, projectId, { target: { surface: "elsewhere" } })).status).toBe(422);
    expect((await ask(cookie, projectId, { excerpt: "x".repeat(10_000) })).status).toBe(422);
    expect((await ask(cookie, projectId, { mentions: Array.from({ length: 101 }, () => crypto.randomUUID()) })).status).toBe(422);
  });

  it("shows the writer's current name when the notice is read", async () => {
    const [owner, editor] = [await insertUser(), await insertUser()];
    const projectId = await insertProject(owner, [[editor, "editor"]]);
    await ask(await loginCookie(editor), projectId, { mentions: [owner] });
    const res = await app.request("/api/v1/users/me/notifications", { headers: { Cookie: await loginCookie(owner) } });
    const list = ((await res.json()) as { data: NotificationListView }).data;
    const item = list.items.find((n) => n.type === "annotation.mention");
    expect(item).toBeDefined();
    expect(list.resolved.users[editor]).toBeDefined();
  });
});
