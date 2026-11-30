// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Listing a project's conversations, a page at a time.
 *
 * A list with no second page is a list with a ceiling, and a ceiling nobody
 * declared: the user sees the newest N and is told nothing about the rest.
 * So every answer here says whether anything comes after it, and the position
 * that fetches what does is part of the contract rather than a default buried
 * in the repository. A position and not a count of rows to skip: this list is
 * in the user's own order (inner#2250), which moves while a user pages
 * through it when a new Agent goes on top or one is dragged.
 *
 * The project filter is checked here too. It travels as `project_id`, and a
 * caller that spells it any other way gets no filter at all -- which is not an
 * error, it is a list of every conversation the user has anywhere.
 */

import { describe, it, expect, beforeAll, afterAll, inject } from "vitest";

import crypto from "node:crypto";
import postgres from "postgres";
import { initCore, getRedis, setSession, sessionCookieName, loadLocales } from "@breatic/core";
import type { Hono } from "hono";

try {
  initCore(process.env);
} catch {
  // already initialised by a sibling suite in this worker — fine.
}
loadLocales();

const PG_DRIVER_LOCAL = "conversation-paging-test-driver";

let sql: ReturnType<typeof postgres>;
let app: Hono;

beforeAll(async () => {
  sql = postgres(inject("DATABASE_URL"), {
    max: 8,
    prepare: false,
    connection: { application_name: PG_DRIVER_LOCAL },
  });
  const { createApp } = await import("@server/app.js");
  app = createApp();
});

afterAll(async () => {
  await sql?.end({ timeout: 1 });
});

let seq = 0;

/**
 * Mint a real Redis session and return the authenticating Cookie header.
 * @param userId - The user to sign in.
 * @returns A `Cookie` header value carrying a live session token.
 */
async function loginCookie(userId: string): Promise<string> {
  const token = crypto.randomBytes(24).toString("hex");
  await setSession(getRedis(), token, userId);
  return `${sessionCookieName()}=${token}`;
}

/**
 * Seed a studio with two projects and an owner who is signed in.
 *
 * Two, because the filter cannot be tested with one: a list scoped to the only
 * project there is looks exactly like a list that was never scoped at all.
 * @returns Ids plus an authenticating Cookie header for the owner.
 */
async function seedTwoProjects(): Promise<{
  userId: string;
  projectId: string;
  otherProjectId: string;
  cookie: string;
}> {
  const tag = `cp-${seq++}`;
  const [user] = await sql<{ id: string }[]>`
    INSERT INTO users (email, email_verified) VALUES (${`${tag}@example.com`}, true) RETURNING id
  `;
  const [studio] = await sql<{ id: string }[]>`
    INSERT INTO studios (created_by_user_id, slug, type, name)
    VALUES (${user!.id}, ${`${tag}-studio`}, 'team', ${tag}) RETURNING id
  `;
  await sql`
    INSERT INTO studio_members (studio_id, user_id, role) VALUES (${studio!.id}, ${user!.id}, 'admin')
  `;
  const made: string[] = [];
  for (const suffix of ["a", "b"]) {
    const [project] = await sql<{ id: string }[]>`
      INSERT INTO projects (studio_id, created_by_user_id, name, slug)
      VALUES (${studio!.id}, ${user!.id}, ${`${tag}-${suffix}`}, ${`${tag}-${suffix}`})
      RETURNING id
    `;
    await sql`
      INSERT INTO project_members (project_id, user_id, role, added_by)
      VALUES (${project!.id}, ${user!.id}, 'owner', null)
    `;
    made.push(project!.id);
  }
  return {
    userId: user!.id,
    projectId: made[0]!,
    otherProjectId: made[1]!,
    cookie: await loginCookie(user!.id),
  };
}

/**
 * Put conversations in a project, oldest first, one second apart, each placed
 * in the user's order above the one before it, as creating each on top does.
 * @param userId - Who owns them.
 * @param projectId - Where they live.
 * @param names - A title per conversation, oldest first.
 * @returns Their ids, in the same order as the names.
 */
async function seedConversations(
  userId: string,
  projectId: string,
  names: string[],
): Promise<string[]> {
  const ids: string[] = [];
  for (const [i, name] of names.entries()) {
    const [row] = await sql<{ id: string }[]>`
      INSERT INTO conversations (user_id, title, project_id, updated_at, sort_order, role_preset, role_prompt)
      VALUES (${userId}, ${name}, ${projectId}, now() - ${`${names.length - i} seconds`}::interval, ${names.length - 1 - i}, 'general', '')
      RETURNING id
    `;
    ids.push(row!.id);
  }
  return ids;
}

interface ListedRow {
  id: string;
  title: string | null;
  sortOrder: number;
}

interface ListResponse {
  data: { conversations: ListedRow[]; hasMore: boolean };
}

/**
 * Ask for one page of a project's conversations.
 * @param projectId - Project to scope to.
 * @param cookie - Authenticating cookie.
 * @param page - How many rows, and where to continue from.
 * @param page.limit - How many rows.
 * @param page.after - The last row already held, or nothing for the first page.
 * @returns The parsed body.
 */
async function listPage(
  projectId: string,
  cookie: string,
  page: { limit: number; after?: ListedRow },
): Promise<ListResponse> {
  const cursor = page.after
    ? `&after_sort_order=${page.after.sortOrder}&after_id=${page.after.id}`
    : "";
  const query = `project_id=${projectId}&limit=${page.limit}${cursor}`;
  const res = await app.request(`/api/v1/chat/conversations?${query}`, {
    headers: { Cookie: cookie },
  });
  expect(res.status).toBe(200);
  return (await res.json()) as ListResponse;
}

describe("a page of a project's conversations", () => {
  it("hands back exactly the window asked for, and says more follows", async () => {
    const { userId, projectId, cookie } = await seedTwoProjects();
    await seedConversations(userId, projectId, ["oldest", "middle", "newest"]);

    const first = await listPage(projectId, cookie, { limit: 2 });

    expect(first.data.conversations.map((c) => c.title)).toEqual(["newest", "middle"]);
    expect(first.data.hasMore).toBe(true);
  });

  it("continues from the row the last page ended on, and says nothing follows", async () => {
    const { userId, projectId, cookie } = await seedTwoProjects();
    await seedConversations(userId, projectId, ["oldest", "middle", "newest"]);

    const first = await listPage(projectId, cookie, { limit: 2 });
    const second = await listPage(projectId, cookie, {
      limit: 2,
      after: first.data.conversations[1]!,
    });

    expect(second.data.conversations.map((c) => c.title)).toEqual(["oldest"]);
    expect(second.data.hasMore).toBe(false);
  });

  it("does not repeat or skip a row when one is inserted between pages", async () => {
    // 按行数计位就栽在这里:翻到一半有人在列表头部插了一条,后面每一行的
    // 序号都往后挪一位。位置不会挪。
    const { userId, projectId, cookie } = await seedTwoProjects();
    await seedConversations(userId, projectId, ["oldest", "middle", "newest"]);

    const first = await listPage(projectId, cookie, { limit: 2 });
    await sql`
      INSERT INTO conversations (user_id, title, project_id, updated_at, sort_order, role_preset, role_prompt)
      VALUES (${userId}, 'just started', ${projectId}, now(), -1, 'general', '')
    `;
    const second = await listPage(projectId, cookie, {
      limit: 2,
      after: first.data.conversations[1]!,
    });

    const seen = [...first.data.conversations, ...second.data.conversations];
    expect(seen.map((c) => c.title)).toEqual(["newest", "middle", "oldest"]);
    expect(new Set(seen.map((c) => c.id)).size).toBe(seen.length);
  });

  it("keeps its place through a batch of conversations sharing one place in the order", async () => {
    // A batch with one order cannot be told apart by it. A cursor carrying
    // only the order would repeat the whole batch or skip it as a block.
    const { userId, projectId, cookie } = await seedTwoProjects();
    for (const name of ["a", "b", "c", "d"]) {
      await sql`
        INSERT INTO conversations (user_id, title, project_id, sort_order, role_preset, role_prompt)
        VALUES (${userId}, ${name}, ${projectId}, 0, 'general', '')
      `;
    }

    const first = await listPage(projectId, cookie, { limit: 2 });
    const second = await listPage(projectId, cookie, {
      limit: 2,
      after: first.data.conversations[1]!,
    });

    const ids = [...first.data.conversations, ...second.data.conversations].map((c) => c.id);
    expect(ids).toHaveLength(4);
    expect(new Set(ids).size).toBe(4);
  });

  it("counts what follows rather than guessing from a short page", async () => {
    // A page that came back full is not evidence there is more, and a page
    // that came back short is not evidence there is not: the only way to know
    // is to have looked one row past the end.
    const { userId, projectId, cookie } = await seedTwoProjects();
    await seedConversations(userId, projectId, ["one", "two"]);

    const exact = await listPage(projectId, cookie, { limit: 2 });

    expect(exact.data.conversations).toHaveLength(2);
    expect(exact.data.hasMore).toBe(false);
  });

  it("stays inside the project it was given", async () => {
    const { userId, projectId, otherProjectId, cookie } = await seedTwoProjects();
    await seedConversations(userId, projectId, ["here"]);
    await seedConversations(userId, otherProjectId, ["somewhere else"]);

    const page = await listPage(projectId, cookie, { limit: 50 });

    expect(page.data.conversations.map((c) => c.title)).toEqual(["here"]);
  });
});

describe("the first page, the one that arrives with the panel", () => {
  it("comes back with the answer about what follows it", async () => {
    const { userId, projectId, cookie } = await seedTwoProjects();
    // Comfortably more than the 30 a page holds, so there is a second page.
    await seedConversations(
      userId,
      projectId,
      Array.from({ length: 40 }, (_, i) => `c-${i}`),
    );

    const res = await app.request("/api/v1/chat/open", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookie },
      body: JSON.stringify({ project_id: projectId }),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      data: { conversations: unknown[]; hasMoreConversations: boolean };
    };

    expect(body.data.hasMoreConversations).toBe(true);
    expect(body.data.conversations.length).toBeLessThan(41);
  });
});

describe("the conversation an open lands on", () => {
  it("is the one spoken in last, and speaking does not move it in the list", async () => {
    // The list is in the user's own order (inner#2250); the open still lands
    // on the conversation last spoken in, wherever it sits in that order.
    const { userId, projectId, cookie } = await seedTwoProjects();
    const ids = await seedConversations(userId, projectId, ["oldest", "middle", "newest"]);

    // Speak in the oldest one: storing a message stamps its conversation's
    // `updated_at` (conversation-message.repo.ts). Stamped directly, because
    // a message sent through the route is stored by the run it opens, which
    // this suite does not wait for.
    await sql`UPDATE conversations SET updated_at = now() + interval '1 minute' WHERE id = ${ids[0]!}`;

    const page = await listPage(projectId, cookie, { limit: 10 });
    const res = await app.request("/api/v1/chat/open", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookie },
      body: JSON.stringify({ project_id: projectId }),
    });
    const opened = (await res.json()) as { data: { current: { conversation: { id: string } } } };

    expect(opened.data.current.conversation.id).toBe(ids[0]);
    expect(page.data.conversations.map((c) => c.id)).toEqual([ids[2], ids[1], ids[0]]);
  });

  it("does not move when a conversation is renamed", async () => {
    // Renaming is not speaking: it moves nothing in the list.
    const { userId, projectId, cookie } = await seedTwoProjects();
    const ids = await seedConversations(userId, projectId, ["oldest", "newest"]);

    const before = await listPage(projectId, cookie, { limit: 10 });
    await app.request(`/api/v1/chat/conversations/${ids[0]!}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Cookie: cookie },
      body: JSON.stringify({ project_id: projectId, title: "renamed just now" }),
    });
    const after = await listPage(projectId, cookie, { limit: 10 });

    expect(after.data.conversations.map((c) => c.id)).toEqual(
      before.data.conversations.map((c) => c.id),
    );
  });
});
