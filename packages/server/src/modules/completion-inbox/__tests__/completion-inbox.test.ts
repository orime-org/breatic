// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The server process's completion inbox (inner#2072 design 4.1, 4.2 "server 收件箱",
 * 5.6 F5, 5.7 F6).
 *
 * Every server process pulls its own `CompletionOutbox` named
 * `completions:server:<process id>`, the process id being a fresh
 * `crypto.randomUUID()`. An Agent turn registers a wait key before it sends a
 * request, hands `{inbox, key}` to the far side as the waiter, and the inbox
 * hands every message carrying that key to the waiting turn, then acknowledges
 * it. A message nobody waits for is acknowledged at once. Pull errors do not
 * acknowledge anything; leased messages come back when their lease runs out.
 */

import { beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import type * as CoreModule from "@breatic/core";

const log = vi.hoisted(() => ({ warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() }));

vi.mock("@breatic/core", async (importOriginal) => ({
  ...(await importOriginal<typeof CoreModule>()),
  logger: log,
}));

const { createCompletionInbox } = await import("@server/modules/completion-inbox/completion-inbox.js");

const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/** The `completion_pull` figures, in the shape `config/worker.yaml` holds them. */
const SETTINGS = { batch_size: 10, visibility_timeout_ms: 60_000, wait_ms: 20_000, wake_retry_delay_ms: 1_000, error_backoff_ms: 1_000 };

/** One pulled entry, in the Queues pull-response shape the outbox answers with. */
interface Pulled {
  lease_id: string;
  id: string;
  timestamp_ms: number;
  attempts: number;
  body: unknown;
}

/** An in-memory transport whose pulls answer from a script. */
interface FakeTransport {
  pull: Mock;
  ack: Mock;
  /** Queue one pull answer. */
  answer: (messages: Pulled[]) => void;
}

/**
 * A transport that answers each pull with the next scripted batch, then with
 * nothing.
 * @returns The transport.
 */
function fakeTransport(): FakeTransport {
  const script: Pulled[][] = [];
  const pull = vi.fn(async () => ({ messages: script.shift() ?? [] }));
  const ack = vi.fn(async () => undefined);
  return { pull, ack, answer: (messages) => script.push(messages) };
}

let seq = 0;

/**
 * One pulled entry carrying a body.
 * @param body - The completion message body.
 * @returns The entry with a fresh lease id.
 */
function entry(body: unknown): Pulled {
  seq += 1;
  return { lease_id: `lease-${seq}`, id: `msg-${seq}`, timestamp_ms: 1_800_000_000_000 + seq, attempts: 1, body };
}

/**
 * A page-read completion for one wait key of one inbox.
 * @param inbox - The inbox id.
 * @param key - The wait key.
 * @param status - The outcome.
 * @returns The message body.
 */
function pageRead(inbox: string, key: string, status: "done" | "cancelled" = "done"): Record<string, unknown> {
  return { kind: "page_read", waiter: { inbox, key }, objectId: `req-${key}`, source: `do:reader:req-${key}`, status };
}

/**
 * Every lease id the transport acknowledged, across calls.
 * @param transport - The transport.
 * @returns The acknowledged lease ids.
 */
function ackedLeases(transport: FakeTransport): string[] {
  return transport.ack.mock.calls.flatMap((call) => (call[0] as { acks: Array<{ lease_id: string }> }).acks.map((a) => a.lease_id));
}

/**
 * Every lease id the transport was asked to retry, across calls.
 * @param transport - The transport.
 * @returns The retried lease ids.
 */
function retriedLeases(transport: FakeTransport): string[] {
  return transport.ack.mock.calls.flatMap((call) => ((call[0] as { retries?: Array<{ lease_id: string }> }).retries ?? []).map((r) => r.lease_id));
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("the inbox a server process pulls", () => {
  it("gives each process its own uuid inbox and pulls the outbox named after it", () => {
    const a = createCompletionInbox({ client: fakeTransport(), settings: SETTINGS });
    const b = createCompletionInbox({ client: fakeTransport(), settings: SETTINGS });

    expect(a.inboxId).toMatch(UUID_V4);
    expect(b.inboxId).toMatch(UUID_V4);
    expect(a.inboxId).not.toBe(b.inboxId);
    expect(a.outbox).toBe(`completions:server:${a.inboxId}`);
    expect(b.outbox).toBe(`completions:server:${b.inboxId}`);
  });

  it("pulls only its own outbox, with the configured batch, lease and long-poll wait", async () => {
    const transport = fakeTransport();
    const inbox = createCompletionInbox({ client: transport, settings: SETTINGS });

    await inbox.pullOnce();

    expect(transport.pull).toHaveBeenCalledTimes(1);
    expect(transport.pull.mock.calls[0]?.[0]).toEqual({
      outbox: `completions:server:${inbox.inboxId}`,
      batch_size: 10,
      visibility_timeout_ms: 60_000,
      wait_ms: 20_000,
    });
  });

  it("names a registered wait as the waiter {inbox, key} the far side carries back", () => {
    const inbox = createCompletionInbox({ client: fakeTransport(), settings: SETTINGS });

    const wait = inbox.register("turn-1:read-1");

    expect(wait.waiter).toEqual({ inbox: inbox.inboxId, key: "turn-1:read-1" });
  });
});

describe("handing a message to the turn that waits for it", () => {
  it("delivers a message to the wait registered under its key, then acknowledges its lease", async () => {
    const transport = fakeTransport();
    const inbox = createCompletionInbox({ client: transport, settings: SETTINGS });
    const wait = inbox.register("k1");
    const body = pageRead(inbox.inboxId, "k1");
    const pulled = entry(body);
    transport.answer([pulled]);

    const next = wait.next(Date.now() + 5_000);
    await inbox.pullOnce();

    await expect(next).resolves.toEqual(body);
    expect(ackedLeases(transport)).toEqual([pulled.lease_id]);
    expect(retriedLeases(transport)).toEqual([]);
  });

  it("keeps a message that arrives before the turn asks for it and returns it on the next call", async () => {
    const transport = fakeTransport();
    const inbox = createCompletionInbox({ client: transport, settings: SETTINGS });
    const wait = inbox.register("k1");
    const body = pageRead(inbox.inboxId, "k1");
    transport.answer([entry(body)]);

    await inbox.pullOnce();

    await expect(wait.next(Date.now() + 5_000)).resolves.toEqual(body);
  });

  it("returns several messages for one key in the order they were pulled", async () => {
    const transport = fakeTransport();
    const inbox = createCompletionInbox({ client: transport, settings: SETTINGS });
    const wait = inbox.register("k1");
    const first = { ...pageRead(inbox.inboxId, "k1"), status: "progress" };
    const second = pageRead(inbox.inboxId, "k1");
    transport.answer([entry(first), entry(second)]);

    await inbox.pullOnce();

    await expect(wait.next(Date.now() + 5_000)).resolves.toEqual(first);
    await expect(wait.next(Date.now() + 5_000)).resolves.toEqual(second);
  });

  it("gives several turns of one process each only the messages carrying their own key", async () => {
    const transport = fakeTransport();
    const inbox = createCompletionInbox({ client: transport, settings: SETTINGS });
    const one = inbox.register("turn-1:k");
    const two = inbox.register("turn-2:k");
    const forTwo = pageRead(inbox.inboxId, "turn-2:k");
    const forOne = pageRead(inbox.inboxId, "turn-1:k", "cancelled");
    transport.answer([entry(forTwo), entry(forOne)]);

    await inbox.pullOnce();

    await expect(one.next(Date.now() + 5_000)).resolves.toEqual(forOne);
    await expect(two.next(Date.now() + 5_000)).resolves.toEqual(forTwo);
    expect(ackedLeases(transport)).toHaveLength(2);
  });

  it("answers null once the given time passes with nothing delivered", async () => {
    const inbox = createCompletionInbox({ client: fakeTransport(), settings: SETTINGS });
    const wait = inbox.register("k1");

    await expect(wait.next(Date.now() + 30)).resolves.toBeNull();
  });

  it("stops waiting with the turn's stop reason when the turn is stopped", async () => {
    const inbox = createCompletionInbox({ client: fakeTransport(), settings: SETTINGS });
    const wait = inbox.register("k1");
    const stop = new AbortController();
    const reason = new Error("stopped by the user");

    const next = wait.next(Date.now() + 60_000, stop.signal);
    stop.abort(reason);

    await expect(next).rejects.toBe(reason);
  });
});

describe("messages nobody here waits for", () => {
  it("acknowledges a message whose key has no wait in this process, without delivering it", async () => {
    const transport = fakeTransport();
    const inbox = createCompletionInbox({ client: transport, settings: SETTINGS });
    const wait = inbox.register("k1");
    const stray = entry(pageRead(inbox.inboxId, "turn-that-ended"));
    transport.answer([stray]);

    await inbox.pullOnce();

    expect(ackedLeases(transport)).toEqual([stray.lease_id]);
    await expect(wait.next(Date.now() + 30)).resolves.toBeNull();
  });

  it("acknowledges a message for a key whose wait was closed, without delivering it", async () => {
    const transport = fakeTransport();
    const inbox = createCompletionInbox({ client: transport, settings: SETTINGS });
    const wait = inbox.register("k1");
    wait.close();
    const late = entry(pageRead(inbox.inboxId, "k1"));
    transport.answer([late]);

    await inbox.pullOnce();

    expect(ackedLeases(transport)).toEqual([late.lease_id]);
    const again = inbox.register("k2");
    await expect(again.next(Date.now() + 30)).resolves.toBeNull();
  });

  it("acknowledges and logs once a body that is not a completion message", async () => {
    const transport = fakeTransport();
    const inbox = createCompletionInbox({ client: transport, settings: SETTINGS });
    const junk = entry({ hello: "world" });
    transport.answer([junk]);

    await inbox.pullOnce();

    expect(ackedLeases(transport)).toEqual([junk.lease_id]);
    expect(log.warn.mock.calls.length + log.error.mock.calls.length).toBe(1);
  });

  it("acknowledges a message whose waiter is a queue or another inbox, without delivering it", async () => {
    const transport = fakeTransport();
    const inbox = createCompletionInbox({ client: transport, settings: SETTINGS });
    const wait = inbox.register("k1");
    const queued = entry({ ...pageRead(inbox.inboxId, "k1"), waiter: { queue: "tasks", jobId: "k1" } });
    const elsewhere = entry(pageRead("0198f0c2-1a2b-4c3d-8e4f-5a6b7c8d9e0f", "k1"));
    transport.answer([queued, elsewhere]);

    await inbox.pullOnce();

    expect(ackedLeases(transport).sort()).toEqual([queued.lease_id, elsewhere.lease_id].sort());
    await expect(wait.next(Date.now() + 30)).resolves.toBeNull();
  });
});

describe("pull failures and health", () => {
  it("acknowledges nothing and records the error when a pull fails, without throwing", async () => {
    const transport = fakeTransport();
    transport.pull.mockRejectedValueOnce(new Error("ingest answered 502"));
    const inbox = createCompletionInbox({ client: transport, settings: SETTINGS });

    await expect(inbox.pullOnce()).resolves.toBeUndefined();

    expect(transport.ack).not.toHaveBeenCalled();
    expect(inbox.info()).toEqual({ last_success_at: null, last_error: expect.stringContaining("ingest answered 502") });
    expect(log.warn.mock.calls.length + log.error.mock.calls.length).toBe(1);
  });

  it("reports when the last pull succeeded", async () => {
    const inbox = createCompletionInbox({ client: fakeTransport(), settings: SETTINGS });
    const before = Date.now();

    await inbox.pullOnce();

    const info = inbox.info();
    expect(info.last_error).toBeNull();
    expect(info.last_success_at).toBeGreaterThanOrEqual(before);
    expect(info.last_success_at).toBeLessThanOrEqual(Date.now());
  });
});

describe("running and stopping the loop", () => {
  it("pulls again after each pull while started", async () => {
    const transport = fakeTransport();
    const inbox = createCompletionInbox({ client: transport, settings: SETTINGS });

    inbox.start();
    await vi.waitFor(() => expect(transport.pull.mock.calls.length).toBeGreaterThanOrEqual(2));
    await inbox.stop();
  });

  it("cuts a long-poll pull short on stop and pulls no more", async () => {
    const transport = fakeTransport();
    let pullSignal: AbortSignal | undefined;
    transport.pull.mockImplementation(async (_request: unknown, signal?: AbortSignal) => {
      pullSignal = signal;
      await new Promise<void>((_resolve, reject) => {
        signal?.addEventListener("abort", () => reject(signal.reason), { once: true });
      });
      return { messages: [] };
    });
    const inbox = createCompletionInbox({ client: transport, settings: SETTINGS });

    inbox.start();
    await vi.waitFor(() => expect(transport.pull).toHaveBeenCalledTimes(1));
    await inbox.stop();

    expect(pullSignal?.aborted).toBe(true);
    const calls = transport.pull.mock.calls.length;
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(transport.pull.mock.calls.length).toBe(calls);
    expect(transport.ack).not.toHaveBeenCalled();
  });
});
