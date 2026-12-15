// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The record that keeps an assignment's replies single (inner#2413 design 3.5).
 *
 * A page writes "I've assigned this to my Agent" and "My Agent has finished" on its user's behalf, and the finished
 * check runs after every sync, on every page and device the user has. So a reply request may carry
 * `assignment: { messageId, kind }`, and collab keeps `<messageId>:<kind>` on the annotation itself: a sticky's
 * `data.agentReplies`, a thread's `metadata.agentReplies`. Under a lock in collab Redis it looks the key up; when it is
 * there it answers ok and writes nothing, otherwise it writes the reply and the key in one transaction.
 *
 * Invariant (design 4): on one annotation, one assignment has at most one "assigned" reply and at most one "finished"
 * reply, whatever is resent, on whichever instance, and whatever later happens to the reply itself.
 *
 * The record's container is left open by the design: these cases read it as a Y.Map's keys, a Y.Array's or array's
 * items, or a plain object's keys. Two collab instances are two live Hocuspocus servers holding copies of the same
 * documents; what one writes reaches the other only when a lock on collab Redis is next taken (the fake Redis delivers
 * every pending update at each successful `SET ... NX`), which models "whatever the holder wrote was broadcast before it
 * let the lock go". Without the lock, both instances read their own copy and both write.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import fc from "fast-check";
import * as Y from "yjs";
import type { Hocuspocus } from "@hocuspocus/server";
import type * as ConfigModule from "@collab/config.js";

/** The collab Redis both instances share: a lock takes a key with `SET ... NX`, and each take delivers pending writes. */
const redis = vi.hoisted(() => {
  const store = new Map<string, string>();
  const state = { onTake: (): void => undefined, takes: 0 };
  return {
    store,
    state,
    client: {
      on: (): void => undefined,
      get: async (key: string): Promise<string | null> => store.get(key) ?? null,
      set: async (key: string, value: string, ...args: unknown[]): Promise<"OK" | null> => {
        const nx = args.some((a) => typeof a === "string" && a.toUpperCase() === "NX");
        if (nx && store.has(key)) return null;
        store.set(key, value);
        if (nx) {
          state.takes += 1;
          state.onTake();
        }
        return "OK";
      },
      del: async (...keys: string[]): Promise<number> => keys.filter((k) => store.delete(k)).length,
      expire: async (): Promise<number> => 1,
      pexpire: async (): Promise<number> => 1,
      // The check-and-del release every collab lock uses (`space-count-lock.ts` RELEASE_SCRIPT).
      eval: async (_script: string, _keys: number, key: string, token: string): Promise<number> => {
        if (store.get(key) !== token) return 0;
        store.delete(key);
        return 1;
      },
    },
  };
});

vi.mock("@breatic/core", async (importOriginal) => {
  const orig = await importOriginal<Record<string, unknown>>();
  return {
    ...orig,
    createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }),
    getCollabRedis: () => redis.client,
    env: new Proxy({}, { get: (_t, key) => (key === "ENV" ? "test" : undefined) }),
    accountActivityRepo: { recordActivity: vi.fn(async () => undefined) },
    projectActivitiesRepo: {
      insert: vi.fn(async () => "act-1"),
      insertIgnoreDuplicateTask: vi.fn(),
      latestUnrestoredDeleted: vi.fn(),
      consumeRestoreAndAppend: vi.fn(),
      listByProject: vi.fn(),
    },
  };
});

vi.mock("@collab/services/project-edit-recorder.js", () => ({ recordProjectEdit: vi.fn(async () => undefined) }));

vi.mock("@collab/config.js", async (importOriginal) => {
  const real = await importOriginal<typeof ConfigModule>();
  const { D_CONFIG } = await import("../../__tests__/helpers/document-size-fixtures.js");
  return { ...real, getCollabConfig: () => ({ ...real.getCollabConfig(), ...D_CONFIG }) };
});

import {
  CANVAS_NODES_KEY,
  MEDIA_ANNOTATION_THREADS_KEY,
  bodyFromMentionText,
  canvasSpaceDocName,
  documentCommentThreads,
  documentSpaceDocName,
} from "@breatic/shared";
import { createLiveServer } from "../../__tests__/helpers/live-hocuspocus.js";
import { memoryRunRecords } from "../../__tests__/helpers/memory-run-records.js";
import { handleAnnotationRpc } from "@collab/services/annotation-rpc.js";

// ── Fixture ids ─────────────────────────────────────────────────────

const PID = "11111111-1111-4111-8111-111111111111";
const SID_CANVAS = "22222222-2222-4222-8222-222222222201";
const SID_DOC = "22222222-2222-4222-8222-222222222202";
const CANVAS = canvasSpaceDocName(PID, SID_CANVAS);
const DOCUMENT = documentSpaceDocName(PID, SID_DOC);

const AUTHOR = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const ASSIGNER = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

const NOTE = "d0000000-0000-4000-8000-000000000001";
const NOTE_LOCKED = "d0000000-0000-4000-8000-000000000002";
const IMAGE = "d0000000-0000-4000-8000-000000000004";
const THREAD_MEDIA = "f0000000-0000-4000-8000-000000000001";
const THREAD_DOC = "f0000000-0000-4000-8000-000000000005";

const MEDIA_ANCHOR = { media: "https://assets.example.test/a.png", time: null, frame: null, pin: { x: 0.5, y: 0.5 }, marks: [] };

/** Where applying a peer instance's update comes from, so it is not sent back. */
const PEER = Symbol("peer");

// ── World ───────────────────────────────────────────────────────────

/** One collab instance: a live server holding both Space documents open. */
interface Instance {
  server: Hocuspocus;
  docs: Record<string, Y.Doc>;
  close: () => Promise<void>;
}

/**
 * Write one thread in the shape BlockNote's `threadToYMap` writes.
 * @param threads - The thread map.
 * @param threadId - The thread id.
 * @param metadata - The thread's metadata.
 */
function seedThread(threads: Y.Map<unknown>, threadId: string, metadata?: Record<string, unknown>): void {
  const thread = new Y.Map<unknown>();
  threads.set(threadId, thread);
  thread.set("id", threadId);
  thread.set("createdAt", 1000);
  thread.set("updatedAt", 1000);
  const list = new Y.Array<Y.Map<unknown>>();
  thread.set("comments", list);
  const comment = new Y.Map<unknown>();
  list.push([comment]);
  comment.set("id", `${threadId}-c1`);
  comment.set("userId", AUTHOR);
  comment.set("createdAt", 1000);
  comment.set("updatedAt", 1000);
  comment.set("body", bodyFromMentionText("make it warmer"));
  comment.set("reactionsByUser", new Y.Map());
  comment.set("metadata", undefined);
  thread.set("resolved", false);
  thread.set("resolvedUpdatedAt", undefined);
  thread.set("resolvedBy", undefined);
  thread.set("metadata", metadata);
}

/**
 * The seeded canvas: a sticky with no replies, a locked sticky, and an image with one thread.
 * @param doc - The canvas document.
 */
function seedCanvas(doc: Y.Doc): void {
  const nodes = doc.getMap<Y.Map<unknown>>(CANVAS_NODES_KEY);
  for (const [id, locked] of [[NOTE, false], [NOTE_LOCKED, true]] as const) {
    const node = new Y.Map<unknown>();
    nodes.set(id, node);
    node.set("id", id);
    node.set("type", "annotation");
    node.set("position", { x: 0, y: 0 });
    const data = new Y.Map<unknown>();
    node.set("data", data);
    for (const [k, v] of Object.entries({ name: "Note", createdAt: 1000, createdBy: AUTHOR, locked, attachments: [], content: "make it warmer" })) data.set(k, v);
    data.set("replies", new Y.Array<Y.Map<unknown>>());
  }
  const image = new Y.Map<unknown>();
  nodes.set(IMAGE, image);
  image.set("id", IMAGE);
  image.set("type", "image");
  image.set("position", { x: 0, y: 0 });
  const data = new Y.Map<unknown>();
  image.set("data", data);
  for (const [k, v] of Object.entries({ name: "Image", createdAt: 1000, createdBy: AUTHOR, locked: false, attachments: [], content: MEDIA_ANCHOR.media })) data.set(k, v);
  const threads = new Y.Map<unknown>();
  data.set(MEDIA_ANNOTATION_THREADS_KEY, threads);
  seedThread(threads, THREAD_MEDIA, { mediaAnchor: MEDIA_ANCHOR });
}

/**
 * The seeded document: one comment thread.
 * @param doc - The Document Space's document.
 */
function seedDocument(doc: Y.Doc): void {
  seedThread(documentCommentThreads(doc), THREAD_DOC);
}

/**
 * Start one instance and open both documents, seeded or copied from another instance.
 * @param from - The instance whose documents this one copies; seeds fresh ones when absent.
 * @returns The instance.
 */
async function boot(from?: Instance): Promise<Instance> {
  const server = createLiveServer();
  const docs: Record<string, Y.Doc> = {};
  const holders: Array<{ disconnect: () => Promise<void> }> = [];
  for (const [name, seed] of [[CANVAS, seedCanvas], [DOCUMENT, seedDocument]] as const) {
    const holder = await server.openDirectConnection(name, { user: { id: "seed" } });
    const source = from?.docs[name];
    await holder.transact((doc) => {
      if (source === undefined) seed(doc);
      else Y.applyUpdate(doc, Y.encodeStateAsUpdate(source), PEER);
    });
    docs[name] = holder.document as unknown as Y.Doc;
    holders.push(holder);
  }
  return {
    server,
    docs,
    close: async () => {
      for (const h of holders) await h.disconnect();
    },
  };
}

/** Writes waiting to reach the other instance, per document and direction. */
let pending: Array<() => void> = [];

/**
 * Carry every write each instance makes to the other, held until `deliver()`.
 * @param a - One instance.
 * @param b - The other.
 */
function link(a: Instance, b: Instance): void {
  for (const name of [CANVAS, DOCUMENT]) {
    for (const [here, there] of [[a, b], [b, a]] as const) {
      here.docs[name]!.on("update", (update: Uint8Array, origin: unknown) => {
        if (origin === PEER) return;
        pending.push(() => Y.applyUpdate(there.docs[name]!, update, PEER));
      });
    }
  }
}

/** Deliver every write still on its way between the instances. */
function deliver(): void {
  const now = pending;
  pending = [];
  for (const apply of now) apply();
}

let a: Instance;
let b: Instance;

beforeEach(async () => {
  redis.store.clear();
  redis.state.takes = 0;
  pending = [];
  a = await boot();
  b = await boot(a);
  link(a, b);
  redis.state.onTake = deliver;
});

afterEach(async () => {
  redis.state.onTake = (): void => undefined;
  await a.close();
  await b.close();
});

// ── Calling ─────────────────────────────────────────────────────────

/** The answer as these cases read it. */
interface Answer {
  id: string;
  ok: boolean;
  error?: { code: string };
}

/** Request ids, fresh for each request as the page makes them (design 3.3, 3.4). */
let seq = 0;

/** Run-once records shared by the instances, as core's live in one Redis. */
let records = memoryRunRecords();

beforeEach(() => {
  records = memoryRunRecords();
});

/**
 * Send one request to one instance.
 * @param at - The instance it arrives on.
 * @param docName - The document it arrives on.
 * @param type - The request type.
 * @param payload - The payload, without `spaceId`.
 * @param userId - The caller.
 * @returns The answer.
 */
async function call(at: Instance, docName: string, type: string, payload: Record<string, unknown>, userId = ASSIGNER): Promise<Answer> {
  seq += 1;
  const spaceId = docName === CANVAS ? SID_CANVAS : SID_DOC;
  const request = { id: `rpc-${String(seq)}`, type, payload: { spaceId, ...payload } };
  return await handleAnnotationRpc(
    { hocuspocus: at.server, runRecords: records, limit: async () => true },
    { userId, role: "editor" },
    docName,
    request as never,
  );
}

/** The three annotations an assignment can be on. */
const SURFACES = {
  sticky: {
    docName: CANVAS,
    type: "annotation:sticky:reply",
    payload: (text: string): Record<string, unknown> => ({ nodeId: NOTE, body: text }),
  },
  document: {
    docName: DOCUMENT,
    type: "annotation:comment:add",
    payload: (text: string): Record<string, unknown> => ({ target: { surface: "document" }, threadId: THREAD_DOC, body: bodyFromMentionText(text) }),
  },
  media: {
    docName: CANVAS,
    type: "annotation:comment:add",
    payload: (text: string): Record<string, unknown> => ({ target: { surface: "canvas-media", nodeId: IMAGE }, threadId: THREAD_MEDIA, body: bodyFromMentionText(text) }),
  },
} as const;
type Surface = keyof typeof SURFACES;

/**
 * Send an assignment reply.
 * @param at - The instance.
 * @param surface - Which annotation.
 * @param messageId - The assignment's message.
 * @param kind - Which reply.
 * @param text - What it says.
 * @returns The answer.
 */
function reply(at: Instance, surface: Surface, messageId: string, kind: "assigned" | "finished", text = `${messageId}:${kind}`): Promise<Answer> {
  const s = SURFACES[surface];
  return call(at, s.docName, s.type, { ...s.payload(text), assignment: { messageId, kind } });
}

// ── Readers ─────────────────────────────────────────────────────────

/**
 * The keys of a record, whatever container the implementation keeps it in.
 * @param value - The record.
 * @returns Its keys.
 */
function keysOf(value: unknown): string[] {
  if (value instanceof Y.Map) return [...value.keys()];
  if (value instanceof Y.Array) return value.toArray().map(String);
  if (Array.isArray(value)) return value.map(String);
  if (typeof value === "object" && value !== null) return Object.keys(value);
  return [];
}

/**
 * The thread an annotation is, for the two thread surfaces.
 * @param inst - The instance.
 * @param surface - Which thread.
 * @returns The thread map.
 */
function threadOf(inst: Instance, surface: "document" | "media"): Y.Map<unknown> {
  if (surface === "document") return documentCommentThreads(inst.docs[DOCUMENT]!).get(THREAD_DOC) as Y.Map<unknown>;
  const data = inst.docs[CANVAS]!.getMap<Y.Map<unknown>>(CANVAS_NODES_KEY).get(IMAGE)!.get("data") as Y.Map<unknown>;
  return (data.get(MEDIA_ANNOTATION_THREADS_KEY) as Y.Map<unknown>).get(THREAD_MEDIA) as Y.Map<unknown>;
}

/**
 * A sticky's data map.
 * @param inst - The instance.
 * @param nodeId - The sticky.
 * @returns Its data.
 */
function stickyData(inst: Instance, nodeId = NOTE): Y.Map<unknown> {
  return inst.docs[CANVAS]!.getMap<Y.Map<unknown>>(CANVAS_NODES_KEY).get(nodeId)!.get("data") as Y.Map<unknown>;
}

/**
 * The record kept on an annotation.
 * @param inst - The instance.
 * @param surface - Which annotation.
 * @returns Its keys.
 */
function recordOf(inst: Instance, surface: Surface): string[] {
  if (surface === "sticky") return keysOf(stickyData(inst).get("agentReplies"));
  const metadata = threadOf(inst, surface).get("metadata");
  const record = metadata instanceof Y.Map ? metadata.get("agentReplies") : (metadata as { agentReplies?: unknown } | undefined)?.agentReplies;
  return keysOf(record);
}

/**
 * What each live reply on an annotation says, in order, the opening comment left out.
 * @param inst - The instance.
 * @param surface - Which annotation.
 * @returns The texts.
 */
function repliesOf(inst: Instance, surface: Surface): string[] {
  if (surface === "sticky") {
    return (stickyData(inst).get("replies") as Y.Array<Y.Map<unknown>>).toArray().map((r) => String(r.get("content")));
  }
  return (threadOf(inst, surface).get("comments") as Y.Array<Y.Map<unknown>>)
    .toArray()
    .slice(1)
    .filter((c) => c.get("deletedAt") === undefined)
    .map((c) => JSON.stringify(c.get("body")));
}

/**
 * The text a reply was written with, as `repliesOf` reads it.
 * @param surface - Which annotation.
 * @param text - The words sent.
 * @returns How they read back.
 */
function asRead(surface: Surface, text: string): string {
  return surface === "sticky" ? text : JSON.stringify(bodyFromMentionText(text));
}

/**
 * The id of the newest reply on an annotation.
 * @param inst - The instance.
 * @param surface - Which annotation.
 * @returns Its id.
 */
function newestReplyId(inst: Instance, surface: Surface): string {
  if (surface === "sticky") {
    const replies = stickyData(inst).get("replies") as Y.Array<Y.Map<unknown>>;
    return String(replies.get(replies.length - 1).get("id"));
  }
  const comments = threadOf(inst, surface).get("comments") as Y.Array<Y.Map<unknown>>;
  return String(comments.get(comments.length - 1).get("id"));
}

/**
 * A document's state, encoded.
 * @param inst - The instance.
 * @param name - The document.
 * @returns The bytes.
 */
function state(inst: Instance, name: string): Uint8Array {
  return Y.encodeStateAsUpdate(inst.docs[name]!);
}

// ── Cases ───────────────────────────────────────────────────────────

describe("handleAnnotationRpc — an assignment reply writes the reply and its record (design 3.5)", () => {
  for (const surface of ["sticky", "document", "media"] as const) {
    it(`writes the ${surface} reply and records <messageId>:<kind> on the annotation, in one transaction`, async () => {
      const doc = a.docs[SURFACES[surface].docName]!;
      let updates = 0;
      const count = (_u: Uint8Array, origin: unknown): void => {
        if (origin !== PEER) updates += 1;
      };
      doc.on("update", count);
      const answer = await reply(a, surface, "m-1", "assigned", "I've assigned this to my Agent \"Scout\"");
      doc.off("update", count);
      expect(answer.ok).toBe(true);
      expect(repliesOf(a, surface)).toEqual([asRead(surface, "I've assigned this to my Agent \"Scout\"")]);
      expect(recordOf(a, surface)).toEqual(["m-1:assigned"]);
      expect(updates).toBe(1);
    });
  }

  it("keeps the record off the reply itself: the reply has only what a manual reply has", async () => {
    await reply(a, "sticky", "m-1", "assigned");
    const added = (stickyData(a).get("replies") as Y.Array<Y.Map<unknown>>).get(0);
    expect(Object.keys(added.toJSON()).sort()).toEqual(["content", "createdAt", "createdBy", "id"]);
  });

  it("writes the assigned and the finished reply of one assignment as two keys", async () => {
    await reply(a, "document", "m-1", "assigned");
    await reply(a, "document", "m-1", "finished");
    expect(repliesOf(a, "document")).toHaveLength(2);
    expect(recordOf(a, "document").sort()).toEqual(["m-1:assigned", "m-1:finished"]);
  });

  it("writes a reply for each of two assignments of the same annotation", async () => {
    await reply(a, "sticky", "m-1", "finished");
    await reply(a, "sticky", "m-2", "finished");
    expect(repliesOf(a, "sticky")).toEqual(["m-1:finished", "m-2:finished"]);
  });

  it("takes the lock on collab Redis for an assignment reply", async () => {
    await reply(a, "sticky", "m-1", "assigned");
    expect(redis.state.takes).toBeGreaterThan(0);
    // Released: nothing is left held once the request is answered.
    expect(redis.store.size).toBe(0);
  });
});

describe("handleAnnotationRpc — a second request for a recorded key writes nothing", () => {
  for (const surface of ["sticky", "document", "media"] as const) {
    it(`answers ok and leaves the ${surface} document byte-identical`, async () => {
      expect((await reply(a, surface, "m-1", "finished")).ok).toBe(true);
      const name = SURFACES[surface].docName;
      const before = state(a, name);
      const again = await reply(a, surface, "m-1", "finished");
      expect(again.ok).toBe(true);
      expect(state(a, name)).toEqual(before);
      expect(repliesOf(a, surface)).toHaveLength(1);
    });
  }

  it("writes nothing for the key even when the second request says other words (another language)", async () => {
    await reply(a, "sticky", "m-1", "finished", "My Agent \"Scout\" has finished");
    await reply(a, "sticky", "m-1", "finished", "我的 Agent「Scout」已处理完毕");
    expect(repliesOf(a, "sticky")).toEqual(["My Agent \"Scout\" has finished"]);
  });
});

describe("handleAnnotationRpc — the record outlives the reply it was written with", () => {
  it("still writes nothing after the sticky reply was rewritten", async () => {
    await reply(a, "sticky", "m-1", "finished");
    const replyId = newestReplyId(a, "sticky");
    expect((await call(a, CANVAS, "annotation:sticky:edit", { nodeId: NOTE, replyId, body: "rewritten by hand" })).ok).toBe(true);
    expect(recordOf(a, "sticky")).toEqual(["m-1:finished"]);
    await reply(a, "sticky", "m-1", "finished");
    expect(repliesOf(a, "sticky")).toEqual(["rewritten by hand"]);
  });

  it("still writes nothing after the sticky reply was deleted", async () => {
    await reply(a, "sticky", "m-1", "finished");
    const replyId = newestReplyId(a, "sticky");
    expect((await call(a, CANVAS, "annotation:sticky:delete", { nodeId: NOTE, replyId })).ok).toBe(true);
    expect(repliesOf(a, "sticky")).toEqual([]);
    expect(recordOf(a, "sticky")).toEqual(["m-1:finished"]);
    await reply(a, "sticky", "m-1", "finished");
    expect(repliesOf(a, "sticky")).toEqual([]);
  });

  for (const surface of ["document", "media"] as const) {
    it(`still writes nothing after the ${surface} comment was rewritten`, async () => {
      await reply(a, surface, "m-1", "assigned");
      const commentId = newestReplyId(a, surface);
      const s = SURFACES[surface];
      const { target, threadId } = s.payload("") as { target: unknown; threadId: string };
      expect((await call(a, s.docName, "annotation:comment:update", { target, threadId, commentId, body: bodyFromMentionText("rewritten") })).ok).toBe(true);
      expect(recordOf(a, surface)).toEqual(["m-1:assigned"]);
      await reply(a, surface, "m-1", "assigned");
      expect(repliesOf(a, surface)).toEqual([asRead(surface, "rewritten")]);
    });

    it(`still writes nothing after the ${surface} comment was deleted`, async () => {
      await reply(a, surface, "m-1", "assigned");
      const commentId = newestReplyId(a, surface);
      const s = SURFACES[surface];
      const { target, threadId } = s.payload("") as { target: unknown; threadId: string };
      expect((await call(a, s.docName, "annotation:comment:delete", { target, threadId, commentId })).ok).toBe(true);
      expect(recordOf(a, surface)).toEqual(["m-1:assigned"]);
      await reply(a, surface, "m-1", "assigned");
      expect(repliesOf(a, surface)).toEqual([]);
    });
  }
});

describe("handleAnnotationRpc — replies without an assignment, as today", () => {
  for (const surface of ["sticky", "document", "media"] as const) {
    it(`writes every ${surface} reply sent under a new id, the same words included, and keeps no record`, async () => {
      const s = SURFACES[surface];
      expect((await call(a, s.docName, s.type, s.payload("agreed"))).ok).toBe(true);
      expect((await call(a, s.docName, s.type, s.payload("agreed"))).ok).toBe(true);
      expect(repliesOf(a, surface)).toEqual([asRead(surface, "agreed"), asRead(surface, "agreed")]);
      expect(recordOf(a, surface)).toEqual([]);
    });
  }
});

describe("handleAnnotationRpc — an assignment reply collab refuses records nothing", () => {
  it("leaves a locked sticky byte-identical, no record included", async () => {
    const before = state(a, CANVAS);
    const answer = await call(a, CANVAS, "annotation:sticky:reply", { nodeId: NOTE_LOCKED, body: "m-1:finished", assignment: { messageId: "m-1", kind: "finished" } });
    expect(answer.ok).toBe(false);
    expect(state(a, CANVAS)).toEqual(before);
  });

  it("leaves the document byte-identical for a viewer", async () => {
    const before = state(a, DOCUMENT);
    seq += 1;
    const answer = (await handleAnnotationRpc(
      { hocuspocus: a.server, runRecords: records, limit: async () => true },
      { userId: ASSIGNER, role: "viewer" },
      DOCUMENT,
      { id: `rpc-${String(seq)}`, type: "annotation:comment:add", payload: { spaceId: SID_DOC, ...SURFACES.document.payload("x"), assignment: { messageId: "m-1", kind: "finished" } } } as never,
    )) as unknown as Answer;
    expect(answer.ok).toBe(false);
    expect(state(a, DOCUMENT)).toEqual(before);
  });
});

describe("handleAnnotationRpc — two instances write one assignment once", () => {
  for (const surface of ["sticky", "document", "media"] as const) {
    it(`leaves exactly one ${surface} reply when both instances take the same key at once`, async () => {
      const [first, second] = await Promise.all([reply(a, surface, "m-1", "finished"), reply(b, surface, "m-1", "finished")]);
      expect(first.ok).toBe(true);
      expect(second.ok).toBe(true);
      deliver();
      expect(repliesOf(a, surface)).toEqual([asRead(surface, "m-1:finished")]);
      expect(repliesOf(b, surface)).toEqual(repliesOf(a, surface));
      expect(recordOf(a, surface)).toEqual(["m-1:finished"]);
    });
  }
});

describe("handleAnnotationRpc — property: one reply per key, however requests repeat and interleave", () => {
  it("ends with exactly one reply for each key sent, on every instance", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom<Surface>("sticky", "document", "media"),
        fc.array(
          fc.record({
            on: fc.constantFrom("a", "b"),
            messageId: fc.constantFrom("m-1", "m-2"),
            kind: fc.constantFrom<"assigned" | "finished">("assigned", "finished"),
            // Requests in one wave go out together; waves follow one another.
            wave: fc.integer({ min: 0, max: 2 }),
          }),
          { minLength: 1, maxLength: 6 },
        ),
        async (surface, sends) => {
          await a.close();
          await b.close();
          redis.store.clear();
          pending = [];
          a = await boot();
          b = await boot(a);
          link(a, b);
          for (const wave of [0, 1, 2]) {
            const now = sends.filter((s) => s.wave === wave);
            const answers = await Promise.all(now.map((s) => reply(s.on === "a" ? a : b, surface, s.messageId, s.kind)));
            for (const answer of answers) expect(answer.ok).toBe(true);
          }
          deliver();
          const keys = [...new Set(sends.map((s) => `${s.messageId}:${s.kind}`))].sort();
          const written = repliesOf(a, surface);
          expect([...written].sort()).toEqual(keys.map((k) => asRead(surface, k)).sort());
          expect(repliesOf(b, surface).sort()).toEqual([...written].sort());
          expect(recordOf(a, surface).sort()).toEqual(keys);
        },
      ),
      { numRuns: 25 },
    );
  }, 120_000);
});
