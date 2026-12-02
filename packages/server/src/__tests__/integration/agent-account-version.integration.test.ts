// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import type * as DomainModule from "@breatic/domain";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, inject, it, vi } from "vitest";

const script = vi.hoisted(() => ({
  calls: 0, toolCalls: 0, aborted: false, hold: false, mode: "text",
  beforeReply: undefined as (() => Promise<void>) | undefined,
  toolAction: undefined as (() => Promise<void>) | undefined,
  modelSignal: undefined as AbortSignal | undefined,
  onAccepted: undefined as ((upload: { uploadId: string; deadlineAt: number; toolCallId?: string }) => void) | undefined,
  release: (): void => {},
}));
vi.mock("@server/agent/save-to-storage.js", () => ({ saveToStorageFor: (who: { onAccepted?: typeof script.onAccepted }) => {
  script.onAccepted = who.onAccepted;
  return async () => { throw new Error("This test drives only the original callback boundary"); };
} }));
vi.mock("@breatic/domain", async (original) => {
  const actual = await original<typeof DomainModule>();
  const { assemblyProvider, fakeProvider } = await import("../helpers/fake-provider.js");
  const { MockLanguageModelV4 } = await import("ai/test");
  const { FINISHED, FINISHED_ASKING_FOR_A_TOOL } = await import("../helpers/model-double.js");
  const { tool } = await import("ai"); const { z } = await import("zod");
  actual.initProvider(assemblyProvider());
  return { ...actual,
    buildAgentConfig: async (request: Parameters<typeof actual.buildAgentConfig>[0]) => {
      const configured = await actual.buildAgentConfig(request);
      const execute = async (): Promise<string> => { script.toolCalls += 1; await script.toolAction?.(); return "done"; };
      return { ...configured, tools: { ...configured.tools,
        account_probe: tool({ inputSchema: z.object({}), execute }),
        save_image: tool({ inputSchema: z.object({ url: z.string() }), execute }),
      } };
    },
    provider: fakeProvider(() => new MockLanguageModelV4({
    doStream: async (asked) => {
      script.calls += 1;
      script.modelSignal = asked.abortSignal;
      await script.beforeReply?.();
      if (script.mode !== "text") {
        const name = script.mode === "save" ? "save_image" : "account_probe";
        return { stream: new ReadableStream({ start(controller) {
          controller.enqueue({ type: "tool-call", toolCallId: "original-tool", toolName: name, input: script.mode === "save" ? '{"url":"https://example.test/image.png"}' : '{}' });
          controller.enqueue(FINISHED_ASKING_FOR_A_TOOL); controller.close();
        } }) };
      }
      return { stream: new ReadableStream({ start(controller) {
        controller.enqueue({ type: "text-start", id: "text" });
        controller.enqueue({ type: "text-delta", id: "text", delta: "accepted" });
        let ended = false;
        const finish = (): void => {
          if (ended) return; ended = true;
          controller.enqueue({ type: "text-end", id: "text" }); controller.enqueue(FINISHED); controller.close();
        };
        script.release = finish;
        asked.abortSignal?.addEventListener("abort", () => { script.aborted = true; finish(); }, { once: true });
        if (!script.hold || asked.abortSignal?.aborted === true) finish();
      } }) };
    },
  })) };
});

import { randomUUID } from "node:crypto";
import postgres from "postgres";
import type { Hono } from "hono";
import { closeAccountConsumers, startAccountConsumers, getRedis, initCore, loadLocales, requestAccountConsumerFreeze, sessionCookieName, setSession } from "@breatic/core";
import * as conversationService from "@server/modules/conversation/conversation.service.js";
import { settleAfterReply } from "@server/utils/after-reply.js";
import { seedOwner, send, keysOf } from "./chat-run-harness.js";

let sql: ReturnType<typeof postgres>;
let app: Hono;
beforeAll(async () => {
  initCore(process.env); loadLocales(); sql = postgres(inject("DATABASE_URL"), { max: 5 });
  app = (await import("@server/app.js")).createApp();
});
beforeEach(async () => { await startAccountConsumers(() => {}); });
afterEach(async () => {
  script.hold = false; script.release(); await settleAfterReply(); await closeAccountConsumers(); vi.restoreAllMocks();
  script.calls = 0; script.toolCalls = 0; script.aborted = false; script.hold = false; script.mode = "text";
  script.beforeReply = undefined; script.toolAction = undefined; script.modelSignal = undefined; script.onAccepted = undefined;
});
afterAll(async () => { await sql.end({ timeout: 1 }); });

/** Commit freeze at the same actor boundary as the real management service. */
async function freeze(userId: string, restore = false): Promise<void> {
  await sql.begin(async (tx) => {
    await tx`SELECT pg_advisory_xact_lock(hashtext(${`running-tasks:${userId}`}))`;
    await tx`UPDATE users SET frozen_at=now(),freeze_reason='Agent execution test',access_version=1 WHERE id=${userId}`;
  });
  if (restore) await sql`UPDATE users SET frozen_at=NULL,freeze_reason=NULL WHERE id=${userId}`;
}

describe("actual Agent routes and SDK against real account authority", () => {
  it("releases an ordinary SSE reader without stopping the producer and preserves a restored run during old-cutoff replay", async () => {
    const who = await seedOwner(sql, app); script.hold = true;
    await (await send(app, who)).text();
    await expect.poll(() => script.calls).toBe(1);
    const attached = await app.request(`/api/v1/chat/conversations/${who.conversationId}/stream`, { headers: { cookie: who.cookie } });
    const reader = attached.body!.getReader(); await reader.read(); await reader.cancel();
    expect(script.aborted).toBe(false);
    expect(await getRedis().get(keysOf(who.conversationId).active)).not.toBeNull();
    await freeze(who.userId);
    const control = { key: `bo-${randomUUID()}`, userId: who.userId, cutoffVersion: 1 };
    await expect.poll(async () => (await requestAccountConsumerFreeze(control)).status, { timeout: 10_000 }).toBe("completed");
    expect(script.aborted).toBe(true);
    await settleAfterReply();
    await sql`UPDATE users SET frozen_at=NULL,freeze_reason=NULL WHERE id=${who.userId}`;
    const token = randomUUID(); await setSession(getRedis(), token, who.userId);
    const restored = { ...who, cookie: `${sessionCookieName()}=${token}` };
    script.aborted = false;
    await (await send(app, restored)).text();
    await expect.poll(() => script.calls).toBe(2);
    const newRun = await getRedis().get(keysOf(who.conversationId).active);
    expect(newRun).not.toBeNull();
    expect((await requestAccountConsumerFreeze(control)).status).toBe("completed");
    expect(script.aborted).toBe(false);
    expect(await getRedis().get(keysOf(who.conversationId).active)).toBe(newRun);
    script.hold = false; script.release();
    await settleAfterReply();
  });
  it("rechecks the original account epoch at actual tool execution after a delayed model response", async () => {
    const who = await seedOwner(sql, app); script.mode = "probe";
    script.beforeReply = async () => { await freeze(who.userId, true); script.beforeReply = undefined; };
    const response = await send(app, who); await response.text(); await settleAfterReply();
    expect(script.calls).toBe(1);
    expect(script.toolCalls).toBe(0);
  });

  it("associates a late committed upload callback with the original stopped persisted tool", async () => {
    const who = await seedOwner(sql, app); script.mode = "save";
    let stopping: Promise<unknown> | undefined;
    script.toolAction = async () => {
      await freeze(who.userId);
      stopping = requestAccountConsumerFreeze({ key: `bo-${randomUUID()}`, userId: who.userId, cutoffVersion: 1 });
      await new Promise<void>((resolve) => {
        if (script.modelSignal?.aborted) resolve();
        else script.modelSignal?.addEventListener("abort", () => resolve(), { once: true });
      });
      throw script.modelSignal?.reason;
    };
    const response = await send(app, who); await response.text(); await settleAfterReply(); await stopping;
    expect(script.toolCalls).toBe(1);
    const [before] = await sql<{ id: string; parts: Array<Record<string, unknown>> }[]>`SELECT id,parts FROM conversation_messages WHERE conversation_id=${who.conversationId} AND role='assistant' AND deleted_at IS NULL`;
    const original = before!.parts.find((part) => part.toolCallId === "original-tool");
    expect(original).toMatchObject({ toolName: "save_image", status: "error" });
    expect(script.onAccepted).toBeTypeOf("function");
    script.onAccepted!({ uploadId: "url/original-committed.png", deadlineAt: 123456, toolCallId: "original-tool" });
    await settleAfterReply();
    const [after] = await sql<{ parts: Array<Record<string, unknown>> }[]>`SELECT parts FROM conversation_messages WHERE id=${before!.id}`;
    expect(after!.parts.find((part) => part.toolCallId === "original-tool")).toEqual({ ...original, acceptedUploads: [{ uploadId: "url/original-committed.png", deadlineAt: 123456 }] });
  });

  it("cannot admit a message using an old HTTP identity after freeze and restoration", async () => {
    const who = await seedOwner(sql, app);
    let arrived!: () => void; let resume!: () => void;
    const entered = new Promise<void>((resolve) => { arrived = resolve; });
    const wait = new Promise<void>((resolve) => { resume = resolve; });
    const original = conversationService.assertWritable;
    vi.spyOn(conversationService, "assertWritable").mockImplementationOnce(async (...args) => { arrived(); await wait; return original(...args); });
    const response = send(app, who);
    try { await entered; await freeze(who.userId, true); } finally { resume(); }
    const result = await response; await result.text();
    expect(script.calls).toBe(0);
    expect(await getRedis().lrange(keysOf(who.conversationId).queue, 0, -1)).toEqual([]);
    expect((await getRedis().get(keysOf(who.conversationId).active))).toBeNull();
  });

  it("stops the exact running model, ends its SSE reader, and never starts the queued old turn", async () => {
    const who = await seedOwner(sql, app); script.hold = true;
    const first = await send(app, who); expect(first.status).toBe(200); await first.text();
    await expect.poll(() => script.calls).toBe(1);
    const queued = await send(app, who); await queued.text();
    const attached = await app.request(`/api/v1/chat/conversations/${who.conversationId}/stream`, { headers: { cookie: who.cookie } });
    expect(attached.status).toBe(200);
    const reader = attached.body!.getReader(); await reader.read();
    await freeze(who.userId);
    const control = { key: `bo-${randomUUID()}`, userId: who.userId, cutoffVersion: 1 };
    await expect.poll(async () => (await requestAccountConsumerFreeze(control)).status, { timeout: 10_000 }).toBe("completed");
    expect(script.aborted).toBe(true);
    expect(script.calls).toBe(1);
    expect(await getRedis().lrange(keysOf(who.conversationId).queue, 0, -1)).toEqual([]);
    let done = false;
    for (let count = 0; count < 30 && !done; count += 1) done = (await reader.read()).done;
    expect(done).toBe(true);
  });
});
