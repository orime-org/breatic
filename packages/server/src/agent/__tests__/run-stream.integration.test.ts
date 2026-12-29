// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * A run's resumable stream against a real Redis, Redis failing on purpose
 * (inner#1717).
 *
 * `resumable-stream` 2.2.13 calls several of its Redis operations inside
 * `.then(async ...)` with no catch, so one failure there is an unhandled
 * rejection, and Node 24 ends the whole process on one. The publisher and
 * subscriber it is handed are guarded at exactly those call sites; these cases
 * fail each of them once and check the process heard no unhandled rejection,
 * the producer's stream still ran to its end, and a stream that cannot be set
 * up still fails where its caller can see it.
 */
import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from "vitest";

const { errors } = vi.hoisted(() => ({ errors: [] as unknown[] }));

vi.mock("@breatic/core", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    logger: {
      error: (...args: unknown[]) => errors.push(args),
      warn: () => {},
      info: () => {},
      debug: () => {},
    },
  };
});

import crypto from "node:crypto";
import net from "node:net";
import { createRedisClient, env, getRedis, initCore, type Redis } from "@breatic/core";
import { closeChatSubscriberRedis, createRunStreams, getChatSubscriberRedis } from "@server/agent/run-stream.js";

let publisherClient: Redis;
let subscriberClient: Redis;
const unhandled: unknown[] = [];
/**
 * Record an unhandled rejection.
 * @param reason - What was rejected.
 */
const onUnhandled = (reason: unknown): void => {
  unhandled.push(reason);
};

beforeAll(async () => {
  try {
    initCore(process.env);
  } catch {
    // Already initialised by a sibling suite in this worker.
  }
  publisherClient = createRedisClient(env.REDIS_URL, { name: "run-stream-test-pub" });
  subscriberClient = createRedisClient(env.REDIS_URL, { name: "run-stream-test-sub" });
  await Promise.all([publisherClient.connect(), subscriberClient.connect()]);
  process.on("unhandledRejection", onUnhandled);
});

afterAll(async () => {
  process.off("unhandledRejection", onUnhandled);
  await Promise.all([publisherClient.quit(), subscriberClient.quit()]);
});

afterEach(() => {
  errors.length = 0;
  unhandled.length = 0;
});

/**
 * A client that rejects one chosen call, once, and passes everything else on.
 * @param client - The real client.
 * @param fail - Which call to fail: its method and a test on its arguments.
 * @param fail.method - The method.
 * @param fail.when - Whether this call is the one.
 * @returns The client, and whether the failure has fired.
 */
function failingOnce(
  client: Redis,
  fail: { method: string; when: (args: unknown[]) => boolean },
): { client: Redis; fired: () => boolean } {
  let done = false;
  const proxy = new Proxy(client, {
    get(target, prop, receiver) {
      const value = Reflect.get(target, prop, receiver) as unknown;
      if (prop !== fail.method || typeof value !== "function") return typeof value === "function" ? value.bind(target) : value;
      return (...args: unknown[]) => {
        if (!done && fail.when(args)) {
          done = true;
          return Promise.reject(new Error(`injected ${fail.method} failure`));
        }
        return (value as (...a: unknown[]) => unknown).apply(target, args);
      };
    },
  });
  return { client: proxy, fired: () => done };
}

/**
 * A stream that says each piece after a short pause, then ends.
 * @param pieces - What it says.
 * @returns The stream.
 */
function slow(pieces: string[]): ReadableStream<string> {
  let i = 0;
  return new ReadableStream<string>({
    async pull(controller) {
      await new Promise((r) => setTimeout(r, 40));
      if (i < pieces.length) controller.enqueue(pieces[i++]);
      else controller.close();
    },
  });
}

/**
 * Read a stream to its end.
 * @param stream - The stream.
 * @returns Everything it said.
 */
async function readAll(stream: ReadableStream<string>): Promise<string> {
  let text = "";
  const reader = stream.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return text;
    text += value;
  }
}

/**
 * Let pending callbacks and timers run.
 * @param ms - How long.
 */
async function settleFor(ms: number): Promise<void> {
  await new Promise((r) => setTimeout(r, ms));
}

describe("a run's stream", () => {
  it("keeps its sentinel under the deployment's prefix, for at most a day (ST-22)", async () => {
    // The library appends `:rs` to the prefix it is given (`runtime.js:10`).
    const streams = createRunStreams(publisherClient, subscriberClient);
    const runId = crypto.randomUUID();
    const produced = await streams.createNewResumableStream(runId, () => slow(["a", "b"]));
    const key = `${env.REDIS_KEY_PREFIX}:chat-stream:rs:sentinel:${runId}`;
    expect(await getRedis().get(key)).toBe("1");
    const ttl = await getRedis().ttl(key);
    expect(ttl).toBeGreaterThan(0);
    expect(ttl).toBeLessThanOrEqual(86_400);
    await readAll(produced!);
  });

  it("survives a chunk publish failing while a reader is attached (ST-15)", async () => {
    const pub = failingOnce(publisherClient, {
      method: "publish",
      when: (args) => String(args[0]).includes(":chunk:"),
    });
    const streams = createRunStreams(pub.client, subscriberClient);
    const runId = crypto.randomUUID();
    const produced = await streams.createNewResumableStream(runId, () => slow(["a", "b", "c", "d"]));
    const attached = await streams.resumeExistingStream(runId);
    expect(attached).toBeTruthy();
    const [all] = await Promise.all([readAll(produced!), attached ? readAll(attached).catch(() => "") : ""]);
    await settleFor(300);
    expect(pub.fired()).toBe(true);
    expect(all).toBe("abcd");
    expect(unhandled).toEqual([]);
    expect(errors.length).toBeGreaterThan(0);
  });

  it("survives writing the finished sentinel failing (ST-16)", async () => {
    const pub = failingOnce(publisherClient, {
      method: "set",
      when: (args) => args[1] === "DONE",
    });
    const streams = createRunStreams(pub.client, subscriberClient);
    const runId = crypto.randomUUID();
    const produced = await streams.createNewResumableStream(runId, () => slow(["a", "b"]));
    expect(await readAll(produced!)).toBe("ab");
    await settleFor(300);
    expect(pub.fired()).toBe(true);
    expect(unhandled).toEqual([]);
    expect(errors.length).toBeGreaterThan(0);
  });

  it("survives unsubscribing failing when the stream ends (ST-17)", async () => {
    const sub = failingOnce(subscriberClient, { method: "unsubscribe", when: () => true });
    const streams = createRunStreams(publisherClient, sub.client);
    const runId = crypto.randomUUID();
    const produced = await streams.createNewResumableStream(runId, () => slow(["a", "b"]));
    expect(await readAll(produced!)).toBe("ab");
    await settleFor(300);
    expect(sub.fired()).toBe(true);
    expect(unhandled).toEqual([]);
    expect(errors.length).toBeGreaterThan(0);
  });

  it("still fails where the caller sees it when the stream cannot be set up (ST-20)", async () => {
    const sub = failingOnce(subscriberClient, { method: "subscribe", when: () => true });
    const streams = createRunStreams(publisherClient, sub.client);
    await expect(streams.createNewResumableStream(crypto.randomUUID(), () => slow(["a"]))).rejects.toThrow(/injected subscribe/);
    const pub = failingOnce(publisherClient, { method: "set", when: (args) => args[1] === "1" });
    const again = createRunStreams(pub.client, subscriberClient);
    await expect(again.createNewResumableStream(crypto.randomUUID(), () => slow(["a"]))).rejects.toThrow(/injected set/);
    await settleFor(100);
    expect(unhandled).toEqual([]);
  });

  it("still attaches to a live producer when reading the sentinel fails (ST-18)", async () => {
    const streams = createRunStreams(publisherClient, subscriberClient);
    const runId = crypto.randomUUID();
    const produced = await streams.createNewResumableStream(runId, () => slow(["a", "b", "c"]));
    const pub = failingOnce(publisherClient, { method: "get", when: () => true });
    const reader = createRunStreams(pub.client, subscriberClient);
    const attached = await reader.resumeExistingStream(runId);
    expect(attached).toBeTruthy();
    const [, seen] = await Promise.all([readAll(produced!), readAll(attached!)]);
    expect(pub.fired()).toBe(true);
    expect(seen).toBe("abc");
    expect(unhandled).toEqual([]);
  });
});

describe("the chat's subscribing connection", () => {
  it("takes every subscription asked for while it is still connecting", async () => {
    const outcomes: PromiseSettledResult<unknown>[] = [];
    // The failure needs a subscribe to land between connecting and the ready
    // check, which about one connection in nine does.
    for (let round = 0; round < 60; round += 1) {
      const client = getChatSubscriberRedis();
      const asked = [client.subscribe(`connecting-${round}`)];
      for (let turn = 0; turn < 12; turn += 1) {
        await new Promise((resolve) => setImmediate(resolve));
        asked.push(client.subscribe(`connecting-${round}-${turn}`));
      }
      outcomes.push(...(await Promise.allSettled(asked)));
      await closeChatSubscriberRedis();
    }

    expect(outcomes.filter((outcome) => outcome.status === "rejected")).toEqual([]);
  });

  it("hears again and takes new subscriptions after Redis was away for a while (inner#1858)", async () => {
    const target = new URL(env.REDIS_URL);
    const open = new Set<net.Socket>();
    let away = false;
    const proxy = net.createServer((incoming) => {
      incoming.on("error", () => {});
      if (away) { incoming.destroy(); return; }
      const upstream = net.connect(Number(target.port), target.hostname);
      upstream.on("error", () => {});
      open.add(incoming);
      incoming.on("close", () => { open.delete(incoming); upstream.destroy(); });
      upstream.on("close", () => incoming.destroy());
      incoming.pipe(upstream).pipe(incoming);
    });
    await new Promise<void>((resolve) => { proxy.listen(0, "127.0.0.1", resolve); });
    const through = new URL(env.REDIS_URL);
    through.hostname = "127.0.0.1";
    through.port = String((proxy.address() as net.AddressInfo).port);
    const { name: _name, ...options } = getChatSubscriberRedis().options as unknown as Record<string, unknown>;
    const client = createRedisClient(through.toString(), {
      name: "outage-test",
      enableReadyCheck: options.enableReadyCheck as boolean,
      maxRetriesPerRequest: options.maxRetriesPerRequest as number | null,
      commandTimeout: options.commandTimeout as number | undefined,
    });
    const heard: string[] = [];
    client.on("message", (channel) => heard.push(channel));
    try {
      await client.subscribe("before-outage");
      away = true;
      for (const socket of open) socket.destroy();
      const during = client.subscribe("during-outage");
      // Longer than one command may take on a connection that does not wait.
      await new Promise((resolve) => setTimeout(resolve, 6_500));
      away = false;
      await during;
      await client.subscribe("after-outage");
      for (const channel of ["before-outage", "during-outage", "after-outage"]) await publisherClient.publish(channel, "x");
      await vi.waitFor(() => expect(heard).toEqual(["before-outage", "during-outage", "after-outage"]));
    } finally {
      client.disconnect();
      await closeChatSubscriberRedis();
      for (const socket of open) socket.destroy();
      await new Promise((resolve) => proxy.close(resolve));
    }
  }, 30_000);
});
