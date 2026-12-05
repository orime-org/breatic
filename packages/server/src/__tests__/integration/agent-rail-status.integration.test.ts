// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Each Agent's state on the rail (inner#2250 acceptance 17, design 6, 7, 10.3),
 * against real Postgres and Redis.
 *
 * `GET /chat/agent-status` answers three groups of the caller's own conversations
 * in a project: running (a run holds a lease), awaiting (a card waits for the
 * user's answer, the queue's `awaiting` key) and unread (a turn was answered
 * after `read_turn_index` and the conversation is neither running nor
 * awaiting). `POST /chat/conversations/:id/sync`, which the page showing an
 * Agent calls, moves `read_turn_index` up to the newest answered turn only
 * while the conversation is neither running nor awaiting, and says when it
 * did. A card's answer is written under the card's own turn, so a turn that
 * stopped on a card and was answered later becomes unread again when it ends
 * while nobody is looking.
 *
 * Runs and cards are stood in for by the Redis keys they hold, the way
 * `chat-agent-status.integration.test.ts` plants a lease.
 */

import { describe, it, expect, beforeAll, afterAll, afterEach, inject } from "vitest";
import crypto from "node:crypto";
import postgres from "postgres";
import { env, getRedis, initCore, loadLocales } from "@breatic/core";
import type { Hono } from "hono";
import { chatQueueKeys } from "@server/modules/chat-queue/chat-queue.service.js";
import {
  addMember,
  call,
  createAgent,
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
let app: Hono;
const planted: string[] = [];

beforeAll(async () => {
  sql = postgres(inject("DATABASE_URL"), { max: 2, prepare: false, connection: { application_name: "agent-rail-status-test" } });
  const { createApp } = await import("@server/app.js");
  app = createApp();
});

afterEach(async () => {
  if (planted.length > 0) await getRedis().del(...planted.splice(0));
});

afterAll(async () => {
  await sql?.end({ timeout: 1 });
});

/**
 * Plant the lease a running turn holds, as `GET /chat/agent-status` reads it, and
 * the `active` key `/sync` reads.
 * @param w - Whose project.
 * @param conversationId - The conversation running.
 */
async function plantRunning(w: RailWorld, conversationId: string): Promise<void> {
  const lease = `${env.REDIS_KEY_PREFIX}:server:chat-running:${w.userId}:${w.projectId}`;
  await getRedis().zadd(lease, Date.now() + 60_000, `${conversationId}:${crypto.randomUUID()}`);
  const active = chatQueueKeys(conversationId).active;
  await getRedis().set(active, crypto.randomUUID(), "PX", 60_000);
  planted.push(lease, active);
}

/**
 * Plant the key a card waiting for the user's answer holds.
 * @param conversationId - The conversation.
 */
async function plantAwaiting(conversationId: string): Promise<void> {
  const key = chatQueueKeys(conversationId).awaiting;
  await getRedis().set(key, `call_${crypto.randomUUID()}`);
  planted.push(key);
}

/**
 * Store a turn: the user's message, and the Agent's answer when given.
 * @param w - Whose.
 * @param conversationId - Where.
 * @param turn - The turn index.
 * @param answered - Whether the Agent's answer is stored too.
 * @param seq - Where the answer sits in its turn; a card's later answer takes a later one.
 */
async function storeTurn(w: RailWorld, conversationId: string, turn: number, answered: boolean, seq = 1): Promise<void> {
  if (seq === 1) {
    await sql`
      INSERT INTO conversation_messages (conversation_id, user_id, role, turn_index, seq, parts)
      VALUES (${conversationId}, ${w.userId}, 'user', ${turn}, 0, ${sql.json([{ type: "text", text: "hi" }])})
    `;
  }
  if (answered) {
    await sql`
      INSERT INTO conversation_messages (conversation_id, user_id, role, turn_index, seq, parts)
      VALUES (${conversationId}, ${w.userId}, 'assistant', ${turn}, ${seq}, ${sql.json([{ type: "text", text: "hello" }])})
    `;
  }
}

/**
 * Set what the user has read in a conversation.
 * @param conversationId - The conversation.
 * @param turn - The last turn read.
 */
async function setRead(conversationId: string, turn: number): Promise<void> {
  await sql`UPDATE conversations SET read_turn_index = ${turn} WHERE id = ${conversationId}`;
}

/**
 * What the user has read in a conversation.
 * @param conversationId - The conversation.
 * @returns The last turn read.
 */
async function readOf(conversationId: string): Promise<number> {
  const rows = await sql<{ read_turn_index: number }[]>`SELECT read_turn_index FROM conversations WHERE id = ${conversationId}`;
  return rows[0]!.read_turn_index;
}

/** The three groups, each sorted so they compare as sets. */
interface Groups {
  running_ids: string[];
  awaiting_ids: string[];
  unread_ids: string[];
}

/**
 * Ask for the three groups.
 * @param cookie - Who asks.
 * @param projectId - Which project.
 * @returns The groups, each sorted.
 */
async function groups(cookie: string, projectId: string): Promise<Groups> {
  const res = await app.request(`/api/v1/chat/agent-status?project_id=${projectId}`, { headers: { cookie } });
  expect(res.status).toBe(200);
  const { data } = (await res.json()) as { data: Groups };
  return {
    running_ids: [...data.running_ids].sort(),
    awaiting_ids: [...data.awaiting_ids].sort(),
    unread_ids: [...data.unread_ids].sort(),
  };
}

/**
 * Sync a conversation as the page showing it does.
 * @param w - Whose.
 * @param conversationId - Which.
 * @returns The answer.
 */
async function sync(w: RailWorld, conversationId: string): Promise<{ read_advanced: boolean; running: boolean; awaiting: boolean }> {
  const res = await call(app, w.cookie, "POST", `/chat/conversations/${conversationId}/sync`, { project_id: w.projectId });
  expect(res.status).toBe(200);
  return ((await res.json()) as { data: { read_advanced: boolean; running: boolean; awaiting: boolean } }).data;
}

describe("GET /chat/agent-status — the three groups", () => {
  it("answers running, awaiting and unread conversations, each in its own group", async () => {
    const w = await seedWorld(sql);
    const [running, awaiting, unread, read, silent] = await seedOrdered(sql, w.userId, w.projectId, [0, 1, 2, 3, 4]);
    await plantRunning(w, running!);
    await plantAwaiting(awaiting!);
    await storeTurn(w, unread!, 1, true);
    await storeTurn(w, unread!, 2, true);
    await setRead(unread!, 1);
    await storeTurn(w, read!, 1, true);
    await setRead(read!, 1);
    void silent;

    expect(await groups(w.cookie, w.projectId)).toEqual({
      running_ids: [running!],
      awaiting_ids: [awaiting!],
      unread_ids: [unread!],
    });
  });

  it("does not count a turn whose answer has not arrived as a new result", async () => {
    const w = await seedWorld(sql);
    const [id] = await seedOrdered(sql, w.userId, w.projectId, [0]);
    await storeTurn(w, id!, 1, true);
    await setRead(id!, 1);
    await storeTurn(w, id!, 2, false);

    expect((await groups(w.cookie, w.projectId)).unread_ids).toEqual([]);
  });

  it("keeps a running or awaiting conversation out of unread, whatever it has answered since", async () => {
    const w = await seedWorld(sql);
    const [running, awaiting] = await seedOrdered(sql, w.userId, w.projectId, [0, 1]);
    for (const id of [running!, awaiting!]) {
      await storeTurn(w, id, 1, true);
      await setRead(id, 0);
    }
    await plantRunning(w, running!);
    await plantAwaiting(awaiting!);

    const answer = await groups(w.cookie, w.projectId);

    expect(answer.running_ids).toEqual([running!]);
    expect(answer.awaiting_ids).toEqual([awaiting!]);
    expect(answer.unread_ids).toEqual([]);
  });

  it("answers only the caller's own conversations, and only in this project", async () => {
    const w = await seedWorld(sql);
    const stranger = await seedUser(sql);
    await addMember(sql, w, stranger.userId, "editor");
    const [mine] = await seedOrdered(sql, w.userId, w.projectId, [0]);
    const elsewhere = await seedOtherProject(sql, w);
    const [mineElsewhere] = await seedOrdered(sql, w.userId, elsewhere, [0]);
    await plantAwaiting(mine!);
    await plantAwaiting(mineElsewhere!);
    await storeTurn(w, mineElsewhere!, 1, true);
    await setRead(mineElsewhere!, 0);

    expect(await groups(stranger.cookie, w.projectId)).toEqual({ running_ids: [], awaiting_ids: [], unread_ids: [] });
    expect(await groups(w.cookie, w.projectId)).toEqual({ running_ids: [], awaiting_ids: [mine!], unread_ids: [] });
  });

  it("leaves a deleted conversation out of every group", async () => {
    const w = await seedWorld(sql);
    const [id] = await seedOrdered(sql, w.userId, w.projectId, [0]);
    await storeTurn(w, id!, 1, true);
    await setRead(id!, 0);
    await plantAwaiting(id!);
    await sql`UPDATE conversations SET deleted_at = now() WHERE id = ${id!}`;

    const answer = await groups(w.cookie, w.projectId);

    expect(answer.awaiting_ids).toEqual([]);
    expect(answer.unread_ids).toEqual([]);
  });

  it("shows nothing new on a conversation read up to its newest turn", async () => {
    const w = await seedWorld(sql);
    const [id] = await seedOrdered(sql, w.userId, w.projectId, [0]);
    for (const turn of [1, 2, 3]) await storeTurn(w, id!, turn, true);
    await setRead(id!, 3);

    expect((await groups(w.cookie, w.projectId)).unread_ids).toEqual([]);
  });
});

describe("POST /chat/conversations/:id/sync — what the user has read", () => {
  it("moves up to the newest answered turn on an idle conversation, says so, and the new result is gone", async () => {
    const w = await seedWorld(sql);
    const [id] = await seedOrdered(sql, w.userId, w.projectId, [0]);
    await storeTurn(w, id!, 1, true);
    await storeTurn(w, id!, 2, true);
    await setRead(id!, 1);
    expect((await groups(w.cookie, w.projectId)).unread_ids).toEqual([id!]);

    const answer = await sync(w, id!);

    expect(answer.read_advanced).toBe(true);
    expect(await readOf(id!)).toBe(2);
    expect((await groups(w.cookie, w.projectId)).unread_ids).toEqual([]);
  });

  it("says it moved nothing when everything was already read", async () => {
    const w = await seedWorld(sql);
    const [id] = await seedOrdered(sql, w.userId, w.projectId, [0]);
    await storeTurn(w, id!, 1, true);
    await setRead(id!, 1);

    const answer = await sync(w, id!);

    expect(answer.read_advanced).toBe(false);
    expect(await readOf(id!)).toBe(1);
  });

  it("does not move past a turn whose answer has not arrived", async () => {
    const w = await seedWorld(sql);
    const [id] = await seedOrdered(sql, w.userId, w.projectId, [0]);
    await storeTurn(w, id!, 1, true);
    await storeTurn(w, id!, 2, false);
    await setRead(id!, 0);

    const answer = await sync(w, id!);

    expect(answer.read_advanced).toBe(true);
    expect(await readOf(id!)).toBe(1);
  });

  it("does not move while a run holds the conversation", async () => {
    const w = await seedWorld(sql);
    const [id] = await seedOrdered(sql, w.userId, w.projectId, [0]);
    await storeTurn(w, id!, 1, true);
    await setRead(id!, 0);
    await plantRunning(w, id!);

    const answer = await sync(w, id!);

    expect(answer).toMatchObject({ running: true, read_advanced: false });
    expect(await readOf(id!)).toBe(0);
  });

  it("does not move while a card waits for the user's answer", async () => {
    const w = await seedWorld(sql);
    const [id] = await seedOrdered(sql, w.userId, w.projectId, [0]);
    await storeTurn(w, id!, 1, true);
    await setRead(id!, 0);
    await plantAwaiting(id!);

    const answer = await sync(w, id!);

    expect(answer).toMatchObject({ awaiting: true, read_advanced: false });
    expect(await readOf(id!)).toBe(0);
  });

  it("finds a card's turn unread again once its answer ends while the Agent is not shown", async () => {
    const w = await seedWorld(sql);
    const [id] = await seedOrdered(sql, w.userId, w.projectId, [0]);
    await storeTurn(w, id!, 1, true);
    await setRead(id!, 1);
    // Turn 2 stops on a card: the card is the turn's answer so far.
    await storeTurn(w, id!, 2, true);
    await plantAwaiting(id!);
    expect(await groups(w.cookie, w.projectId)).toEqual({ running_ids: [], awaiting_ids: [id!], unread_ids: [] });
    expect((await sync(w, id!)).read_advanced).toBe(false);

    // The user answers from another page; the run resumes and writes its
    // answer under the same turn, then ends with nobody showing this Agent.
    await getRedis().del(chatQueueKeys(id!).awaiting);
    await storeTurn(w, id!, 2, true, 3);

    expect(await groups(w.cookie, w.projectId)).toEqual({ running_ids: [], awaiting_ids: [], unread_ids: [id!] });
    expect((await sync(w, id!)).read_advanced).toBe(true);
    expect(await readOf(id!)).toBe(2);
    expect((await groups(w.cookie, w.projectId)).unread_ids).toEqual([]);
  });

  it("starts a new Agent with nothing unread", async () => {
    const w = await seedWorld(sql);

    const res = await createAgent(app, w);
    expect(res.status).toBe(200);
    const { id } = ((await res.json()) as { data: { id: string } }).data;

    expect(await readOf(id)).toBe(0);
    expect((await groups(w.cookie, w.projectId)).unread_ids).toEqual([]);
  });
});
