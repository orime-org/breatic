// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The Agent and the text tool while new generation is paused (inner#2522, design 3.3 and 3.4), through the chat and
 * text-tool routes on a real Redis and database, with a model double.
 *
 * A new message and a card's answer are refused with 503 `generation_paused` and `Idempotency-Status: done`, so the
 * page does not resend; nothing is queued and the card still waits. A sync opens no run while paused and leaves what
 * waits in the queue; after the resume a sync opens it. The text tool is refused and lets its `text` consumer go.
 *
 * In-process Agent work is counted by its account consumers, so from the moment a request that opens a run registers
 * its `agent-admission` consumer until the run's own `agent` consumer is registered, at least one of the two exists;
 * the same holds when a run hands the conversation to the next one, and when a card's refused answer hands it back.
 */
import { afterAll, afterEach, beforeAll, describe, expect, inject, it, vi } from "vitest";

const script = vi.hoisted(() => ({
  calls: [] as Array<() => unknown[]>,
  count: 0,
}));

/** Every account consumer registered or released in this process, in order. */
const consumers = vi.hoisted(() => ({
  events: [] as Array<{ op: "register" | "release"; kind: string; userId: string; id: number }>,
  seq: 0,
  /** Users whose next `agent` registration is slowed, so a gap before it cannot be missed. */
  slowNextAgent: new Set<string>(),
}));

vi.mock("@breatic/core", async (importOriginal) => {
  const actual = await importOriginal<typeof CoreModule>();
  return {
    ...actual,
    // Named so the mock defines it whether or not the build exports it yet; the pause cases then fail on their own.
    generationAdmissionRepo: (actual as Record<string, unknown>).generationAdmissionRepo,
    registerAccountConsumer: async (input: Parameters<typeof actual.registerAccountConsumer>[0]) => {
      if (input.kind === "agent" && consumers.slowNextAgent.delete(input.userId)) await new Promise((r) => setTimeout(r, 300));
      const handle = await actual.registerAccountConsumer(input);
      const id = ++consumers.seq;
      consumers.events.push({ op: "register", kind: input.kind, userId: input.userId, id });
      let released = false;
      return {
        isActive: () => handle.isActive(),
        release: async () => {
          if (!released) {
            released = true;
            consumers.events.push({ op: "release", kind: input.kind, userId: input.userId, id });
          }
          await handle.release();
        },
      };
    },
  };
});

vi.mock("@breatic/domain", async (importOriginal) => {
  const actual = await importOriginal<typeof DomainModule>();
  const { assemblyProvider, fakeProvider } = await import("../helpers/fake-provider.js");
  actual.initProvider(assemblyProvider());
  const { MockLanguageModelV4 } = await import("ai/test");
  const { FINISHED } = await import("../helpers/model-double.js");
  return {
    ...actual,
    provider: fakeProvider(() =>
      new MockLanguageModelV4({
        doStream: async () => {
          const i = script.count++;
          const parts = (script.calls[i] ?? (() => [
            { type: "text-start", id: "t" },
            { type: "text-delta", id: "t", delta: "done" },
            { type: "text-end", id: "t" },
            FINISHED,
          ]))();
          return {
            stream: new ReadableStream({
              start(controller) {
                for (const p of parts) controller.enqueue(p as never);
                controller.close();
              },
            }),
          };
        },
      })),
  };
});

import type * as CoreModule from "@breatic/core";
import type * as DomainModule from "@breatic/domain";
import crypto from "node:crypto";
import postgres from "postgres";
import { generationAdmissionRepo, getRedis, initCore, loadLocales } from "@breatic/core";
import { t } from "@breatic/shared";
import type { Hono } from "hono";
import { FINISHED_ASKING_FOR_A_TOOL } from "../helpers/model-double.js";
import { chatQueue } from "@server/modules/chat-queue/chat-queue.service.js";
import { keysOf, seedOwner, send, sync, until, untilIdle, type Seeded } from "./chat-run-harness.js";

let sql: ReturnType<typeof postgres>;
let app: Hono;

beforeAll(async () => {
  try {
    initCore(process.env);
  } catch {
    // Already initialised by a sibling suite in this worker.
  }
  loadLocales();
  sql = postgres(inject("DATABASE_URL"), { max: 6, prepare: false });
  const { createApp } = await import("@server/app.js");
  app = createApp();
  await generationAdmissionRepo?.resume("test-setup");
});

afterAll(async () => {
  await sql?.end({ timeout: 1 });
});

afterEach(async () => {
  await generationAdmissionRepo?.resume("test-cleanup");
  script.calls = [];
  script.count = 0;
  consumers.slowNextAgent.clear();
});

const QUESTIONS = {
  questions: [{ header: "Ratio", question: "Which ratio?", options: [{ label: "16:9" }, { label: "9:16" }] }],
};

/**
 * A conversation whose run stopped at a card.
 * @param toolCallId - The card's call id.
 * @returns The conversation.
 */
async function stoppedAtCard(toolCallId: string): Promise<Seeded> {
  const who = await seedOwner(sql, app);
  script.calls = [() => [
    { type: "tool-call", toolCallId, toolName: "ask_user", input: JSON.stringify(QUESTIONS) },
    FINISHED_ASKING_FOR_A_TOOL,
  ]];
  await send(app, who, { message: "ask me" });
  await untilIdle(who.conversationId);
  expect(await getRedis().get(keysOf(who.conversationId).awaiting)).not.toBeNull();
  return who;
}

/**
 * Answer a card.
 * @param who - Whose conversation.
 * @param toolCallId - The card's call id.
 * @returns The response.
 */
async function answer(who: Seeded, toolCallId: string): Promise<Response> {
  return app.request("/api/v1/chat/message", {
    method: "POST",
    headers: { Cookie: who.cookie, "Content-Type": "application/json" },
    body: JSON.stringify({
      message: "",
      project_id: who.projectId,
      conversation_id: who.conversationId,
      answer: { toolCallId, answers: [{ index: 0, selected: ["9:16"] }] },
    }),
  });
}

/**
 * Put a message straight into a conversation's queue, as one left behind waiting.
 * @param who - Whose conversation.
 * @returns Its id.
 */
async function leaveWaiting(who: Seeded): Promise<string> {
  const id = crypto.randomUUID();
  await getRedis().rpush(
    keysOf(who.conversationId).queue,
    JSON.stringify({ id, sentAt: new Date().toISOString(), userId: who.userId, acceptLanguage: "en", message: "waiting", attached_chips: [], accessVersion: 0 }),
  );
  return id;
}

/**
 * The stored tool part of a card.
 * @param c - The conversation.
 * @param toolCallId - The card's call id.
 * @returns Its stored status.
 */
async function cardStatus(c: string, toolCallId: string): Promise<unknown> {
  const rows = await sql<Array<{ parts: Array<Record<string, unknown>> }>>`
    SELECT parts FROM conversation_messages WHERE conversation_id = ${c} AND deleted_at IS NULL ORDER BY turn_index, seq`;
  return rows.flatMap((r) => r.parts).find((p) => p.toolCallId === toolCallId)?.status;
}

/**
 * Assert an answer is the pause's refusal the chat page will not resend.
 * @param res - The answer.
 * @returns Nothing.
 */
async function expectFinalPausedRefusal(res: Response): Promise<void> {
  const text = await res.clone().text();
  expect(res.status, text).toBe(503);
  expect((JSON.parse(text) as { error: unknown }).error).toEqual({ code: 503, message: t("server.generation.paused"), reason: "generation_paused" });
  expect(res.headers.get("Idempotency-Status")).toBe("done");
}

/** The kinds that count as a running Agent turn. */
const AGENT_KINDS = new Set(["agent", "agent-admission"]);

/**
 * Where, between two recorded events, no `agent` or `agent-admission` consumer of a user was live.
 * @param userId - Whose consumers.
 * @param from - The index of the first event of the window.
 * @param to - The index of the last event of the window.
 * @returns The indexes of the events after which none was live.
 */
function agentGaps(userId: string, from: number, to: number): number[] {
  const live = new Set<number>();
  const gaps: number[] = [];
  consumers.events.forEach((event, index) => {
    if (event.userId !== userId || !AGENT_KINDS.has(event.kind)) return;
    if (event.op === "register") live.add(event.id);
    else live.delete(event.id);
    if (index >= from && index < to && live.size === 0) gaps.push(index);
  });
  return gaps;
}

/**
 * The index of the first event at or after `from` that matches.
 * @param from - Where to start.
 * @param match - What to find.
 * @returns Its index, or -1.
 */
function eventIndex(from: number, match: (event: (typeof consumers.events)[number]) => boolean): number {
  const found = consumers.events.slice(from).findIndex(match);
  return found === -1 ? -1 : from + found;
}

/**
 * Whether every consumer of a user and kind that was registered has been released.
 * @param userId - Whose consumers.
 * @param kinds - Which kinds.
 * @returns Whether none is left.
 */
function allReleased(userId: string, kinds: ReadonlySet<string>): boolean {
  const live = new Set<number>();
  for (const event of consumers.events) {
    if (event.userId !== userId || !kinds.has(event.kind)) continue;
    if (event.op === "register") live.add(event.id);
    else live.delete(event.id);
  }
  return live.size === 0;
}

describe("a new message while paused", () => {
  it("is refused as final with nothing queued, no run and no stored message", async () => {
    const who = await seedOwner(sql, app);
    await generationAdmissionRepo.pause("chat-message");
    const mark = consumers.events.length;
    await expectFinalPausedRefusal(await send(app, who, { message: "make a poster" }));
    // Refused before it registered anything a deployment's status counts.
    expect(eventIndex(mark, (e) => e.userId === who.userId && AGENT_KINDS.has(e.kind) && e.op === "register")).toBe(-1);
    const keys = keysOf(who.conversationId);
    expect(await getRedis().llen(keys.queue)).toBe(0);
    expect(await getRedis().exists(keys.active)).toBe(0);
    expect(await sql`SELECT id FROM conversation_messages WHERE conversation_id = ${who.conversationId}`).toEqual([]);
    expect(script.count).toBe(0);
    expect(allReleased(who.userId, AGENT_KINDS)).toBe(true);
  });

  it("is accepted again after the resume", async () => {
    const who = await seedOwner(sql, app);
    await generationAdmissionRepo.pause("chat-message-resume");
    await expectFinalPausedRefusal(await send(app, who, { message: "make a poster" }));
    await generationAdmissionRepo.resume("chat-message-resume");
    const res = await send(app, who, { message: "make a poster" });
    expect(res.status, await res.clone().text()).toBe(200);
    await untilIdle(who.conversationId);
    expect(script.count).toBe(1);
  });

  it("answers a re-send of a message the queue already took as a duplicate, not as the pause's refusal", async () => {
    const who = await seedOwner(sql, app);
    const id = crypto.randomUUID();
    const first = await send(app, who, { id, message: "make a poster" });
    expect(first.status, await first.clone().text()).toBe(200);
    await untilIdle(who.conversationId);
    await generationAdmissionRepo.pause("chat-message-replay");
    const again = await send(app, who, { id, message: "make a poster" });
    expect(again.status, await again.clone().text()).toBe(200);
    expect(((await again.json()) as { data: { status: string } }).data.status).toBe("duplicate");
    expect(script.count).toBe(1);
  });
});

describe("a card's answer while paused", () => {
  it("is refused as final before it is taken: the card still waits and the conversation is not held", async () => {
    const who = await stoppedAtCard("pause-ask-1");
    const awaiting = await getRedis().get(keysOf(who.conversationId).awaiting);
    await generationAdmissionRepo.pause("chat-card");
    const mark = consumers.events.length;
    await expectFinalPausedRefusal(await answer(who, "pause-ask-1"));
    expect(eventIndex(mark, (e) => e.userId === who.userId && AGENT_KINDS.has(e.kind) && e.op === "register")).toBe(-1);
    expect(await getRedis().get(keysOf(who.conversationId).awaiting)).toBe(awaiting);
    expect(await getRedis().exists(keysOf(who.conversationId).active)).toBe(0);
    expect(await cardStatus(who.conversationId, "pause-ask-1")).toBe("awaiting");
    expect(allReleased(who.userId, AGENT_KINDS)).toBe(true);
    await generationAdmissionRepo.resume("chat-card");
    const res = await answer(who, "pause-ask-1");
    expect(res.status, await res.clone().text()).toBe(200);
    await untilIdle(who.conversationId);
  });

  it("tells a re-sent answer to a card already answered how the call stands, not the pause's refusal", async () => {
    const who = await stoppedAtCard("pause-ask-replay");
    const first = await answer(who, "pause-ask-replay");
    expect(first.status, await first.clone().text()).toBe(200);
    await untilIdle(who.conversationId);
    await generationAdmissionRepo.pause("chat-card-replay");
    const again = await answer(who, "pause-ask-replay");
    expect(again.status, await again.clone().text()).toBe(409);
    expect(((await again.json()) as { error: { call?: { status: string } } }).error.call?.status).toBe(await cardStatus(who.conversationId, "pause-ask-replay"));
  });
});

describe("a sync while paused", () => {
  it("opens no run and keeps what waits in the queue; after the resume a sync opens it", async () => {
    const who = await seedOwner(sql, app);
    const id = await leaveWaiting(who);
    await generationAdmissionRepo.pause("chat-sync");
    const mark = consumers.events.length;
    const paused = await sync(app, who);
    expect(paused.status, await paused.clone().text()).toBe(200);
    const body = (await paused.json()) as { data: { running: boolean; pending: Array<{ id: string }>; next_sync_ms: number } };
    expect(body.data.running).toBe(false);
    expect(body.data.pending.map((p) => p.id)).toEqual([id]);
    expect(typeof body.data.next_sync_ms).toBe("number");
    expect(await getRedis().exists(keysOf(who.conversationId).active)).toBe(0);
    expect(script.count).toBe(0);
    expect(eventIndex(mark, (e) => e.userId === who.userId && AGENT_KINDS.has(e.kind) && e.op === "register")).toBe(-1);

    await generationAdmissionRepo.resume("chat-sync");
    const resumed = (await (await sync(app, who)).json()) as { data: { running: boolean } };
    expect(resumed.data.running).toBe(true);
    await untilIdle(who.conversationId);
    expect(script.count).toBe(1);
    expect(await getRedis().llen(keysOf(who.conversationId).queue)).toBe(0);
  });
});

describe("the text tool while paused", () => {
  it("is refused with 503 generation_paused and lets its text consumer go", async () => {
    const who = await seedOwner(sql, app);
    await generationAdmissionRepo.pause("text-tool");
    const res = await app.request("/api/v1/mini-tools/text", {
      method: "POST",
      headers: { Cookie: who.cookie, "Content-Type": "application/json" },
      body: JSON.stringify({ tool: "generate", instructions: "write something", project_id: who.projectId }),
    });
    expect(res.status, await res.clone().text()).toBe(503);
    expect(((await res.json()) as { error: unknown }).error).toEqual({ code: 503, message: t("server.generation.paused"), reason: "generation_paused" });
    expect(script.count).toBe(0);
    await until(() => allReleased(who.userId, new Set(["text"])));
  });
});

describe("Agent consumers stay continuous until the next run registers", () => {
  it("keeps an agent-admission consumer from a new message until its run's agent consumer is registered", async () => {
    const who = await seedOwner(sql, app);
    const mark = consumers.events.length;
    consumers.slowNextAgent.add(who.userId);
    expect((await send(app, who, { message: "hello" })).status).toBe(200);
    await untilIdle(who.conversationId);
    const admission = eventIndex(mark, (e) => e.userId === who.userId && e.kind === "agent-admission" && e.op === "register");
    const run = eventIndex(mark, (e) => e.userId === who.userId && e.kind === "agent" && e.op === "register");
    expect(admission, "the message registered no agent-admission consumer").toBeGreaterThanOrEqual(0);
    expect(run).toBeGreaterThan(admission);
    expect(agentGaps(who.userId, admission, run)).toEqual([]);
    await until(() => allReleased(who.userId, AGENT_KINDS));
  });

  it("keeps the old run's agent consumer while it hands the conversation to a message sent after its head was read", async () => {
    const who = await seedOwner(sql, app);
    const queue = chatQueue();
    const realHead = queue.head.bind(queue);
    let handed = false;
    // The run takes the head after its message was taken back and before another arrived: it finds nothing, and the
    // settle hands the conversation to a run for the newcomer (chat-run.ts, the empty-head branch).
    queue.head = async (c, runId) => {
      if (c !== who.conversationId || handed) return realHead(c, runId);
      handed = true;
      await getRedis().del(keysOf(c).queue);
      const taken = await realHead(c, runId);
      await leaveWaiting(who);
      consumers.slowNextAgent.add(who.userId);
      return taken;
    };
    const mark = consumers.events.length;
    try {
      expect((await send(app, who, { message: "taken back" })).status).toBe(200);
      await until(() => consumers.events.slice(mark).filter((e) => e.userId === who.userId && e.kind === "agent" && e.op === "register").length >= 2);
      await untilIdle(who.conversationId);
    } finally {
      queue.head = realHead;
    }
    expect(handed).toBe(true);
    const first = eventIndex(mark, (e) => e.userId === who.userId && AGENT_KINDS.has(e.kind) && e.op === "register");
    const agents = consumers.events.map((e, i) => ({ e, i })).filter(({ e, i }) => i >= mark && e.userId === who.userId && e.kind === "agent" && e.op === "register");
    const next = agents[1]!.i;
    expect(agentGaps(who.userId, first, next)).toEqual([]);
    expect(script.count).toBe(1);
    await until(() => allReleased(who.userId, AGENT_KINDS));
  });

  it("keeps an agent-admission consumer from a refused card answer until the run its hand-back opens is registered", async () => {
    const who = await stoppedAtCard("handback-ask");
    await leaveWaiting(who);
    const mark = consumers.events.length;
    consumers.slowNextAgent.add(who.userId);
    expect((await answer(who, "not-this-card")).status).toBe(404);
    await until(() => eventIndex(mark, (e) => e.userId === who.userId && e.kind === "agent" && e.op === "register") >= 0);
    await untilIdle(who.conversationId);
    const admission = eventIndex(mark, (e) => e.userId === who.userId && e.kind === "agent-admission" && e.op === "register");
    const run = eventIndex(mark, (e) => e.userId === who.userId && e.kind === "agent" && e.op === "register");
    expect(admission, "the card answer registered no agent-admission consumer").toBeGreaterThanOrEqual(0);
    expect(run).toBeGreaterThan(admission);
    expect(agentGaps(who.userId, admission, run)).toEqual([]);
    // The queued message's turn closes the waiting card, as every new message does (conversation-message.repo.ts).
    expect(await cardStatus(who.conversationId, "handback-ask")).toBe("success");
    await until(() => allReleased(who.userId, AGENT_KINDS));
  });
});
