// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * What a cancel does to the container behind an Agent read request (inner#2072
 * design 4.5 "MediaContainer、WebReader" stop row, F8 running row).
 *
 * MediaContainer is one instance per storage key, shared by every read of
 * that file and by the Worker's own reads, so cancelling one request marks
 * only that request cancelled and writes its message; the container is left
 * to idle out on its own, and another request on the same file keeps running.
 * WebReaderContainer is one instance per request, so a cancel stops its
 * container. Either way the start returns once the request is recorded: the
 * read runs on without the caller waiting (no long call during a cold start).
 *
 * The `Container` base class needs a runtime with containers enabled, which
 * neither pool has, so it is replaced by a stand-in whose start and requests
 * never settle (a read still running) and which records stops and destroys.
 * The completion outbox is a stand-in namespace recording appends. Runs on
 * Node: no R2 and no `DigestStream` are on the path.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const stand = vi.hoisted(() => {
  /** What each constructed instance did to its container. */
  const instances: { events: string[] }[] = [];

  /** A promise that never settles: the container is still starting or reading. */
  const pending = (): Promise<never> => new Promise<never>(() => undefined);

  /** Stand-in for `@cloudflare/containers`' `Container`. */
  class Container {
    static outboundHandlers: unknown;
    static outbound: unknown;
    ctx: unknown;
    env: unknown;
    recorded: { events: string[] } = { events: [] };

    /**
     * Keep the object state and bindings.
     * @param ctx - The object state.
     * @param env - The bindings.
     */
    constructor(ctx: unknown, env: unknown) {
      this.ctx = ctx;
      this.env = env;
      instances.push(this.recorded);
    }

    /** @returns A schedule record. */
    async schedule(): Promise<{ id: string }> {
      this.recorded.events.push("schedule");
      return { id: "schedule-1" };
    }

    /** @returns Nothing. */
    deleteSchedules(): void {}

    /** @returns Nothing. */
    async setOutboundByHost(): Promise<void> {}

    /** @returns Nothing. */
    async setOutboundByHosts(): Promise<void> {}

    /** @returns Never: still starting. */
    start(): Promise<void> {
      this.recorded.events.push("start");
      return pending();
    }

    /** @returns Never: still starting. */
    startAndWaitForPorts(): Promise<void> {
      this.recorded.events.push("start");
      return pending();
    }

    /** @returns Never: still reading. */
    containerFetch(): Promise<Response> {
      this.recorded.events.push("fetch");
      return pending();
    }

    /** @returns Never: still reading. */
    fetch(): Promise<Response> {
      this.recorded.events.push("fetch");
      return pending();
    }

    /** @returns Nothing. */
    async stop(): Promise<void> {
      this.recorded.events.push("stop");
    }

    /** @returns Nothing. */
    async destroy(): Promise<void> {
      this.recorded.events.push("destroy");
    }
  }

  return { instances, Container };
});

vi.mock("@cloudflare/containers", () => ({ Container: stand.Container }));

const { MediaContainer } = await import("@ingest/media-container.js");
const { WebReaderContainer } = await import("@ingest/web-reader-container.js");

const INBOX = "0198f0c2-1a2b-4c3d-8e4f-5a6b7c8d9e0f";
const OUTBOX = `completions:server:${INBOX}`;
const RETENTION_MS = 600_000;

/** One append the stand-in outbox received. */
interface Appended {
  outbox: string;
  dedupeKey: string;
  body: Record<string, unknown>;
}

/** The read-request RPC both objects expose. */
interface ReadRequestRpc {
  startRequest(input: Record<string, unknown>): Promise<unknown>;
  cancelRequest(requestId: string, deadlineAt?: number): Promise<void>;
  requestResult(requestId: string): Promise<{ state: string } | null>;
}

/**
 * Object state with in-memory storage.
 * @param id - What `ctx.id.toString()` gives.
 * @param storage - The map the storage keeps its keys in, for a case that reads it.
 * @returns The state.
 */
function objectState(id: string, storage = new Map<string, unknown>()): unknown {
  return {
    id: { toString: (): string => id, name: id },
    container: { running: true },
    waitUntil: (promise: Promise<unknown>): void => {
      promise.catch(() => undefined);
    },
    blockConcurrencyWhile: <T>(run: () => Promise<T>): Promise<T> => run(),
    storage: {
      get: async (key: string | string[]): Promise<unknown> =>
        Array.isArray(key) ? new Map(key.filter((k) => storage.has(k)).map((k) => [k, structuredClone(storage.get(k))])) : structuredClone(storage.get(key)),
      put: async (key: string | Record<string, unknown>, value?: unknown): Promise<void> => {
        if (typeof key === "string") storage.set(key, structuredClone(value));
        else for (const [k, v] of Object.entries(key)) storage.set(k, structuredClone(v));
      },
      delete: async (key: string | string[]): Promise<boolean | number> =>
        Array.isArray(key) ? key.filter((k) => storage.delete(k)).length : storage.delete(key),
      list: async (options?: { prefix?: string }): Promise<Map<string, unknown>> =>
        new Map([...storage].filter(([k]) => options?.prefix === undefined || k.startsWith(options.prefix))),
      getAlarm: async (): Promise<number | null> => null,
      setAlarm: async (): Promise<void> => {},
      deleteAlarm: async (): Promise<void> => {},
    },
  };
}

/**
 * Bindings with a stand-in completion outbox.
 * @param appended - Where its appends go.
 * @returns The bindings.
 */
function bindings(appended: Appended[]): Record<string, unknown> {
  return {
    COMPLETIONS: {
      idFromName: (name: string): string => name,
      get: (outbox: string) => ({
        append: (dedupeKey: string, body: Record<string, unknown>): Promise<void> => {
          appended.push({ outbox, dedupeKey, body });
          return Promise.resolve();
        },
      }),
    },
    BUCKET: {},
    INGEST_SHARED_SECRET: "test-ingest-secret",
  };
}

/**
 * Let started work run as far as it can.
 * @returns Nothing.
 */
async function settle(): Promise<void> {
  for (let i = 0; i < 20; i += 1) await new Promise((resolve) => setTimeout(resolve, 0));
}

beforeEach(() => {
  stand.instances.length = 0;
});

describe("cancelling a media read", () => {
  it("marks only that request cancelled, writes its message and leaves the container running", async () => {
    const appended: Appended[] = [];
    const object = new MediaContainer(objectState("media-object-1") as never, bindings(appended) as never) as unknown as ReadRequestRpc;
    const recorded = stand.instances.at(-1);
    const deadlineAt = Date.now() + 60_000;
    const start = (requestId: string): Record<string, unknown> => ({
      requestId,
      waiter: { inbox: INBOX, key: requestId },
      storageKey: "image/2026-11-19/shared.png",
      contentType: "image/png",
      deadlineAt,
      retentionMs: RETENTION_MS,
    });
    await object.startRequest(start("turn-1:read-1"));
    await object.startRequest(start("turn-2:read-1"));
    await settle();

    await object.cancelRequest("turn-1:read-1", deadlineAt);
    await settle();

    expect((await object.requestResult("turn-1:read-1"))?.state).toBe("cancelled");
    expect((await object.requestResult("turn-2:read-1"))?.state).toBe("running");
    expect(recorded?.events).not.toContain("stop");
    expect(recorded?.events).not.toContain("destroy");
    expect(appended.filter((a) => a.body.status === "cancelled")).toEqual([
      expect.objectContaining({ outbox: OUTBOX, body: expect.objectContaining({ kind: "media_read", waiter: { inbox: INBOX, key: "turn-1:read-1" } }) }),
    ]);
  });
});

describe("cancelling a page read", () => {
  it("marks the request cancelled, stops its reader's container and writes its message", async () => {
    const appended: Appended[] = [];
    const object = new WebReaderContainer(objectState("web-reader-object-1") as never, bindings(appended) as never) as unknown as ReadRequestRpc;
    const recorded = stand.instances.at(-1);
    const deadlineAt = Date.now() + 60_000;
    await object.startRequest({
      urls: ["https://example.com/a"],
      deadlineAt,
      pageTimeoutMs: 20_000,
      settleMs: 8_000,
      concurrency: 6,
      maxBytes: 10_000_000,
      requestId: "turn-1:read-1",
      waiter: { inbox: INBOX, key: "turn-1:read-1" },
      retentionMs: RETENTION_MS,
    });
    await settle();

    await object.cancelRequest("turn-1:read-1", deadlineAt);
    await settle();

    expect((await object.requestResult("turn-1:read-1"))?.state).toBe("cancelled");
    expect(recorded?.events.some((event) => event === "stop" || event === "destroy")).toBe(true);
    expect(appended.filter((a) => a.body.status === "cancelled")).toEqual([
      expect.objectContaining({ outbox: OUTBOX, body: expect.objectContaining({ kind: "page_read", waiter: { inbox: INBOX, key: "turn-1:read-1" } }) }),
    ]);
  });
});

describe("starting a read", () => {
  it.each(["media", "page"] as const)("returns from a %s start while the container is still starting", async (which) => {
    // The stand-in's start never settles; a start that waited for the read
    // would time this case out.
    const appended: Appended[] = [];
    const deadlineAt = Date.now() + 60_000;
    const object = (
      which === "media"
        ? new MediaContainer(objectState("media-object-2") as never, bindings(appended) as never)
        : new WebReaderContainer(objectState("web-reader-object-2") as never, bindings(appended) as never)
    ) as unknown as ReadRequestRpc;
    const common = { requestId: "turn-3:read-1", waiter: { inbox: INBOX, key: "turn-3:read-1" }, deadlineAt, retentionMs: RETENTION_MS };
    const input =
      which === "media"
        ? { ...common, storageKey: "image/2026-11-19/cold.png", contentType: "image/png" }
        : { ...common, urls: ["https://example.com/a"], pageTimeoutMs: 20_000, settleMs: 8_000, concurrency: 6, maxBytes: 10_000_000 };

    const started = await Promise.race([
      object.startRequest(input).then(() => "returned"),
      new Promise((resolve) => setTimeout(() => resolve("still waiting"), 1_000)),
    ]);

    expect(started).toBe("returned");
    expect((await object.requestResult("turn-3:read-1"))?.state).toBe("running");
  });
});

describe("the end of a read's retention", () => {
  // Retention ends the request: its record (`read:<requestId>`) and the state
  // of its message (`announce:<requestId>`, written by the source announcer)
  // both go. A many-request object that kept the second would grow by one
  // key per request it ever served.
  it.each(["media", "page"] as const)("deletes both read:<requestId> and announce:<requestId> from a %s object", async (which) => {
    const appended: Appended[] = [];
    const storage = new Map<string, unknown>();
    const deadlineAt = Date.now() + 60_000;
    const requestId = "turn-4:read-1";
    const object = (
      which === "media"
        ? new MediaContainer(objectState("media-object-retention", storage) as never, bindings(appended) as never)
        : new WebReaderContainer(objectState("web-reader-object-retention", storage) as never, bindings(appended) as never)
    ) as unknown as ReadRequestRpc & { readRetention(payload: { requestId: string }): Promise<void> };
    const common = { requestId, waiter: { inbox: INBOX, key: requestId }, deadlineAt, retentionMs: RETENTION_MS };
    await object.startRequest(
      which === "media"
        ? { ...common, storageKey: "image/2026-11-19/kept.png", contentType: "image/png" }
        : { ...common, urls: ["https://example.com/a"], pageTimeoutMs: 20_000, settleMs: 8_000, concurrency: 6, maxBytes: 10_000_000 },
    );
    await settle();
    await object.cancelRequest(requestId, deadlineAt);
    await settle();
    // Both keys stand while the result is kept.
    expect(storage.has(`read:${requestId}`)).toBe(true);
    expect(storage.has(`announce:${requestId}`)).toBe(true);

    await object.readRetention({ requestId });

    expect(storage.has(`read:${requestId}`)).toBe(false);
    expect(storage.has(`announce:${requestId}`)).toBe(false);
  });
});

describe("ACF-07: a page reader's container is destroyed once (inner#2181 design 5.2.2: the Cloudflare branch unchanged)", () => {
  /** The reader as these cases drive it: the read-request RPC and the scheduled expiry. */
  type Reader = ReadRequestRpc & { readDeadline(payload: { requestId: string }): Promise<void>; expireRead(): Promise<void> };

  /**
   * A page reader whose read is under way (its start never settles).
   * @returns The reader and what its base recorded.
   */
  async function readingReader(): Promise<{ reader: Reader; recorded: { events: string[] } | undefined }> {
    const reader = new WebReaderContainer(objectState("web-reader-object-1") as never, bindings([]) as never) as unknown as Reader;
    const recorded = stand.instances.at(-1);
    await reader.startRequest({
      urls: ["https://example.com/a"],
      deadlineAt: Date.now() + 60_000,
      pageTimeoutMs: 20_000,
      settleMs: 8_000,
      concurrency: 6,
      maxBytes: 10_000_000,
      requestId: "turn-1:read-1",
      waiter: { inbox: INBOX, key: "turn-1:read-1" },
    });
    await settle();
    return { reader, recorded };
  }

  it.each([
    ["a cancel", (reader: Reader): Promise<void> => reader.cancelRequest("turn-1:read-1", Date.now() + 60_000)],
    ["the deadline", (reader: Reader): Promise<void> => reader.readDeadline({ requestId: "turn-1:read-1" })],
  ])("ACF-07: %s destroys the container, and expireRead after it destroys nothing more", async (_label, end) => {
    const { reader, recorded } = await readingReader();
    await end(reader);
    await settle();
    expect(recorded?.events.filter((event) => event === "destroy")).toHaveLength(1);
    // The read in progress waits on its start, which never settles here, so the expiry is not awaited.
    void reader.expireRead();
    await settle();
    expect(recorded?.events.filter((event) => event === "destroy")).toHaveLength(1);
  });
});
