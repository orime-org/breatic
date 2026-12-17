// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * An Agent's uploaded avatar (inner#2250 design 7 `POST /assets/upload-ticket`,
 * state table 10.1).
 *
 * The ticket's purpose is `conversation_avatar` and it names the conversation.
 * It is filed like a studio avatar: under the studio that owns the
 * conversation's project, with no project on the grant, so registration adds
 * nothing to the Project's media. Only the conversation's owner, while still
 * an editor of its project, gets one. The ticket makes its key the pending
 * upload (`avatar_pending_key`); registration points `avatar_asset_id` at the
 * registered row only while that key is still pending, so the user's last
 * choice wins whatever order uploads finish in, and choosing an emoji or the
 * default meanwhile drops the wait.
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

// The server opens every upload at the ingest Worker itself before it
// answers a ticket (inner#1595); that one call is answered by a double.
vi.mock("@breatic/shared", async (importOriginal) =>
  (await import("../helpers/ingest-open-double.js")).sharedWithOpenDouble(importOriginal),
);

import crypto from "node:crypto";
import postgres from "postgres";
import { initCore, loadLocales } from "@breatic/core";
import { settleMeasuredUpload } from "@breatic/domain";
import type { Hono } from "hono";
import {
  addMember,
  call,
  listAll,
  seedOrdered,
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
let app: Hono;

beforeAll(async () => {
  sql = postgres(inject("DATABASE_URL"), { max: 2, prepare: false, connection: { application_name: "agent-rail-avatar-test" } });
  const { createApp } = await import("@server/app.js");
  app = createApp();
});

afterAll(async () => {
  await sql?.end({ timeout: 1 });
});

/** A world with one Agent in it. */
interface AgentWorld extends RailWorld {
  conversationId: string;
}

/**
 * Seed an owner with one conversation.
 * @returns The world and the conversation.
 */
async function seedAgent(): Promise<AgentWorld> {
  const w = await seedWorld(sql);
  const [conversationId] = await seedOrdered(sql, w.userId, w.projectId, [0]);
  return { ...w, conversationId: conversationId! };
}

/**
 * Ask for an avatar ticket.
 * @param cookie - Who asks.
 * @param fields - The purpose-specific fields, and any the case varies.
 * @returns The response.
 */
async function askTicket(cookie: string, fields: Record<string, unknown>): Promise<Response> {
  return call(app, cookie, "POST", "/assets/upload-ticket", {
    filename: "me.png",
    content_type: "image/png",
    size: 4096,
    client_hash: crypto.randomBytes(32).toString("hex"),
    ...fields,
  });
}

/**
 * Ask for a ticket that must open an upload for the Agent's avatar.
 * @param w - Whose Agent.
 * @returns The storage key.
 */
async function openTicket(w: AgentWorld): Promise<string> {
  const res = await askTicket(w.cookie, { purpose: "conversation_avatar", conversation_id: w.conversationId });
  expect(res.status).toBe(201);
  return ((await res.json()) as { data: { storageKey: string } }).data.storageKey;
}

/**
 * Register an upload the way the pull loop does.
 * @param key - The upload's key.
 */
async function register(key: string): Promise<void> {
  const result = await settleMeasuredUpload({
    storageKey: key,
    status: "done",
    report: { storageKey: key, sha256: crypto.randomBytes(32).toString("hex"), sizeBytes: 4096, contentType: "image/png", width: null, height: null },
  });
  expect(result.outcome.status).toBe("registered");
}

/**
 * The avatar columns of the Agent.
 * @param conversationId - The conversation.
 * @returns Its emoji, picture and pending upload.
 */
async function avatarOf(
  conversationId: string,
): Promise<{ avatar_emoji: string | null; avatar_asset_id: string | null; avatar_pending_key: string | null }> {
  const rows = await sql<{ avatar_emoji: string | null; avatar_asset_id: string | null; avatar_pending_key: string | null }[]>`
    SELECT avatar_emoji, avatar_asset_id, avatar_pending_key FROM conversations WHERE id = ${conversationId}
  `;
  return rows[0]!;
}

/**
 * The ledger row an upload registered as.
 * @param key - The upload's key.
 * @returns Its id and URL.
 */
async function registered(key: string): Promise<{ id: string; file_url: string }> {
  const rows = await sql<{ id: string; file_url: string }[]>`
    SELECT a.id, a.file_url FROM upload_grants g JOIN studio_assets a ON a.id = g.asset_id WHERE g.storage_key = ${key}
  `;
  return rows[0]!;
}

/**
 * How many grants a user holds.
 * @param userId - Whose.
 * @returns The count.
 */
async function grantCount(userId: string): Promise<number> {
  const rows = await sql<{ n: number }[]>`SELECT count(*)::int AS n FROM upload_grants WHERE user_id = ${userId}`;
  return rows[0]!.n;
}

describe("the ticket for an Agent's avatar", () => {
  it("is filed under the studio that owns the project, with no project, and lands on the conversation", async () => {
    const w = await seedAgent();

    const key = await openTicket(w);
    const [grant] = await sql<{ studio_id: string; project_id: string | null; landing: unknown }[]>`
      SELECT studio_id, project_id, landing FROM upload_grants WHERE storage_key = ${key}
    `;

    expect(grant).toEqual({
      studio_id: w.studioId,
      project_id: null,
      landing: { kind: "conversation_avatar", conversationId: w.conversationId, userId: w.userId },
    });
    expect(await avatarOf(w.conversationId)).toEqual({ avatar_emoji: null, avatar_asset_id: null, avatar_pending_key: key });
    expect((await listAll(app, w.cookie, w.projectId))[0]).toMatchObject({ avatar: { kind: "default" }, uploadingAvatar: true });
  });

  it("is refused to another member of the project, and opens nothing", async () => {
    const w = await seedAgent();
    const other = await seedUser(sql);
    await addMember(sql, w, other.userId, "editor");

    const res = await askTicket(other.cookie, { purpose: "conversation_avatar", conversation_id: w.conversationId });

    expect(res.status).toBe(404);
    expect(await grantCount(other.userId)).toBe(0);
    expect((await avatarOf(w.conversationId)).avatar_pending_key).toBeNull();
  });

  it("is refused to the owner once they are only a viewer of the project", async () => {
    const w = await seedAgent();
    await sql`UPDATE project_members SET role = 'viewer' WHERE project_id = ${w.projectId} AND user_id = ${w.userId}`;

    const res = await askTicket(w.cookie, { purpose: "conversation_avatar", conversation_id: w.conversationId });

    expect(res.status).toBe(403);
    expect(await grantCount(w.userId)).toBe(0);
    expect((await avatarOf(w.conversationId)).avatar_pending_key).toBeNull();
  });

  it("is refused to the owner once they have left the project", async () => {
    const w = await seedAgent();
    await sql`DELETE FROM project_members WHERE project_id = ${w.projectId} AND user_id = ${w.userId}`;

    const res = await askTicket(w.cookie, { purpose: "conversation_avatar", conversation_id: w.conversationId });

    expect(res.status).toBe(404);
    expect(await grantCount(w.userId)).toBe(0);
  });

  it("is refused for a deleted conversation", async () => {
    const w = await seedAgent();
    await sql`UPDATE conversations SET deleted_at = now() WHERE id = ${w.conversationId}`;

    const res = await askTicket(w.cookie, { purpose: "conversation_avatar", conversation_id: w.conversationId });

    expect(res.status).toBe(404);
    expect(await grantCount(w.userId)).toBe(0);
  });

  it("refuses a body without the conversation, or naming a project or a studio as well", async () => {
    const w = await seedAgent();

    const statuses = [
      (await askTicket(w.cookie, { purpose: "conversation_avatar" })).status,
      (await askTicket(w.cookie, { purpose: "conversation_avatar", conversation_id: w.conversationId, project_id: w.projectId })).status,
      (await askTicket(w.cookie, { purpose: "conversation_avatar", conversation_id: w.conversationId, studio_id: w.studioId })).status,
    ];

    expect(statuses).toEqual([422, 422, 422]);
    expect(await grantCount(w.userId)).toBe(0);
  });

  it("points the Agent at a picture its studio already holds, at the ticket", async () => {
    const w = await seedAgent();
    const hash = crypto.randomBytes(32).toString("hex");
    const url = `https://cdn.test.invalid/held-${hash}.png`;
    const [held] = await sql<{ id: string }[]>`
      INSERT INTO studio_assets (studio_id, content_hash, storage_key, file_url, size_bytes, mime_type, kind, source, produced_by_user_id)
      VALUES (${w.studioId}, ${hash}, ${`image/${hash}.png`}, ${url}, 4096, 'image/png', 'image', 'upload', ${w.userId}) RETURNING id
    `;

    const res = await askTicket(w.cookie, { purpose: "conversation_avatar", conversation_id: w.conversationId, client_hash: hash });

    expect(res.status).toBe(200);
    expect(await avatarOf(w.conversationId)).toEqual({ avatar_emoji: null, avatar_asset_id: held!.id, avatar_pending_key: null });
    expect((await listAll(app, w.cookie, w.projectId))[0]!.avatar).toEqual({ kind: "image", url });
  });
});

describe("an Agent's avatar once its upload registers", () => {
  it("is the registered picture, and the Project's media gains nothing", async () => {
    const w = await seedAgent();
    const key = await openTicket(w);

    await register(key);
    const asset = await registered(key);

    expect(await avatarOf(w.conversationId)).toEqual({ avatar_emoji: null, avatar_asset_id: asset.id, avatar_pending_key: null });
    expect((await listAll(app, w.cookie, w.projectId))[0]).toMatchObject({ avatar: { kind: "image", url: asset.file_url }, uploadingAvatar: false });
    const refs = await sql<{ n: number }[]>`SELECT count(*)::int AS n FROM project_asset_refs WHERE asset_id = ${asset.id}`;
    expect(refs[0]!.n).toBe(0);
  });

  it("is the later choice when an earlier upload registers after a later ticket", async () => {
    const w = await seedAgent();
    const first = await openTicket(w);
    const second = await openTicket(w);

    await register(first);
    expect(await avatarOf(w.conversationId)).toEqual({ avatar_emoji: null, avatar_asset_id: null, avatar_pending_key: second });

    await register(second);
    expect((await avatarOf(w.conversationId)).avatar_asset_id).toBe((await registered(second)).id);
  });

  it("stays the emoji chosen while the upload was running", async () => {
    const w = await seedAgent();
    const key = await openTicket(w);

    const res = await call(app, w.cookie, "PATCH", `/chat/conversations/${w.conversationId}`, { project_id: w.projectId, avatar_emoji: "🐙" });
    expect(res.status).toBe(200);
    expect(await avatarOf(w.conversationId)).toEqual({ avatar_emoji: "🐙", avatar_asset_id: null, avatar_pending_key: null });

    await register(key);
    expect(await avatarOf(w.conversationId)).toEqual({ avatar_emoji: "🐙", avatar_asset_id: null, avatar_pending_key: null });
  });

  it("stays the default chosen while the upload was running", async () => {
    const w = await seedAgent();
    const key = await openTicket(w);

    await call(app, w.cookie, "PATCH", `/chat/conversations/${w.conversationId}`, { project_id: w.projectId, avatar_emoji: null });
    expect((await avatarOf(w.conversationId)).avatar_pending_key).toBeNull();

    await register(key);
    expect(await avatarOf(w.conversationId)).toEqual({ avatar_emoji: null, avatar_asset_id: null, avatar_pending_key: null });
  });

  it("is replaced by an emoji chosen afterwards, which drops the picture", async () => {
    const w = await seedAgent();
    const key = await openTicket(w);
    await register(key);

    await call(app, w.cookie, "PATCH", `/chat/conversations/${w.conversationId}`, { project_id: w.projectId, avatar_emoji: "🎬" });

    expect(await avatarOf(w.conversationId)).toEqual({ avatar_emoji: "🎬", avatar_asset_id: null, avatar_pending_key: null });
    expect((await listAll(app, w.cookie, w.projectId))[0]!.avatar).toEqual({ kind: "emoji", emoji: "🎬" });
  });
});

describe("an Agent's avatar upload that fails", () => {
  it("clears the wait and leaves the avatar it had", async () => {
    const w = await seedAgent();
    const first = await openTicket(w);
    await register(first);
    const before = (await avatarOf(w.conversationId)).avatar_asset_id;
    const failing = await openTicket(w);

    await settleMeasuredUpload({ storageKey: failing, status: "refused", reason: "too_large" });

    expect(await avatarOf(w.conversationId)).toEqual({ avatar_emoji: null, avatar_asset_id: before, avatar_pending_key: null });
  });

  it("leaves a later upload's wait in place", async () => {
    const w = await seedAgent();
    const earlier = await openTicket(w);
    const later = await openTicket(w);

    await settleMeasuredUpload({ storageKey: earlier, status: "refused", reason: "too_large" });

    expect((await avatarOf(w.conversationId)).avatar_pending_key).toBe(later);
  });
});
