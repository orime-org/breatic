// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { getRedis, initCore } from "@breatic/core";
import { discardAccountAgentQueuesBefore } from "@server/agent/account-queue-effects.js";
import { chatQueueKeys, createChatQueue } from "@server/modules/chat-queue/chat-queue.service.js";
import { waitUntilBlockedOn } from "./lock-probe.js";
import { attachAcceptedUpload } from "@server/modules/conversation/conversation-message.repo.js";
import { conversationRepo } from "@breatic/domain";
let sql: ReturnType<typeof postgres>;
beforeAll(() => { initCore(process.env); sql = postgres(inject("DATABASE_URL"), { max: 2 }); });
afterAll(async () => { await sql.end({ timeout: 1 }); });

describe("account queue owner enumeration", () => {
  it("continues beyond a full owner page and records first and late-page query plans", async () => {
    const actor = randomUUID();
    await sql`INSERT INTO users(id,email,access_version) VALUES(${actor},${`${actor}@example.test`},1)`;
    const ids = Array.from({ length: 10_105 }, () => randomUUID()).sort();
    const lateCursor = ids[10_099]!;
    await sql`INSERT INTO conversations ${sql(ids.map((id) => ({ id, user_id: actor, role_preset: "general", role_prompt: "" })))}`;
    const queue = createChatQueue(getRedis());
    const last = ids.at(-1)!;
    const old = { id: randomUUID(), userId: actor, accessVersion: 0, acceptLanguage: "en", sentAt: new Date().toISOString(), message: "old", attached_chips: [] };
    const fresh = { ...old, id: randomUUID(), accessVersion: 1, message: "restored" };
    await queue.enqueue(last, old); await queue.enqueue(last, fresh);
    try {
      expect(await conversationRepo.listAccountConversationIds(actor, { limit: 100 })).toEqual(ids.slice(0, 100));
      expect(await conversationRepo.listAccountConversationIds(actor, { afterId: lateCursor, limit: 100 })).toEqual(ids.slice(10_100));
      await sql`ANALYZE conversations`;
      const first = await sql`EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) SELECT id FROM conversations WHERE user_id=${actor} ORDER BY id LIMIT 100`;
      const late = await sql`EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) SELECT id FROM conversations WHERE user_id=${actor} AND id > ${lateCursor}::uuid ORDER BY id LIMIT 100`;
      writeFileSync(join(tmpdir(), `backoffice189-account-owner-plans-${process.pid}.json`), JSON.stringify({ pid: process.pid, first, late }, null, 2));
      await discardAccountAgentQueuesBefore(actor, 1);
      expect((await queue.pending(last)).map((item) => item.id)).toEqual([fresh.id]);
    } finally { await queue.clear(last); }
  });
  it("reads all actor conversation ids including residual deleted owners and excludes other actors", async () => {
    const actor = randomUUID(); const other = randomUUID();
    await sql`INSERT INTO users(id,email) VALUES(${actor},${`${actor}@example.test`}),(${other},${`${other}@example.test`})`;
    const live = randomUUID(); const gone = randomUUID(); const foreign = randomUUID();
    await sql`INSERT INTO conversations(id,user_id,deleted_at,role_preset,role_prompt) VALUES(${live},${actor},NULL,'general',''),(${gone},${actor},now(),'general',''),(${foreign},${other},NULL,'general','')`;
    expect((await conversationRepo.listAccountConversationIds(actor)).sort()).toEqual([live, gone].sort());
    expect(await conversationRepo.listAccountConversationIds(randomUUID())).toEqual([]);
  });
});

describe("late original accepted upload association", () => {
  it("serializes two late facts on the original message row without replacing either fact", async () => {
    const userId = randomUUID(); const c = randomUUID(); const replyId = randomUUID();
    await sql`INSERT INTO users(id,email) VALUES(${userId},${`${userId}@example.test`})`;
    await sql`INSERT INTO conversations(id,user_id,role_preset,role_prompt) VALUES(${c},${userId},'general','')`;
    const part = { type: "tool", toolName: "save_image", toolCallId: "original", input: {}, status: "success", output: { storageKey: "original-result" } };
    await sql`INSERT INTO conversation_messages(id,conversation_id,user_id,role,turn_index,seq,parts) VALUES(${replyId},${c},${userId},'assistant',1,1,${sql.json([part])})`;
    let entered!: () => void; let release!: () => void;
    const held = new Promise<void>((resolve) => { entered = resolve; });
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const blocker = sql.begin(async (tx) => { await tx`SELECT id FROM conversation_messages WHERE id=${replyId} FOR UPDATE`; entered(); await gate; });
    await held;
    const first = { uploadId: "first-original-grant", deadlineAt: 123456 };
    const second = { uploadId: "second-original-grant", deadlineAt: 234567 };
    const updates = Promise.all([attachAcceptedUpload(replyId, "original", first), attachAcceptedUpload(replyId, "original", second)]);
    try { await waitUntilBlockedOn(sql, ["conversation_messages", "for update"], 2); }
    finally { release(); await blocker; await updates; }
    const [saved] = await sql<{ parts: { acceptedUploads: unknown[] }[]; for_model: unknown }[]>`SELECT parts,for_model FROM conversation_messages WHERE id=${replyId}`;
    expect(saved!.parts[0]).toEqual({ ...part, acceptedUploads: expect.arrayContaining([first, second]) });
    expect(saved!.parts[0]!.acceptedUploads).toHaveLength(2);
    expect(saved!.for_model).toBeNull();
  });
  it("idempotently appends grant metadata to the original persisted tool and preserves its stopped outcome", async () => {
    const userId = randomUUID(); const c = randomUUID(); const replyId = randomUUID();
    await sql`INSERT INTO users(id,email) VALUES(${userId},${`${userId}@example.test`})`;
    await sql`INSERT INTO conversations(id,user_id,role_preset,role_prompt) VALUES(${c},${userId},'general','')`;
    const oldPart = { type: "tool", toolName: "save_image", toolCallId: "original", input: { url: "https://example.test/image" }, status: "error", failure: { kind: "user_aborted", forModel: "The Agent wait stopped.", userKey: "chat.tool.unfinished" } };
    const originalMessages = [{ role: 'tool', content: [{ type: 'tool-result', toolCallId: 'original', toolName: 'save_image', output: { type: 'error-text', value: 'The Agent wait stopped.' } }] }];
    await sql`INSERT INTO conversation_messages(id,conversation_id,user_id,role,turn_index,seq,parts,for_model) VALUES(${replyId},${c},${userId},'assistant',1,1,${sql.json([oldPart])},${sql.json({ prefixHash: 'original', turnTokens: 0, endTokens: 0, messages: originalMessages })})`;
    const upload = { uploadId: "url/original-grant.png", deadlineAt: 123456 };
    expect(await attachAcceptedUpload(replyId, "original", upload)).toBe(true);
    expect(await attachAcceptedUpload(replyId, "original", upload)).toBe(true);
    expect(await attachAcceptedUpload(replyId, "other", upload)).toBe(false);
    const [saved] = await sql<{ parts: unknown[]; for_model: { messages: unknown[] } }[]>`SELECT parts,for_model FROM conversation_messages WHERE id=${replyId}`;
    expect(saved!.parts).toEqual([{ ...oldPart, acceptedUploads: [upload] }]);
    expect(saved!.for_model.messages.slice(0, 1)).toEqual(originalMessages);
    expect(saved!.for_model.messages).toHaveLength(2);
    expect(JSON.stringify(saved!.for_model.messages.at(-1))).toContain(upload.uploadId);
    await sql`UPDATE conversation_messages SET deleted_at=now() WHERE id=${replyId}`;
    expect(await attachAcceptedUpload(replyId, "original", upload)).toBe(false);
  });
});

describe("account Agent queue cleanup actor ordering", () => {
  it("waits on the same actor lock and preserves restored new-epoch work", async () => {
    const userId = randomUUID(); const c = randomUUID(); const queue = createChatQueue(getRedis());
    await sql`INSERT INTO users(id,email,frozen_at,freeze_reason,access_version) VALUES(${userId},${`${userId}@example.test`},now(),'fixture freeze',1)`;
    await sql`INSERT INTO conversations(id,user_id,role_preset,role_prompt) VALUES(${c},${userId},'general','')`;
    const old = { id: randomUUID(), userId, accessVersion: 0, acceptLanguage: "en", sentAt: new Date().toISOString(), message: "old", attached_chips: [] };
    const fresh = { ...old, id: randomUUID(), accessVersion: 1, message: "restored" };
    await queue.enqueue(c, old); await queue.enqueue(c, fresh);
    let entered!: () => void; let release!: () => void;
    const held = new Promise<void>((resolve) => { entered = resolve; });
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const blocker = sql.begin(async (tx) => { await tx`SELECT pg_advisory_xact_lock(hashtext(${`running-tasks:${userId}`}))`; entered(); await gate; });
    await held;
    const clearing = discardAccountAgentQueuesBefore(userId, 1);
    try {
      await waitUntilBlockedOn(sql, ["pg_advisory_xact_lock", "hashtext"]);
      expect((await queue.pending(c)).map((value) => value.id)).toEqual([old.id, fresh.id]);
    } finally { release(); await blocker; }
    await clearing;
    expect((await queue.pending(c)).map((value) => value.id)).toEqual([fresh.id]);
    expect(await getRedis().get(chatQueueKeys(c).active)).toBeNull();
    await queue.clear(c);
  });
});
