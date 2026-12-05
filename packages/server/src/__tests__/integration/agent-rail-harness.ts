// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * What the Agent icon rail suites share (inner#2250): a signed-in owner of a
 * project in a team studio, conversations seeded at a chosen place in the
 * user's order, and reading that order back through `GET /chat/conversations`
 * page by page.
 */

import crypto from "node:crypto";
import { readFileSync } from "node:fs";
import type postgres from "postgres";
import type { Hono } from "hono";
import { getRedis, sessionCookieName, setSession } from "@breatic/core";

type Sql = ReturnType<typeof postgres>;

/** A signed-in user who owns one project in a team studio they administer. */
export interface RailWorld {
  userId: string;
  cookie: string;
  studioId: string;
  projectId: string;
}

/** What a list row says about an Agent, as the assertions read it. */
export interface RailRow {
  id: string;
  title: string | null;
  sortOrder: number;
  avatar: { kind: "default" } | { kind: "emoji"; emoji: string } | { kind: "image"; url: string };
  role: { template: string; prompt: string };
  avatarColor: string;
  uploadingAvatar: boolean;
}

/**
 * One role template as its interface language's catalog holds it (inner#2250 design 5.4).
 * @param locale - The interface language.
 * @param key - The template.
 * @returns Its text.
 * @throws {Error} when the catalog has no such template
 */
export function roleTemplate(locale: string, key: string): string {
  const file = new URL(`../../../../../locales/agent-roles/${locale}.json`, import.meta.url);
  const catalog = JSON.parse(readFileSync(file, "utf8")) as { chat?: { agent?: { roleTemplate?: Record<string, unknown> } } };
  const text = catalog.chat?.agent?.roleTemplate?.[key];
  if (typeof text !== "string") throw new Error(`locales/agent-roles/${locale}.json has no ${key} template`);
  return text;
}

/** The seven palette hues an Agent's default avatar takes its colour from. */
export const PALETTE = ["red", "orange", "green", "blue", "violet", "pink", "teal"] as const;

let seq = 0;

/**
 * Give a user a session and the cookie that carries it.
 * @param userId - Who to sign in.
 * @returns A Cookie header value `requireAuth` accepts.
 */
export async function loginCookie(userId: string): Promise<string> {
  const token = crypto.randomBytes(24).toString("hex");
  await setSession(getRedis(), token, userId);
  return `${sessionCookieName()}=${token}`;
}

/**
 * Insert a user with no membership anywhere, signed in.
 * @param sql - The database.
 * @returns The user's id and cookie.
 */
export async function seedUser(sql: Sql): Promise<{ userId: string; cookie: string }> {
  const tag = `rail-${seq++}-${crypto.randomBytes(3).toString("hex")}`;
  const [user] = await sql<{ id: string }[]>`
    INSERT INTO users (email, email_verified) VALUES (${`${tag}@example.com`}, true) RETURNING id
  `;
  return { userId: user!.id, cookie: await loginCookie(user!.id) };
}

/**
 * Seed a user who administers a team studio and owns one project in it.
 * @param sql - The database.
 * @returns The world.
 */
export async function seedWorld(sql: Sql): Promise<RailWorld> {
  const tag = `rail-${seq++}-${crypto.randomBytes(3).toString("hex")}`;
  const { userId, cookie } = await seedUser(sql);
  const [studio] = await sql<{ id: string }[]>`
    INSERT INTO studios (created_by_user_id, slug, type, name) VALUES (${userId}, ${`${tag}-s`}, 'team', ${tag}) RETURNING id
  `;
  await sql`INSERT INTO studio_members (studio_id, user_id, role) VALUES (${studio!.id}, ${userId}, 'admin')`;
  const [project] = await sql<{ id: string }[]>`
    INSERT INTO projects (studio_id, created_by_user_id, name, slug) VALUES (${studio!.id}, ${userId}, ${tag}, ${`${tag}-p`}) RETURNING id
  `;
  await sql`INSERT INTO project_members (project_id, user_id, role, added_by) VALUES (${project!.id}, ${userId}, 'owner', null)`;
  return { userId, cookie, studioId: studio!.id, projectId: project!.id };
}

/**
 * Seed a second project in the same studio, owned by the same user.
 * @param sql - The database.
 * @param w - The world.
 * @returns The new project's id.
 */
export async function seedOtherProject(sql: Sql, w: RailWorld): Promise<string> {
  const tag = `rail-${seq++}-${crypto.randomBytes(3).toString("hex")}`;
  const [project] = await sql<{ id: string }[]>`
    INSERT INTO projects (studio_id, created_by_user_id, name, slug) VALUES (${w.studioId}, ${w.userId}, ${tag}, ${`${tag}-p`}) RETURNING id
  `;
  await sql`INSERT INTO project_members (project_id, user_id, role, added_by) VALUES (${project!.id}, ${w.userId}, 'owner', null)`;
  return project!.id;
}

/**
 * Add a user to the world's studio and project.
 * @param sql - The database.
 * @param w - The world.
 * @param userId - Who joins.
 * @param projectRole - Their project role.
 */
export async function addMember(sql: Sql, w: RailWorld, userId: string, projectRole: "editor" | "viewer"): Promise<void> {
  await sql`INSERT INTO studio_members (studio_id, user_id, role) VALUES (${w.studioId}, ${userId}, 'maintainer')`;
  await sql`INSERT INTO project_members (project_id, user_id, role, added_by) VALUES (${w.projectId}, ${userId}, ${projectRole}, null)`;
}

/**
 * Put conversations in a project at the given places in the user's order,
 * each holding the role an Agent created in English holds: a copy of the
 * General template.
 * @param sql - The database.
 * @param userId - Their owner.
 * @param projectId - Their project.
 * @param orders - One `sort_order` per conversation.
 * @returns Their ids, in the same order as `orders`.
 */
export async function seedOrdered(sql: Sql, userId: string, projectId: string, orders: number[]): Promise<string[]> {
  const ids: string[] = [];
  for (const [i, order] of orders.entries()) {
    const [row] = await sql<{ id: string }[]>`
      INSERT INTO conversations (user_id, title, project_id, sort_order, avatar_color, role_preset, role_prompt)
      VALUES (${userId}, ${`c-${i}`}, ${projectId}, ${order}, ${PALETTE[i % PALETTE.length]!}, 'general', ${roleTemplate("en", "general")})
      RETURNING id
    `;
    ids.push(row!.id);
  }
  return ids;
}

/**
 * Send `method path` with a JSON body.
 * @param app - The server app.
 * @param cookie - Who asks.
 * @param method - The HTTP method.
 * @param path - The path under `/api/v1`.
 * @param payload - The JSON body, when there is one.
 * @param headers - Extra headers.
 * @returns The response.
 */
export async function call(
  app: Hono,
  cookie: string,
  method: string,
  path: string,
  payload?: unknown,
  headers: Record<string, string> = {},
): Promise<Response> {
  return app.request(`/api/v1${path}`, {
    method,
    headers: { "content-type": "application/json", cookie, ...headers },
    ...(payload !== undefined && { body: JSON.stringify(payload) }),
  });
}

/**
 * One page of the user's Agents in a project.
 * @param app - The server app.
 * @param cookie - Who asks.
 * @param projectId - The project.
 * @param page - The window.
 * @param page.limit - How many rows.
 * @param page.after - The last row already held, for every page after the first.
 * @returns The rows and whether more follow.
 */
export async function listPage(
  app: Hono,
  cookie: string,
  projectId: string,
  page: { limit: number; after?: RailRow },
): Promise<{ conversations: RailRow[]; hasMore: boolean }> {
  const cursor = page.after ? `&after_sort_order=${page.after.sortOrder}&after_id=${page.after.id}` : "";
  const res = await app.request(`/api/v1/chat/conversations?project_id=${projectId}&limit=${page.limit}${cursor}`, {
    headers: { cookie },
  });
  if (res.status !== 200) throw new Error(`list answered ${res.status}: ${await res.text()}`);
  return ((await res.json()) as { data: { conversations: RailRow[]; hasMore: boolean } }).data;
}

/**
 * Every Agent of the user in a project, read page by page through the cursor.
 * @param app - The server app.
 * @param cookie - Who asks.
 * @param projectId - The project.
 * @param limit - The page size.
 * @returns The rows, top first.
 * @throws {Error} when a page repeats a row, which would mean the cursor loops
 */
export async function listAll(app: Hono, cookie: string, projectId: string, limit = 2): Promise<RailRow[]> {
  const rows: RailRow[] = [];
  let page = await listPage(app, cookie, projectId, { limit });
  rows.push(...page.conversations);
  while (page.hasMore) {
    page = await listPage(app, cookie, projectId, { limit, after: rows[rows.length - 1]! });
    rows.push(...page.conversations);
    if (rows.length > 500) throw new Error("the cursor never reached the end");
  }
  return rows;
}

/**
 * Start a new Agent on purpose, as the "+" does: a fresh press, so a fresh
 * `Idempotency-Key`.
 * @param app - The server app.
 * @param w - Whose project, and the cookie to ask with.
 * @param w.cookie - Who asks.
 * @param w.projectId - The project.
 * @param extra - The optional name, emoji and role.
 * @returns The response.
 */
export async function createAgent(
  app: Hono,
  w: { cookie: string; projectId: string },
  extra: Record<string, unknown> = {},
): Promise<Response> {
  return call(app, w.cookie, "POST", "/chat/conversations", { project_id: w.projectId, ...extra }, { "Idempotency-Key": crypto.randomUUID() });
}

/**
 * Move a conversation before another one, or to the bottom.
 * @param app - The server app.
 * @param w - Whose conversations, and the cookie to ask with.
 * @param w.cookie - Who asks.
 * @param w.projectId - The project named in the body.
 * @param id - The conversation to move.
 * @param beforeId - The conversation it goes in front of, or null for the bottom.
 * @returns The response.
 */
export async function move(
  app: Hono,
  w: { cookie: string; projectId: string },
  id: string,
  beforeId: string | null,
): Promise<Response> {
  return call(app, w.cookie, "POST", `/chat/conversations/${id}/move`, { project_id: w.projectId, before_id: beforeId });
}

/**
 * Apply a move to an array the way the server must apply it to the order.
 * @param order - Ids, top first.
 * @param id - The one that moves.
 * @param beforeId - The one it goes in front of, or null for the bottom.
 * @returns The new order.
 */
export function applyMove(order: readonly string[], id: string, beforeId: string | null): string[] {
  const rest = order.filter((x) => x !== id);
  if (beforeId === null) return [...rest, id];
  const at = rest.indexOf(beforeId);
  return [...rest.slice(0, at), id, ...rest.slice(at)];
}
