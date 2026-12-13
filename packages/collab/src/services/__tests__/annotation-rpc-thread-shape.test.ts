// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Threads collab writes look exactly like the threads the web writes today (inner#2291 design 4.4): the web's thread
 * stores for document comments, canvas media annotations and Motion annotations are BlockNote's `YjsThreadStore`, so
 * each `annotation:*` thread operation is run twice, once through `handleAnnotationRpc` on a live document and once
 * through `YjsThreadStore` on a copy, and the two thread maps are compared with ids and timestamps blanked.
 *
 * Needs `@blocknote/core`, which the implementation adds to collab's dependencies (design 4.4); until then this file
 * fails to load.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import { YjsThreadStore } from "@blocknote/core/yjs";
import type * as ConfigModule from "@collab/config.js";

vi.mock("@breatic/core", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }),
  accountActivityRepo: { recordActivity: vi.fn(async () => undefined) },
}));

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
  documentBodyFragment,
  documentCommentThreads,
  documentSpaceDocName,
  webAnimationAnnotationThreads,
  webAnimationSpaceDocName,
} from "@breatic/shared";
import { createLiveServer } from "../../__tests__/helpers/live-hocuspocus.js";
import { handleAnnotationRpc } from "@collab/services/annotation-rpc.js";
import { memoryRunRecords } from "../../__tests__/helpers/memory-run-records.js";

const PID = "11111111-1111-4111-8111-111111111111";
const SID = "22222222-2222-4222-8222-222222222201";
const IMAGE = "d0000000-0000-4000-8000-000000000004";
const AUTHOR = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const OTHER = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const MEDIA_ANCHOR = { media: "https://assets.example.test/a.png", time: null, frame: null, pin: { x: 0.5, y: 0.5 }, marks: [] };
const MOTION_ANCHOR = { executionId: "99999999-9999-4999-8999-999999999999", timeSeconds: 1.5, point: null };

/** An auth that allows everything: who may do what is `annotation-rpc.test.ts`'s subject, not this file's. */
const ALLOW_ALL = new Proxy({}, { get: () => () => true });

/** One surface: the document it lives in, where its threads are, and how a create aims at it. */
interface Surface {
  name: string;
  docName: string;
  seed: (doc: Y.Doc) => void;
  threads: (doc: Y.Doc) => Y.Map<unknown>;
  target: (doc: Y.Doc, create: boolean) => Record<string, unknown>;
  threadMetadata: Record<string, unknown> | undefined;
  commentMetadata?: Record<string, unknown>;
}

/**
 * The first paragraph's text of a seeded document.
 * @param doc - The document.
 * @returns The text.
 */
function firstText(doc: Y.Doc): Y.XmlText {
  const group = documentBodyFragment(doc).get(0) as Y.XmlElement;
  return ((group.get(0) as Y.XmlElement).get(0) as Y.XmlElement).get(0) as Y.XmlText;
}

/**
 * A relative position, encoded as the browser sends it.
 * @param text - The text.
 * @param index - The index.
 * @returns Base64 of `Y.encodeRelativePosition`.
 */
function rel(text: Y.XmlText, index: number): string {
  return Buffer.from(Y.encodeRelativePosition(Y.createRelativePositionFromTypeIndex(text, index))).toString("base64");
}

/**
 * Seed a document body of one paragraph.
 * @param doc - The document.
 */
function seedBody(doc: Y.Doc): void {
  const group = new Y.XmlElement("blockGroup");
  documentBodyFragment(doc).push([group]);
  const container = new Y.XmlElement("blockContainer");
  group.push([container]);
  container.setAttribute("id", "b1");
  const paragraph = new Y.XmlElement("paragraph");
  container.push([paragraph]);
  const text = new Y.XmlText();
  paragraph.push([text]);
  text.insert(0, "Hello world");
}

/**
 * Seed a canvas with one image node and its empty thread map.
 * @param doc - The canvas document.
 */
function seedImage(doc: Y.Doc): void {
  const node = new Y.Map<unknown>();
  doc.getMap<Y.Map<unknown>>(CANVAS_NODES_KEY).set(IMAGE, node);
  node.set("id", IMAGE);
  node.set("type", "image");
  node.set("position", { x: 0, y: 0 });
  const data = new Y.Map<unknown>();
  node.set("data", data);
  for (const [k, v] of Object.entries({ name: "Image", createdAt: 1, createdBy: AUTHOR, locked: false, attachments: [], content: MEDIA_ANCHOR.media })) data.set(k, v);
  data.set(MEDIA_ANNOTATION_THREADS_KEY, new Y.Map<unknown>());
}

/**
 * A canvas image node's thread map.
 * @param doc - The canvas document.
 * @returns The map.
 */
function imageThreads(doc: Y.Doc): Y.Map<unknown> {
  const data = doc.getMap<Y.Map<unknown>>(CANVAS_NODES_KEY).get(IMAGE)!.get("data") as Y.Map<unknown>;
  return data.get(MEDIA_ANNOTATION_THREADS_KEY) as Y.Map<unknown>;
}

const SURFACES: readonly Surface[] = [
  {
    name: "document words",
    docName: documentSpaceDocName(PID, SID),
    seed: seedBody,
    threads: documentCommentThreads,
    target: (doc, create) => ({ surface: "document", ...(create ? { segments: [{ start: rel(firstText(doc), 0), end: rel(firstText(doc), 5) }] } : {}) }),
    threadMetadata: undefined,
  },
  {
    name: "document Agent landing",
    docName: documentSpaceDocName(PID, SID),
    seed: seedBody,
    threads: documentCommentThreads,
    target: (doc, create) => ({ surface: "document", ...(create ? { segments: [{ start: rel(firstText(doc), 0), end: rel(firstText(doc), 5) }] } : {}) }),
    threadMetadata: { proposalId: "p-1" },
    commentMetadata: { fromAgent: true },
  },
  {
    name: "canvas media",
    docName: canvasSpaceDocName(PID, SID),
    seed: seedImage,
    threads: imageThreads,
    target: () => ({ surface: "canvas-media", nodeId: IMAGE }),
    threadMetadata: { mediaAnchor: MEDIA_ANCHOR },
  },
  {
    name: "Motion",
    docName: webAnimationSpaceDocName(PID, SID),
    seed: () => undefined,
    threads: webAnimationAnnotationThreads,
    target: () => ({ surface: "motion" }),
    threadMetadata: { webAnimationAnchor: MOTION_ANCHOR },
  },
];

const ID_KEYS = new Set(["id"]);
const TIME_KEYS = new Set(["createdAt", "updatedAt", "resolvedUpdatedAt", "deletedAt"]);

/**
 * A thread map as comparable data: each Yjs type named, every key kept (an undefined value included), ids and times
 * blanked.
 * @param value - A value from the map.
 * @param key - The key it sits under.
 * @returns The comparable form.
 */
function shape(value: unknown, key?: string): unknown {
  if (key !== undefined && ID_KEYS.has(key) && typeof value === "string") return "<id>";
  if (key !== undefined && TIME_KEYS.has(key) && typeof value === "number") return "<time>";
  if (value instanceof Y.Map) {
    const entries = [...(value as Y.Map<unknown>).entries()].sort(([a], [b]) => a.localeCompare(b));
    return { "Y.Map": entries.map(([k, v]) => [k, shape(v, k)]) };
  }
  if (value instanceof Y.Array) return { "Y.Array": (value as Y.Array<unknown>).toArray().map((v) => shape(v)) };
  return value;
}

/**
 * The comparable form of every thread in a map, in creation order of their first comment's body.
 * @param threads - The thread map.
 * @returns The threads.
 */
function threadsShape(threads: Y.Map<unknown>): unknown[] {
  return [...threads.values()].map((t) => shape(t));
}

/** The two sides of one surface. */
interface Pair {
  live: Y.Doc;
  copy: Y.Doc;
  store: YjsThreadStore;
  close: () => Promise<void>;
}

/** The server every case uses. */
let server: ReturnType<typeof createLiveServer>;
const pairs: Pair[] = [];

beforeEach(() => {
  server = createLiveServer();
});

afterEach(async () => {
  for (const p of pairs.splice(0)) await p.close();
});

/**
 * Seed a surface live and as a copy, the copy written through a `YjsThreadStore` acting as `userId`.
 * @param surface - The surface.
 * @param userId - Who the store writes as.
 * @returns Both sides.
 */
async function pair(surface: Surface, userId: string): Promise<Pair> {
  const holder = await server.openDirectConnection(surface.docName, { user: { id: "seed" } });
  await holder.transact((doc) => surface.seed(doc));
  const live = holder.document as unknown as Y.Doc;
  const copy = new Y.Doc();
  surface.seed(copy);
  const store = new YjsThreadStore(userId, surface.threads(copy), ALLOW_ALL as never);
  const p = { live, copy, store, close: () => holder.disconnect() };
  pairs.push(p);
  return p;
}

/**
 * Send one request as a commenter.
 * @param userId - The caller.
 * @param surface - Where.
 * @param type - The request type.
 * @param payload - The payload, without `spaceId`.
 * @returns The answer's result.
 */
async function rpc(userId: string, surface: Surface, type: string, payload: Record<string, unknown>): Promise<Record<string, unknown> | undefined> {
  const answer = (await handleAnnotationRpc(
    { hocuspocus: server, runRecords: memoryRunRecords(), limit: async () => true },
    { userId, role: "commenter" },
    surface.docName,
    { id: "rpc-1", type, payload: { spaceId: SID, ...payload } } as never,
  )) as unknown as { ok: boolean; result?: Record<string, unknown>; error?: unknown };
  expect(answer, JSON.stringify(answer)).toMatchObject({ ok: true });
  return answer.result;
}

/**
 * The id of the last comment of a thread.
 * @param threads - The thread map.
 * @param threadId - The thread.
 * @returns The comment id.
 */
function lastCommentId(threads: Y.Map<unknown>, threadId: string): string {
  const comments = (threads.get(threadId) as Y.Map<unknown>).get("comments") as Y.Array<Y.Map<unknown>>;
  return comments.get(comments.length - 1).get("id") as string;
}

describe.each(SURFACES)("threads on $name are written as YjsThreadStore writes them", (surface) => {
  it("matches create, add, update, resolve, reopen, comment delete and thread delete step by step", async () => {
    const p = await pair(surface, AUTHOR);
    const liveThreads = surface.threads(p.live);
    const copyThreads = surface.threads(p.copy);
    const first = bodyFromMentionText("first");

    const created = await rpc(AUTHOR, surface, "annotation:thread:create", {
      target: surface.target(p.live, true),
      body: first,
      ...(surface.threadMetadata ? { threadMetadata: surface.threadMetadata } : {}),
      ...(surface.commentMetadata ? { commentMetadata: surface.commentMetadata } : {}),
    });
    const liveId = created?.threadId as string;
    const copyThread = await p.store.createThread({
      initialComment: { body: first as never, ...(surface.commentMetadata ? { metadata: surface.commentMetadata } : {}) },
      ...(surface.threadMetadata ? { metadata: surface.threadMetadata } : {}),
    });
    const copyId = copyThread.id;
    expect(threadsShape(liveThreads)).toStrictEqual(threadsShape(copyThreads));

    // A reply by someone else: the copy's store writes as its own user, so a second store answers for OTHER.
    const other = new YjsThreadStore(OTHER, copyThreads, ALLOW_ALL as never);
    const reply = bodyFromMentionText("reply");
    await rpc(OTHER, surface, "annotation:comment:add", { target: surface.target(p.live, false), threadId: liveId, body: reply });
    await other.addComment({ threadId: copyId, comment: { body: reply as never } });
    expect(threadsShape(liveThreads)).toStrictEqual(threadsShape(copyThreads));

    const rewritten = bodyFromMentionText("reply, rewritten");
    await rpc(OTHER, surface, "annotation:comment:update", {
      target: surface.target(p.live, false),
      threadId: liveId,
      commentId: lastCommentId(liveThreads, liveId),
      body: rewritten,
    });
    await other.updateComment({ threadId: copyId, commentId: lastCommentId(copyThreads, copyId), comment: { body: rewritten as never } });
    expect(threadsShape(liveThreads)).toStrictEqual(threadsShape(copyThreads));

    await rpc(OTHER, surface, "annotation:thread:resolve", { target: surface.target(p.live, false), threadId: liveId });
    await other.resolveThread({ threadId: copyId });
    expect(threadsShape(liveThreads)).toStrictEqual(threadsShape(copyThreads));

    await rpc(OTHER, surface, "annotation:thread:unresolve", { target: surface.target(p.live, false), threadId: liveId });
    await other.unresolveThread({ threadId: copyId });
    expect(threadsShape(liveThreads)).toStrictEqual(threadsShape(copyThreads));

    await rpc(OTHER, surface, "annotation:comment:delete", {
      target: surface.target(p.live, false),
      threadId: liveId,
      commentId: lastCommentId(liveThreads, liveId),
    });
    await other.deleteComment({ threadId: copyId, commentId: lastCommentId(copyThreads, copyId) });
    expect(threadsShape(liveThreads)).toStrictEqual(threadsShape(copyThreads));

    await rpc(AUTHOR, surface, "annotation:thread:delete", { target: surface.target(p.live, false), threadId: liveId });
    await p.store.deleteThread({ threadId: copyId });
    expect(threadsShape(liveThreads)).toStrictEqual(threadsShape(copyThreads));
    expect(liveThreads.size).toBe(0);
  });

  it("deletes the whole thread when its only comment is deleted, as YjsThreadStore does", async () => {
    const p = await pair(surface, AUTHOR);
    const liveThreads = surface.threads(p.live);
    const copyThreads = surface.threads(p.copy);
    const body = bodyFromMentionText("only");
    const created = await rpc(AUTHOR, surface, "annotation:thread:create", {
      target: surface.target(p.live, true),
      body,
      ...(surface.threadMetadata ? { threadMetadata: surface.threadMetadata } : {}),
      ...(surface.commentMetadata ? { commentMetadata: surface.commentMetadata } : {}),
    });
    const liveId = created?.threadId as string;
    const copyThread = await p.store.createThread({
      initialComment: { body: body as never, ...(surface.commentMetadata ? { metadata: surface.commentMetadata } : {}) },
      ...(surface.threadMetadata ? { metadata: surface.threadMetadata } : {}),
    });
    await rpc(AUTHOR, surface, "annotation:comment:delete", { target: surface.target(p.live, false), threadId: liveId, commentId: lastCommentId(liveThreads, liveId) });
    await p.store.deleteComment({ threadId: copyThread.id, commentId: lastCommentId(copyThreads, copyThread.id) });
    expect(threadsShape(liveThreads)).toStrictEqual(threadsShape(copyThreads));
    expect(liveThreads.has(liveId)).toBe(false);
  });
});
