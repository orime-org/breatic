// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import fc from "fast-check";
import { getRedis, initCore } from "@breatic/core";
import { createChatQueue, chatQueueKeys, type QueueItem } from "../chat-queue.service.js";

initCore(process.env);
const conversations: string[] = [];
const userId = randomUUID();
const queue = createChatQueue(getRedis());
afterEach(async () => { for (const id of conversations.splice(0)) await queue.clear(id); });

/** A new accepted message whose account epoch cannot be silently upgraded. */
function item(version: number): QueueItem & { accessVersion: number } {
  return { id: randomUUID(), userId, accessVersion: version, sentAt: new Date().toISOString(), acceptLanguage: "en", message: "words", attached_chips: [] };
}
/** One isolated Redis queue that teardown always owns. */
function conversation(): string { const id = randomUUID(); conversations.push(id); return id; }

describe("account-version cleanup through real queue Lua scripts", () => {
  it("keeps active identity leased and retains a long-waiting new-epoch card after that lease expires", async () => {
    const c = conversation();
    const queued = await queue.enqueue(c, item(1));
    expect(queued.status).toBe("start");
    expect(await getRedis().pttl(chatQueueKeys(c).identity)).toBeGreaterThan(0);
    await queue.clear(c);
    await queue.resume(c, "new-card-run", { userId, accessVersion: 1 });
    await queue.settle(c, "new-card-run", { kind: "awaiting", toolCallId: "new-card" });
    await getRedis().del(chatQueueKeys(c).identity);
    await queue.discardBefore(c, userId, 1);
    expect(await queue.peek(c)).toMatchObject({ awaiting: true, active: null });
    expect(await queue.resume(c, "resume-card", { userId, accessVersion: 1 })).toEqual({ status: "start", awaiting: "new-card" });
  });

  it("discards old taken/waiting work and cannot remove a restored new run on replay", async () => {
    const c = conversation(); const old = item(0); const next = item(1);
    const first = await queue.enqueue(c, old); expect(first.status).toBe("start");
    if (first.status !== "start") throw new Error("Expected the first run");
    await queue.head(c, first.runId);
    await queue.enqueue(c, next);
    await queue.discardBefore(c, userId, 1);
    expect(await getRedis().lrange(chatQueueKeys(c).taken, 0, -1)).toEqual([]);
    expect((await queue.pending(c)).map((value) => value.id)).toEqual([next.id]);
    expect((await queue.peek(c)).active).toBeNull();
    const fresh = await queue.claim(c); expect(fresh.status).toBe("start");
    if (fresh.status !== "start") throw new Error("Expected restored work");
    await queue.discardBefore(c, userId, 1);
    expect((await queue.peek(c)).active).toBe(fresh.runId);
    expect((await queue.head(c, fresh.runId)).map((value) => value.id)).toEqual([next.id]);
  });

  it("clears an old awaiting card but preserves a restored card under the same late cutoff", async () => {
    const c = conversation();
    await queue.resume(c, "old", { userId, accessVersion: 0 });
    await queue.settle(c, "old", { kind: "awaiting", toolCallId: "old-card" });
    await queue.discardBefore(c, userId, 1);
    expect((await queue.peek(c)).awaiting).toBe(false);
    await queue.resume(c, "new", { userId, accessVersion: 1 });
    await queue.settle(c, "new", { kind: "awaiting", toolCallId: "new-card" });
    await queue.discardBefore(c, userId, 1);
    expect((await queue.peek(c)).awaiting).toBe(true);
  });

  it("preserves generated new-epoch order and handles a legacy missing version as zero", async () => {
    await fc.assert(fc.asyncProperty(fc.array(fc.integer({ min: 0, max: 3 }), { minLength: 1, maxLength: 6 }), fc.integer({ min: 1, max: 3 }), async (versions, cutoff) => {
      const c = conversation(); const all = versions.map(item);
      for (const message of all) await queue.enqueue(c, message);
      const legacy = item(0); const { accessVersion: _version, ...old } = legacy;
      await getRedis().rpush(chatQueueKeys(c).queue, JSON.stringify(old));
      await queue.discardBefore(c, userId, cutoff);
      expect((await queue.pending(c)).map((value) => value.id)).toEqual(all.filter((value) => value.accessVersion >= cutoff).map((value) => value.id));
    }), { seed: 2264, numRuns: 24 });
  });
});
