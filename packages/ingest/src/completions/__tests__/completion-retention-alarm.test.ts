// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The outbox cleans itself (inner#2072 design 4.1 "保留", 4.4 last paragraph, F1
 * "保留到期" column).
 *
 * A message stays until it is acknowledged; `completion_retention_ms` only
 * clears messages nobody will pull any more, such as those in the inbox of a
 * server process that has exited. That inbox gets no pull and no call
 * from anyone, so the outbox must clean it on its own: the retention travels
 * with the source's write (ingest-side values come in with our requests,
 * 4.4), and an alarm the outbox sets deletes each message once it is older
 * than the retention it was written with.
 *
 * A server inbox expiring is the normal end of a process that exited. The
 * shared outbox (`completions`) is pulled by the worker service; a message it
 * still holds at expiry is one the worker never took, so deleting it is
 * reported at error level through `noteFailure`
 * (`ingest_completion_expired_unacked`, with the count and each deleted
 * message's `kind` and `objectId` as `messages`), which logs it and sends it
 * to Sentry.
 *
 * Writes go through `append(dedupeKey, body, retentionMs)`.
 */

import { env, createExecutionContext, runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";

import worker from "@ingest/index.js";
import { SHARED_COMPLETION_OUTBOX } from "@shared/upload/completion-waiter.js";

/** The outbox RPC surface a source writes through, with the retention it passes. */
interface OutboxRpc {
  append(dedupeKey: string, body: unknown, retentionMs: number): Promise<void>;
}

/**
 * The stub for one named outbox.
 * @param name - The outbox name.
 * @returns Its stub.
 */
function stubFor(name: string): DurableObjectStub {
  const namespace = (env as unknown as { COMPLETIONS: DurableObjectNamespace }).COMPLETIONS;
  return namespace.get(namespace.idFromName(name));
}

/**
 * A server-process inbox nothing else uses.
 * @returns Its outbox name.
 */
function freshInbox(): string {
  return `completions:server:${crypto.randomUUID()}`;
}

/**
 * A completion body.
 * @param n - Tells bodies apart.
 * @returns The body.
 */
function body(n: number): Record<string, unknown> {
  return {
    kind: "page_read",
    waiter: { inbox: "0198f0c2-1a2b-4c3d-8e4f-5a6b7c8d9e0f", key: `turn-${n}` },
    objectId: `turn-${n}`,
    source: `reader:${n}`,
    status: "done",
  };
}

/**
 * Pull every message from one outbox without waiting.
 * @param name - The outbox name.
 * @returns The bodies.
 */
async function pulledBodies(name: string): Promise<unknown[]> {
  const response = await worker.fetch(
    new Request("https://ingest.example.com/completions/pull", {
      method: "POST",
      headers: { "content-type": "application/json", "x-ingest-secret": env.INGEST_SHARED_SECRET },
      body: JSON.stringify({ outbox: name, batch_size: 100, visibility_timeout_ms: 60_000, wait_ms: 0 }),
    }),
    env,
    createExecutionContext(),
  );
  expect(response.status).toBe(200);
  const answer = await response.json<{ messages: { body: unknown }[] }>();
  return answer.messages.map((message) => message.body);
}

/**
 * Wait real time.
 * @param ms - How long.
 * @returns Nothing, once it has passed.
 */
function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

describe("retention by alarm", () => {
  it("sets an alarm when a message is appended with its retention", async () => {
    const name = freshInbox();
    const stub = stubFor(name);

    await (stub as unknown as OutboxRpc).append("src-a:1", body(1), 60_000);

    const alarm = await runInDurableObject(stub, (_instance, state) => state.storage.getAlarm());
    expect(alarm).not.toBeNull();
  });

  it("deletes a message older than its retention when the alarm runs, with nobody pulling or sweeping", async () => {
    const name = freshInbox();
    const stub = stubFor(name);
    await (stub as unknown as OutboxRpc).append("src-a:1", body(1), 200);
    await sleep(400);

    // Miniflare runs an alarm that has come due on its own, so by now it may
    // already have run and there is nothing left to trigger; run it here in
    // case it has not. Either way the alarm is the only thing that deleted
    // the message: a pull leases expired messages like any other, and nobody
    // swept.
    await runDurableObjectAlarm(stub);

    await expect(pulledBodies(name)).resolves.toEqual([]);
    const alarm = await runInDurableObject(stub, (_instance, state) => state.storage.getAlarm());
    expect(alarm).toBeNull();
  });

  it("keeps a message younger than its retention and sets the alarm again for it", async () => {
    const name = freshInbox();
    const stub = stubFor(name);
    await (stub as unknown as OutboxRpc).append("src-a:1", body(1), 200);
    await sleep(400);
    await (stub as unknown as OutboxRpc).append("src-a:2", body(2), 60_000);

    await runDurableObjectAlarm(stub);

    const alarm = await runInDurableObject(stub, (_instance, state) => state.storage.getAlarm());
    expect(alarm).not.toBeNull();
    await expect(pulledBodies(name)).resolves.toEqual([body(2)]);
  });
});

describe("expiry of unacknowledged messages", () => {
  let logged: MockInstance<typeof console.error>;

  beforeEach(() => {
    logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
  });

  afterEach(() => {
    // vitest 4 returns the spy already there, calls and all, when a method is
    // spied on again, so each case restores its own.
    logged.mockRestore();
  });

  /**
   * The noteFailure lines for expired, unacknowledged messages.
   * @returns Each line's context.
   */
  function expiredReports(): unknown[] {
    return logged.mock.calls.filter(([label]) => label === "ingest_completion_expired_unacked").map(([, ctx]) => ctx);
  }

  it("reports deleting messages the worker never took from the shared outbox, with their count", async () => {
    const stub = stubFor(SHARED_COMPLETION_OUTBOX);
    const run = crypto.randomUUID();
    await (stub as unknown as OutboxRpc).append(`src-${run}:1`, body(1), 200);
    await (stub as unknown as OutboxRpc).append(`src-${run}:2`, body(2), 200);
    await sleep(400);

    await runDurableObjectAlarm(stub);

    const reports = expiredReports();
    expect(reports.length).toBeGreaterThan(0);
    const counted = reports.reduce<number>((sum, ctx) => sum + ((ctx as { count?: number }).count ?? 0), 0);
    expect(counted).toBeGreaterThanOrEqual(2);
  });

  it("names each deleted message's kind and objectId in the report, read from its stored body", async () => {
    // The count alone says something was lost, not what; on-call needs the
    // task or turn each lost message belonged to. Chosen shape:
    // `messages: [{ kind, objectId }]`, one entry per deleted message.
    const stub = stubFor(SHARED_COMPLETION_OUTBOX);
    const run = crypto.randomUUID();
    const first = { ...body(1), kind: "mini_tool", waiter: { queue: "tasks", jobId: `job-${run}` }, objectId: `task:${run}` };
    const second = { ...body(2), objectId: `turn:${run}` };
    await (stub as unknown as OutboxRpc).append(`src-${run}:1`, first, 200);
    await (stub as unknown as OutboxRpc).append(`src-${run}:2`, second, 200);
    await sleep(400);

    await runDurableObjectAlarm(stub);

    expect(expiredReports().length).toBeGreaterThan(0);
    // The shared outbox is shared across this file's cases, so other cases'
    // messages may be named beside these two.
    const named = expiredReports().flatMap((ctx) => (ctx as { messages?: unknown[] }).messages ?? []);
    expect(named).toEqual(
      expect.arrayContaining([
        { kind: "mini_tool", objectId: `task:${run}` },
        { kind: "page_read", objectId: `turn:${run}` },
      ]),
    );
  });

  it("reports nothing when a server inbox's messages expire", async () => {
    const stub = stubFor(freshInbox());
    await (stub as unknown as OutboxRpc).append("src-a:1", body(1), 200);
    await sleep(400);

    await runDurableObjectAlarm(stub);

    expect(expiredReports()).toEqual([]);
  });
});
