// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * An assignment reply written once across two collab instances that sync the way production's do: through the real
 * Hocuspocus Redis extension, which spreads a write some round trips after it was made (inner#2413 design 3.5). The
 * pub/sub and the lock Redis are in memory, each hop taking a millisecond.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import type { Hocuspocus } from "@hocuspocus/server";

const h = vi.hoisted(() => {
  const held = new Map<string, { token: string; until: number }>();
  const hop = (): Promise<void> => new Promise((r) => setTimeout(r, 1));
  const live = (key: string): { token: string; until: number } | undefined => {
    const entry = held.get(key);
    if (entry !== undefined && entry.until <= Date.now()) held.delete(key);
    return held.get(key);
  };
  return {
    held,
    hop,
    redis: {
      set: async (key: string, token: string): Promise<"OK" | null> => {
        await hop();
        if (live(key) !== undefined) return null;
        held.set(key, { token, until: Number.POSITIVE_INFINITY });
        return "OK";
      },
      // Both release scripts check the token; the one that holds on gets the time to keep the key as its second argument.
      eval: async (_script: string, _keys: number, key: string, token: string, keepMs?: number): Promise<number> => {
        await hop();
        if (live(key)?.token !== token) return 0;
        if (keepMs === undefined || Number(keepMs) <= 0) held.delete(key);
        else held.set(key, { token, until: Date.now() + Number(keepMs) });
        return 1;
      },
    },
  };
});

vi.mock("@breatic/core", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }),
  getCollabRedis: () => h.redis,
  env: new Proxy({}, { get: (_t, key) => (key === "ENV" ? "test" : undefined) }),
}));

import { Redis as RedisExtension } from "@hocuspocus/extension-redis";
import { CANVAS_NODES_KEY, canvasSpaceDocName, type AssignmentMark } from "@breatic/shared";
import { createLiveServer } from "../../__tests__/helpers/live-hocuspocus.js";
import { memoryRunRecords } from "../../__tests__/helpers/memory-run-records.js";
import { handleAnnotationRpc } from "@collab/services/annotation-rpc.js";

const SPACE = "22222222-2222-4222-8222-222222222201";
const DOC = canvasSpaceDocName("11111111-1111-4111-8111-111111111111", SPACE);
const NOTE = "d0000000-0000-4000-8000-000000000001";
const USER = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const LOCK = `test:collab:lock:assignment-reply:${DOC}:${NOTE}`;

type Handler = (channel: Buffer, data: Buffer) => void;
interface Subscriber {
  channels: Set<string>;
  handlers: Handler[];
}
let subscribers: Subscriber[] = [];

/**
 * One pub/sub connection, as the extension opens them.
 * @returns The connection.
 */
function connection(): unknown {
  const me: Subscriber = { channels: new Set(), handlers: [] };
  subscribers.push(me);
  return {
    on: (event: string, handler: Handler) => void (event === "messageBuffer" && me.handlers.push(handler)),
    subscribe: (channel: string, done: (err: null) => void) => {
      me.channels.add(channel);
      setTimeout(() => done(null), 1);
    },
    unsubscribe: (channel: string, done?: (err: null) => void) => {
      me.channels.delete(channel);
      done?.(null);
    },
    publish: async (channel: string, data: Buffer) => {
      await h.hop();
      const copy = Buffer.from(data);
      for (const s of subscribers) if (s.channels.has(channel)) for (const handler of s.handlers) handler(Buffer.from(channel), copy);
      return 1;
    },
    pubsub: async (_what: string, channel: string) => [channel, subscribers.filter((s) => s.channels.has(channel)).length],
    disconnect: () => undefined,
    defineCommand: () => undefined,
    options: {},
    status: "ready",
    evalsha: async () => 1,
    eval: async () => 1,
  };
}

interface Instance {
  server: Hocuspocus;
  data: () => Y.Map<unknown>;
  close: () => Promise<void>;
}
let a: Instance;
let b: Instance;
let seq = 0;
let records = memoryRunRecords();

/**
 * Start one instance with the canvas open.
 * @param seed - Whether it writes the sticky.
 * @returns The instance.
 */
async function boot(seed: boolean): Promise<Instance> {
  const server = createLiveServer({ extensions: [new RedisExtension({ createClient: connection as never, prefix: "t" })] });
  const holder = await server.openDirectConnection(DOC, {});
  if (seed) {
    await holder.transact((doc) => {
      const node = new Y.Map<unknown>();
      doc.getMap(CANVAS_NODES_KEY).set(NOTE, node);
      node.set("type", "annotation");
      const data = new Y.Map<unknown>();
      node.set("data", data);
      for (const [k, v] of Object.entries({ locked: false, createdBy: USER, content: "warmer" })) data.set(k, v);
      data.set("replies", new Y.Array());
    });
  }
  const doc = holder.document as unknown as Y.Doc;
  return { server, data: () => (doc.getMap(CANVAS_NODES_KEY).get(NOTE) as Y.Map<unknown>).get("data") as Y.Map<unknown>, close: () => holder.disconnect() };
}

/**
 * Let time pass.
 * @param ms - How long.
 * @returns After it.
 */
const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/**
 * Send an assignment reply to one instance.
 * @param at - The instance.
 * @param mark - Its mark.
 * @param id - The request id; a fresh one when left out.
 * @returns collab's answer.
 */
function reply(at: Instance, mark: AssignmentMark, id = `r-${String((seq += 1))}`): ReturnType<typeof handleAnnotationRpc> {
  return handleAnnotationRpc({ hocuspocus: at.server, runRecords: records, limit: async () => true }, { userId: USER, role: "editor" }, DOC, {
    id,
    type: "annotation:sticky:reply",
    payload: { spaceId: SPACE, nodeId: NOTE, body: `${mark.messageId} ${mark.kind}`, assignment: mark },
  } as never);
}

/**
 * The replies an instance shows.
 * @param at - The instance.
 * @returns Their words.
 */
const replies = (at: Instance): unknown[] => (at.data().get("replies") as Y.Array<Y.Map<unknown>>).toArray().map((r) => r.get("content"));

beforeEach(async () => {
  subscribers = [];
  h.held.clear();
  records = memoryRunRecords();
  a = await boot(true);
  b = await boot(false);
  await vi.waitFor(() => expect(b.data()).toBeInstanceOf(Y.Map));
});

afterEach(async () => {
  await a.close();
  await b.close();
});

describe("assignment replies across instances that sync through Redis", () => {
  it.each([0, 1, 2, 10])("writes one reply when the second instance is asked %i ms after the first answered", async (gap) => {
    expect(await reply(a, { messageId: "m-1", kind: "finished" })).toMatchObject({ ok: true });
    if (gap > 0) await wait(gap);
    expect(await reply(b, { messageId: "m-1", kind: "finished" })).toMatchObject({ ok: true });
    await wait(60);
    expect(replies(a)).toEqual(["m-1 finished"]);
    expect(replies(b)).toEqual(["m-1 finished"]);
  });

  it("writes one reply however closely two instances are asked", async () => {
    for (const [n, stagger] of [0, 2, 3, 4].entries()) {
      const mark: AssignmentMark = { messageId: `s-${String(n)}`, kind: "finished" };
      const first = reply(a, mark);
      if (stagger > 0) await wait(stagger);
      await Promise.all([first, reply(b, mark)]);
    }
    await wait(60);
    expect(replies(a)).toEqual(["s-0 finished", "s-1 finished", "s-2 finished", "s-3 finished"]);
    expect(replies(b)).toEqual(replies(a));
  }, 20_000);

  it("keeps both records when two assignments end at once on two instances, so neither is ever written again", async () => {
    await Promise.all([reply(a, { messageId: "m-1", kind: "finished" }), reply(b, { messageId: "m-2", kind: "finished" })]);
    await wait(60);
    for (const at of [a, b]) for (const messageId of ["m-1", "m-2"]) await reply(at, { messageId, kind: "finished" });
    await wait(60);
    expect([...replies(a)].sort()).toEqual(["m-1 finished", "m-2 finished"]);
  }, 20_000);

  it("says when a reply was already there, and when it wrote one", async () => {
    const wrote = await reply(a, { messageId: "m-1", kind: "finished" });
    expect(wrote).toEqual({ id: wrote.id, ok: true });
    const again = await reply(a, { messageId: "m-1", kind: "finished" });
    expect(again).toEqual({ id: again.id, ok: true, result: { alreadyWritten: true } });
  });

  it("answers a lock it never got with a refusal the page sends again under a new id", async () => {
    h.held.set(LOCK, { token: "a holder that died", until: Number.POSITIVE_INFINITY });
    const refused = await reply(a, { messageId: "m-1", kind: "assigned" });
    // BUSY is the code the page resends under the same id, which would only replay this answer.
    expect(refused).toMatchObject({ ok: false, error: { code: "CONFLICT" } });
    h.held.clear();
    expect(await reply(a, { messageId: "m-1", kind: "assigned" })).toMatchObject({ ok: true });
    expect(replies(a)).toEqual(["m-1 assigned"]);
  }, 20_000);
});
