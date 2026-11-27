// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The completion outbox (inner#2072 design 4.1, state table F1).
 *
 * One Durable Object class, `CompletionOutbox`, holds the completion messages
 * the Worker's sources write: the worker service pulls the shared one
 * (`idFromName("completions")`), each server process pulls its own inbox
 * (`idFromName("completions:server:<process id>")`). Sources append through
 * RPC; our services pull and acknowledge through `POST /completions/pull` and
 * `POST /completions/ack`, whose fields follow the Cloudflare Queues pull API
 * (`lease_id`, `visibility_timeout_ms`, `acks`, `retries`).
 *
 * Every case uses an inbox of its own (a fresh process uuid), because the pool
 * keeps Durable Object storage across cases (`isolatedStorage: false`).
 */

import { env, createExecutionContext, runInDurableObject } from "cloudflare:test";
import { describe, expect, it } from "vitest";

import * as entry from "@ingest/index.js";
import worker from "@ingest/index.js";

/** The outbox RPC surface a source writes through. */
interface OutboxRpc {
  append(dedupeKey: string, body: unknown): Promise<void>;
}

/** One pulled message, as the pull route answers it. */
interface Pulled {
  lease_id: string;
  id: string;
  timestamp_ms: number;
  attempts: number;
  body: unknown;
}

/**
 * The outbox namespace the Worker binds as `COMPLETIONS`.
 * @returns The namespace.
 */
function outboxes(): DurableObjectNamespace {
  return (env as unknown as { COMPLETIONS: DurableObjectNamespace }).COMPLETIONS;
}

/**
 * The stub for one named outbox.
 * @param name - The outbox name.
 * @returns Its RPC stub.
 */
function outbox(name: string): OutboxRpc {
  const namespace = outboxes();
  return namespace.get(namespace.idFromName(name)) as unknown as OutboxRpc;
}

/**
 * A server-process inbox nothing else in this file uses.
 * @returns Its outbox name.
 */
function freshInbox(): string {
  return `completions:server:${crypto.randomUUID()}`;
}

/**
 * A completion body as a source writes it.
 * @param n - Tells bodies apart.
 * @returns The body.
 */
function body(n: number): Record<string, unknown> {
  return {
    kind: "mini_tool",
    waiter: { queue: "tasks", jobId: `job-${n}` },
    objectId: `task:${n}`,
    source: "do-test",
    status: "done",
  };
}

/**
 * Send one request to the Worker.
 * @param path - The path.
 * @param payload - The JSON body.
 * @param withSecret - Whether it carries our secret.
 * @returns The response.
 */
async function call(path: string, payload: unknown, withSecret = true): Promise<Response> {
  const headers = new Headers({ "content-type": "application/json" });
  if (withSecret) headers.set("x-ingest-secret", env.INGEST_SHARED_SECRET);
  return worker.fetch(
    new Request(`https://ingest.example.com${path}`, { method: "POST", headers, body: JSON.stringify(payload) }),
    env,
    createExecutionContext(),
  );
}

/**
 * Pull from one outbox.
 * @param name - The outbox name.
 * @param options - Pull options.
 * @param options.batch - `batch_size`.
 * @param options.visibilityMs - `visibility_timeout_ms`.
 * @param options.waitMs - `wait_ms`.
 * @returns The pulled messages.
 */
async function pull(
  name: string,
  { batch = 10, visibilityMs = 60_000, waitMs = 0 }: { batch?: number; visibilityMs?: number; waitMs?: number } = {},
): Promise<Pulled[]> {
  const res = await call("/completions/pull", {
    outbox: name,
    batch_size: batch,
    visibility_timeout_ms: visibilityMs,
    wait_ms: waitMs,
  });
  expect(res.status).toBe(200);
  const answer = await res.json<{ messages: Pulled[] }>();
  return answer.messages;
}

/**
 * Acknowledge or retry under the given leases.
 * @param name - The outbox name.
 * @param acks - Leases to acknowledge.
 * @param retries - Leases to retry, with their delays.
 * @returns The response.
 */
async function ack(
  name: string,
  acks: string[],
  retries: { lease_id: string; delay_ms: number }[] = [],
): Promise<Response> {
  return call("/completions/ack", { outbox: name, acks: acks.map((lease_id) => ({ lease_id })), retries });
}

/**
 * Wait real time.
 * @param ms - How long.
 * @returns Nothing, once it has passed.
 */
function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

describe("the CompletionOutbox class", () => {
  it("is exported from the Worker's entry, so wrangler can bind it", () => {
    expect(typeof (entry as Record<string, unknown>)["CompletionOutbox"]).toBe("function");
  });
});

describe("POST /completions/pull", () => {
  it("refuses a caller without our secret", async () => {
    const res = await call(
      "/completions/pull",
      { outbox: freshInbox(), batch_size: 1, visibility_timeout_ms: 1_000, wait_ms: 0 },
      false,
    );
    expect(res.status).toBe(401);
  });

  it("refuses a body that is not a pull request", async () => {
    const res = await call("/completions/pull", { outbox: "../other", batch_size: 1, visibility_timeout_ms: 1_000, wait_ms: 0 });
    expect(res.status).toBe(400);
  });

  it("answers an empty outbox with no messages at once when wait_ms is 0", async () => {
    await expect(pull(freshInbox())).resolves.toEqual([]);
  });

  it("hands back an appended message under a lease with its body unchanged", async () => {
    const name = freshInbox();
    await outbox(name).append("src-a:1", body(1));

    const [message, ...rest] = await pull(name);

    expect(rest).toEqual([]);
    expect(message?.body).toEqual(body(1));
    expect(typeof message?.lease_id).toBe("string");
    expect(message?.lease_id.length).toBeGreaterThan(0);
    expect(message?.attempts).toBeGreaterThanOrEqual(1);
  });

  it("does not hand a leased message out again while its lease stands", async () => {
    const name = freshInbox();
    await outbox(name).append("src-a:1", body(1));

    expect(await pull(name, { visibilityMs: 60_000 })).toHaveLength(1);
    await expect(pull(name)).resolves.toEqual([]);
  });

  it("hands the same message back after its lease expires, under a new lease and with attempts + 1", async () => {
    const name = freshInbox();
    await outbox(name).append("src-a:1", body(1));

    const [first] = await pull(name, { visibilityMs: 100 });
    await sleep(300);
    const [second] = await pull(name, { visibilityMs: 100 });

    expect(second?.id).toBe(first?.id);
    expect(second?.body).toEqual(body(1));
    expect(second?.lease_id).not.toBe(first?.lease_id);
    expect(second?.attempts).toBe((first?.attempts ?? 0) + 1);
  });

  it("hands messages back in the order they were appended, at most batch_size at a time", async () => {
    const name = freshInbox();
    for (const n of [1, 2, 3, 4, 5]) await outbox(name).append(`src-a:${n}`, body(n));

    const firstBatch = await pull(name, { batch: 3 });
    const secondBatch = await pull(name, { batch: 3 });

    expect(firstBatch.map((message) => message.body)).toEqual([body(1), body(2), body(3)]);
    expect(secondBatch.map((message) => message.body)).toEqual([body(4), body(5)]);
  });

  it("keeps each outbox's messages to itself", async () => {
    const mine = freshInbox();
    const other = freshInbox();
    await outbox(mine).append("src-a:1", body(1));

    await expect(pull(other)).resolves.toEqual([]);
    expect((await pull(mine)).map((message) => message.body)).toEqual([body(1)]);
  });

  it("holds an empty pull and answers with a message appended while it waits", async () => {
    const name = freshInbox();
    const waiting = pull(name, { waitMs: 10_000 });
    await sleep(200);
    await outbox(name).append("src-a:1", body(1));

    expect((await waiting).map((message) => message.body)).toEqual([body(1)]);
  });
});

describe("a held pull and a message that becomes visible again", () => {
  // A pull holding an empty outbox is woken by an append. A message that
  // already stands becomes visible again without an append: its lease runs
  // out, or the delay of a retry passes. The held pull must hand it back then,
  // not when its own wait_ms ends. The pull is raced against a few seconds
  // that are far shorter than its wait_ms, so a pull that only an append
  // wakes loses the race and the case names what it got.
  const HELD_MS = 30_000;
  const WITHIN_MS = 5_000;

  /**
   * Race a held pull against a few seconds.
   * @param waiting - The held pull.
   * @returns The pulled bodies, or "still holding" when the time ran out first.
   */
  async function raced(waiting: Promise<Pulled[]>): Promise<unknown[] | "still holding"> {
    const held = sleep(WITHIN_MS).then(() => "still holding" as const);
    const answer = await Promise.race([waiting, held]);
    return answer === "still holding" ? answer : answer.map((message) => message.body);
  }

  it("hands a held pull the message whose lease ran out while it waited", async () => {
    const name = freshInbox();
    await outbox(name).append("src-a:1", body(1));
    expect(await pull(name, { visibilityMs: 300 })).toHaveLength(1);

    const answer = await raced(pull(name, { waitMs: HELD_MS }));

    expect(answer).toEqual([body(1)]);
  });

  it("hands a held pull the message whose retry delay passed while it waited", async () => {
    const name = freshInbox();
    await outbox(name).append("src-a:1", body(1));
    const [leased] = await pull(name, { visibilityMs: 60_000 });
    await ack(name, [], [{ lease_id: leased?.lease_id ?? "", delay_ms: 300 }]);

    const answer = await raced(pull(name, { waitMs: HELD_MS }));

    expect(answer).toEqual([body(1)]);
  });
});

describe("POST /completions/ack", () => {
  it("refuses a caller without our secret", async () => {
    const res = await call("/completions/ack", { outbox: freshInbox(), acks: [], retries: [] }, false);
    expect(res.status).toBe(401);
  });

  it("refuses a body that is not an ack request", async () => {
    const res = await call("/completions/ack", { outbox: freshInbox(), acks: "all" });
    expect(res.status).toBe(400);
  });

  it("removes a message acknowledged under its current lease", async () => {
    const name = freshInbox();
    await outbox(name).append("src-a:1", body(1));
    const [message] = await pull(name, { visibilityMs: 100 });

    const res = await ack(name, [message?.lease_id ?? ""]);
    await sleep(300);

    expect(res.ok).toBe(true);
    await expect(pull(name)).resolves.toEqual([]);
  });

  it("ignores an ack under a lease that is no longer current", async () => {
    const name = freshInbox();
    await outbox(name).append("src-a:1", body(1));
    const [stale] = await pull(name, { visibilityMs: 100 });
    await sleep(300);
    const [current] = await pull(name, { visibilityMs: 100 });

    const res = await ack(name, [stale?.lease_id ?? ""]);
    await sleep(300);
    const [again] = await pull(name);

    expect(res.ok).toBe(true);
    expect(again?.id).toBe(current?.id);
    expect(again?.attempts).toBe((current?.attempts ?? 0) + 1);
  });

  it("ignores a retry under a lease that is no longer current", async () => {
    const name = freshInbox();
    await outbox(name).append("src-a:1", body(1));
    const [stale] = await pull(name, { visibilityMs: 100 });
    await sleep(300);
    await pull(name, { visibilityMs: 60_000 });

    await ack(name, [], [{ lease_id: stale?.lease_id ?? "", delay_ms: 0 }]);

    // The current lease still stands, so the stale retry released nothing.
    await expect(pull(name)).resolves.toEqual([]);
  });

  it("puts a message retried under its current lease back once its delay has passed", async () => {
    const name = freshInbox();
    await outbox(name).append("src-a:1", body(1));
    const [leased] = await pull(name, { visibilityMs: 60_000 });

    const res = await ack(name, [], [{ lease_id: leased?.lease_id ?? "", delay_ms: 0 }]);
    const [again] = await pull(name, { visibilityMs: 60_000 });

    expect(res.ok).toBe(true);
    expect(again?.id).toBe(leased?.id);
  });

  it("keeps a message retried with a delay out of pulls until that delay has passed", async () => {
    const name = freshInbox();
    await outbox(name).append("src-a:1", body(1));
    const [leased] = await pull(name, { visibilityMs: 60_000 });

    await ack(name, [], [{ lease_id: leased?.lease_id ?? "", delay_ms: 60_000 }]);

    await expect(pull(name)).resolves.toEqual([]);
  });
});

describe("appending under a dedupe key", () => {
  it("keeps one message per dedupe key while that message stands, the first one written", async () => {
    const name = freshInbox();
    await outbox(name).append("src-a:1", body(1));
    await outbox(name).append("src-a:1", body(99));

    expect((await pull(name)).map((message) => message.body)).toEqual([body(1)]);
  });

  it("does not add a second message for a key whose message is leased", async () => {
    const name = freshInbox();
    await outbox(name).append("src-a:1", body(1));
    const [leased] = await pull(name, { visibilityMs: 100 });
    await outbox(name).append("src-a:1", body(1));
    await sleep(300);

    const again = await pull(name);
    expect(again).toHaveLength(1);
    expect(again[0]?.id).toBe(leased?.id);
  });

  it("keeps messages under different keys apart", async () => {
    const name = freshInbox();
    await outbox(name).append("src-a:1", body(1));
    await outbox(name).append("src-a:2", body(2));
    await outbox(name).append("src-b:1", body(3));

    expect(await pull(name)).toHaveLength(3);
  });

  it("takes a key again once its message was acknowledged, so a source's retry after the ack is delivered", async () => {
    const name = freshInbox();
    await outbox(name).append("src-a:1", body(1));
    const [first] = await pull(name);
    await ack(name, [first?.lease_id ?? ""]);

    await outbox(name).append("src-a:1", body(1));

    expect((await pull(name)).map((message) => message.body)).toEqual([body(1)]);
  });
});

describe("storage", () => {
  it("keeps its messages in the object's SQLite storage", async () => {
    const name = freshInbox();
    await outbox(name).append("src-a:1", body(1));

    const namespace = outboxes();
    const rows = await runInDurableObject(namespace.get(namespace.idFromName(name)), (_instance, state) =>
      state.storage.sql.exec("SELECT dedupe_key FROM messages").toArray(),
    );
    expect(rows).toEqual([{ dedupe_key: "src-a:1" }]);
  });
});
