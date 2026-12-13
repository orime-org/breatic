// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Collab writes every annotation on the caller's behalf (inner#2291 design 4.2 to 4.4): a page sends an
 * `annotation:*` request on the Space document's own connection, and `handleAnnotationRpc` checks it and writes with a
 * direct connection. A commenter's connection is read-only, so this is the only way their annotations land.
 *
 * Each case runs the handler against a real Hocuspocus instance with no network and no storage: a direct connection
 * held open for the whole case keeps the seeded document loaded, and every assertion reads that live document. A
 * refusal is checked by comparing the document's encoded state before and after, byte for byte.
 *
 * Thread shapes are compared with BlockNote's own `YjsThreadStore` in `annotation-rpc-thread-shape.test.ts`, and the
 * comment mark's attribute key with y-prosemirror's in `annotation-rpc-mark-key.test.ts`; both need the dependencies
 * the implementation adds to collab.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import fc from "fast-check";
import * as Y from "yjs";
import type { Hocuspocus, Document } from "@hocuspocus/server";
import type * as ConfigModule from "@collab/config.js";

/** The handler's logs: an error for a failure it answers for, a warning for an auth failure or a rate-limit hit. */
const logged = vi.hoisted(() => ({ error: vi.fn(), warn: vi.fn() }));

vi.mock("@breatic/core", async (importOriginal) => {
  const orig = await importOriginal<Record<string, unknown>>();
  return {
    ...orig,
    createLogger: () => ({ info: vi.fn(), warn: logged.warn, error: logged.error, debug: vi.fn() }),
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

// The repository's size configuration, so whether a document is tracked does not depend on the yaml on disk.
vi.mock("@collab/config.js", async (importOriginal) => {
  const real = await importOriginal<typeof ConfigModule>();
  const { D_CONFIG } = await import("../../__tests__/helpers/document-size-fixtures.js");
  return { ...real, getCollabConfig: () => ({ ...real.getCollabConfig(), ...D_CONFIG }) };
});

import {
  CANVAS_NODES_KEY,
  COLLAB_DOCUMENT_TOO_LARGE_REASON,
  MEDIA_ANNOTATION_THREADS_KEY,
  bodyFromMentionText,
  canvasSpaceDocName,
  documentBodyFragment,
  documentCommentThreads,
  documentSpaceDocName,
  projectMetaDocName,
  threeDSpaceDocName,
  webAnimationAnnotationThreads,
  webAnimationSpaceDocName,
} from "@breatic/shared";
import { createLiveServer } from "../../__tests__/helpers/live-hocuspocus.js";
import { memoryRunRecords } from "../../__tests__/helpers/memory-run-records.js";
import { D } from "../../__tests__/helpers/document-size-fixtures.js";
import { forget, openDocSizeRecord, recordExact } from "@collab/services/document-size.js";
import { handleAnnotationRpc } from "@collab/services/annotation-rpc.js";

// ── Fixture ids ─────────────────────────────────────────────────────

const PID = "11111111-1111-4111-8111-111111111111";
const SID_CANVAS = "22222222-2222-4222-8222-222222222201";
const SID_DOC = "22222222-2222-4222-8222-222222222202";
const SID_MOTION = "22222222-2222-4222-8222-222222222203";
const SID_3D = "22222222-2222-4222-8222-222222222204";
const CANVAS = canvasSpaceDocName(PID, SID_CANVAS);
const DOCUMENT = documentSpaceDocName(PID, SID_DOC);
const MOTION = webAnimationSpaceDocName(PID, SID_MOTION);

const AUTHOR = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const OTHER = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const OWNER = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";

const NOTE = "d0000000-0000-4000-8000-000000000001";
const NOTE_LOCKED = "d0000000-0000-4000-8000-000000000002";
const TEXT_NODE = "d0000000-0000-4000-8000-000000000003";
const IMAGE = "d0000000-0000-4000-8000-000000000004";
const IMAGE_LOCKED = "d0000000-0000-4000-8000-000000000005";
const REPLY = "e0000000-0000-4000-8000-000000000001";
const THREAD_MEDIA = "f0000000-0000-4000-8000-000000000001";
const COMMENT_MEDIA = "f0000000-0000-4000-8000-000000000002";
const THREAD_MOTION = "f0000000-0000-4000-8000-000000000003";
const COMMENT_MOTION = "f0000000-0000-4000-8000-000000000004";
const THREAD_DOC = "f0000000-0000-4000-8000-000000000005";
const COMMENT_DOC = "f0000000-0000-4000-8000-000000000006";
const COMMENT_DOC_2 = "f0000000-0000-4000-8000-000000000007";

const MEDIA_ANCHOR = { media: "https://assets.example.test/a.png", time: null, frame: null, pin: { x: 0.5, y: 0.5 }, marks: [] };
const MOTION_ANCHOR = { executionId: "99999999-9999-4999-8999-999999999999", timeSeconds: 1.5, point: null };
const BODY = bodyFromMentionText("looks good");

/** What y-prosemirror's sync plugin accepts as a hashed mark name (`sync-plugin.js` `hashedMarkNameRegex`). */
const HASHED_COMMENT_KEY = /^comment--[a-zA-Z0-9+/=]{8}$/;

/** The four roles, and role strings no ladder knows. */
type Role = "viewer" | "commenter" | "editor" | "owner";

// ── World ───────────────────────────────────────────────────────────

/** A rate limit that lets every request through, for the cases that are not about it (inner#2291). */
const UNLIMITED = async (): Promise<boolean> => true;

/** One live server with the three Space documents loaded and held open. */
interface World {
  server: Hocuspocus;
  docs: Record<string, Y.Doc>;
  close: () => Promise<void>;
}

let world: World;

/**
 * Write one thread in the shape BlockNote's `threadToYMap` writes, attached before it is filled.
 * @param threads - The thread map.
 * @param threadId - The thread id.
 * @param comments - Its comments, first one opening it.
 * @param metadata - The thread's metadata.
 */
function seedThread(
  threads: Y.Map<unknown>,
  threadId: string,
  comments: ReadonlyArray<{ id: string; userId: string; text: string }>,
  metadata?: Record<string, unknown>,
): void {
  const thread = new Y.Map<unknown>();
  threads.set(threadId, thread);
  thread.set("id", threadId);
  thread.set("createdAt", 1000);
  thread.set("updatedAt", 1000);
  const list = new Y.Array<Y.Map<unknown>>();
  thread.set("comments", list);
  for (const c of comments) {
    const comment = new Y.Map<unknown>();
    list.push([comment]);
    comment.set("id", c.id);
    comment.set("userId", c.userId);
    comment.set("createdAt", 1000);
    comment.set("updatedAt", 1000);
    comment.set("body", bodyFromMentionText(c.text));
    comment.set("reactionsByUser", new Y.Map());
    comment.set("metadata", undefined);
  }
  thread.set("resolved", false);
  thread.set("resolvedUpdatedAt", undefined);
  thread.set("resolvedBy", undefined);
  thread.set("metadata", metadata);
}

/**
 * Write one canvas node the way the canvas writes it: an entry map holding a data map.
 * @param nodes - The nodes map.
 * @param id - Node id.
 * @param type - Node type.
 * @param data - Plain data fields.
 * @returns The data map.
 */
function seedNode(nodes: Y.Map<Y.Map<unknown>>, id: string, type: string, data: Record<string, unknown>): Y.Map<unknown> {
  const node = new Y.Map<unknown>();
  nodes.set(id, node);
  node.set("id", id);
  node.set("type", type);
  node.set("position", { x: 0, y: 0 });
  const map = new Y.Map<unknown>();
  node.set("data", map);
  for (const [k, v] of Object.entries(data)) map.set(k, v);
  return map;
}

/**
 * The seeded canvas: a sticky with one reply, a locked sticky, a text node, an image with one thread and a locked image.
 * @param doc - The canvas document.
 */
function seedCanvas(doc: Y.Doc): void {
  const nodes = doc.getMap<Y.Map<unknown>>(CANVAS_NODES_KEY);
  for (const [id, locked] of [[NOTE, false], [NOTE_LOCKED, true]] as const) {
    const data = seedNode(nodes, id, "annotation", { name: "Note", createdAt: 1000, createdBy: AUTHOR, locked, attachments: [], content: "first words" });
    const replies = new Y.Array<Y.Map<unknown>>();
    data.set("replies", replies);
    const reply = new Y.Map<unknown>();
    replies.push([reply]);
    reply.set("id", REPLY);
    reply.set("content", "a reply");
    reply.set("createdBy", AUTHOR);
    reply.set("createdAt", 1001);
  }
  seedNode(nodes, TEXT_NODE, "text", { name: "Text", createdAt: 1000, createdBy: AUTHOR, locked: false, attachments: [], content: "plain" });
  for (const [id, locked] of [[IMAGE, false], [IMAGE_LOCKED, true]] as const) {
    const data = seedNode(nodes, id, "image", { name: "Image", createdAt: 1000, createdBy: AUTHOR, locked, attachments: [], content: MEDIA_ANCHOR.media });
    const threads = new Y.Map<unknown>();
    data.set(MEDIA_ANNOTATION_THREADS_KEY, threads);
    seedThread(threads, id === IMAGE ? THREAD_MEDIA : "locked-thread", [{ id: COMMENT_MEDIA, userId: AUTHOR, text: "on the image" }], { mediaAnchor: MEDIA_ANCHOR });
  }
}

/**
 * One body block: a block container with an id holding one element.
 * @param group - The block group.
 * @param id - The block id.
 * @param content - The block's content element, filled after it is attached.
 * @param fill - Fills the content element once attached.
 */
function seedBlock(group: Y.XmlElement, id: string, content: Y.XmlElement, fill: (el: Y.XmlElement) => void): void {
  const container = new Y.XmlElement("blockContainer");
  group.push([container]);
  container.setAttribute("id", id);
  container.push([content]);
  fill(content);
}

/**
 * The seeded document: two paragraphs, an uploaded picture and a picture still uploading, and one thread of two comments.
 * @param doc - The document Space's document.
 */
function seedDocument(doc: Y.Doc): void {
  const group = new Y.XmlElement("blockGroup");
  documentBodyFragment(doc).push([group]);
  for (const [id, words] of [["b1", "Hello world"], ["b2", "Second line"]] as const) {
    seedBlock(group, id, new Y.XmlElement("paragraph"), (p) => {
      const text = new Y.XmlText();
      p.push([text]);
      text.insert(0, words);
    });
  }
  seedBlock(group, "m1", new Y.XmlElement("image"), (img) => {
    img.setAttribute("url", "https://assets.example.test/up.png");
    img.setAttribute("uploadId", "");
  });
  seedBlock(group, "m2", new Y.XmlElement("image"), (img) => {
    img.setAttribute("url", "");
    img.setAttribute("uploadId", "up-2");
  });
  seedThread(documentCommentThreads(doc), THREAD_DOC, [
    { id: COMMENT_DOC, userId: AUTHOR, text: "opening" },
    { id: COMMENT_DOC_2, userId: OTHER, text: "answer" },
  ]);
}

/**
 * The seeded Motion document: one thread.
 * @param doc - The Motion Space's document.
 */
function seedMotion(doc: Y.Doc): void {
  seedThread(webAnimationAnnotationThreads(doc), THREAD_MOTION, [{ id: COMMENT_MOTION, userId: AUTHOR, text: "at 1.5s" }], { webAnimationAnchor: MOTION_ANCHOR });
}

/**
 * Start a server and load the three seeded Space documents, each held open by a direct connection.
 * @returns The world.
 */
async function boot(): Promise<World> {
  const server = createLiveServer();
  const docs: Record<string, Y.Doc> = {};
  const holders: Array<{ disconnect: () => Promise<void> }> = [];
  for (const [name, seed] of [[CANVAS, seedCanvas], [DOCUMENT, seedDocument], [MOTION, seedMotion]] as const) {
    const holder = await server.openDirectConnection(name, { user: { id: "seed" } });
    await holder.transact((doc) => seed(doc));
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

beforeEach(async () => {
  world = await boot();
});

afterEach(async () => {
  await world.close();
});

// ── Calling ─────────────────────────────────────────────────────────

/** The answer as these cases read it. */
interface Answer {
  id: string;
  ok: boolean;
  result?: Record<string, unknown>;
  error?: { code: string; message: string };
}

/**
 * Send one request.
 * @param role - The caller's role.
 * @param userId - The caller's user id.
 * @param docName - The document the request arrived on.
 * @param type - The request type.
 * @param payload - The payload, without `spaceId` (taken from `docName` unless given).
 * @param w - The world.
 * @returns The answer.
 */
async function call(
  role: string,
  userId: string,
  docName: string,
  type: string,
  payload: Record<string, unknown>,
  w: World = world,
): Promise<Answer> {
  const spaceId = docName.split("-").slice(-5).join("-");
  const request = { id: "rpc-1", type, payload: { spaceId, ...payload } };
  // Fresh records per call: these cases reuse one request id for unrelated requests; run-once has its own cases.
  const answer = (await handleAnnotationRpc({ hocuspocus: w.server, runRecords: memoryRunRecords(), limit: UNLIMITED }, { userId, role: role as Role }, docName, request as never)) as unknown as Answer;
  expect(answer.id).toBe("rpc-1");
  return answer;
}

/**
 * A document's whole state, encoded.
 * @param name - The document name.
 * @param w - The world.
 * @returns The encoded state.
 */
function state(name: string, w: World = world): Uint8Array {
  return Y.encodeStateAsUpdate(w.docs[name]!);
}

/**
 * Send a request and assert it was refused and changed nothing anywhere.
 * @param role - The caller's role.
 * @param userId - The caller.
 * @param docName - Where it arrived.
 * @param type - Its type.
 * @param payload - Its payload.
 * @param code - The error code expected, when one is pinned.
 * @returns The answer.
 */
async function refused(role: string, userId: string, docName: string, type: string, payload: Record<string, unknown>, code?: string): Promise<Answer> {
  const before = [CANVAS, DOCUMENT, MOTION].map((n) => state(n));
  const answer = await call(role, userId, docName, type, payload);
  expect(answer.ok).toBe(false);
  if (code !== undefined) expect(answer.error?.code).toBe(code);
  expect([CANVAS, DOCUMENT, MOTION].map((n) => state(n))).toEqual(before);
  return answer;
}

// ── Readers ─────────────────────────────────────────────────────────

/**
 * A canvas node's entry.
 * @param id - Node id.
 * @returns The entry, or undefined.
 */
function node(id: string): Y.Map<unknown> | undefined {
  return world.docs[CANVAS]!.getMap<Y.Map<unknown>>(CANVAS_NODES_KEY).get(id);
}

/**
 * A canvas node's data map.
 * @param id - Node id.
 * @returns The data map.
 */
function dataOf(id: string): Y.Map<unknown> {
  return node(id)!.get("data") as Y.Map<unknown>;
}

/**
 * A media node's thread map.
 * @param id - Node id.
 * @returns The thread map.
 */
function mediaThreads(id: string): Y.Map<Y.Map<unknown>> {
  return dataOf(id).get(MEDIA_ANNOTATION_THREADS_KEY) as Y.Map<Y.Map<unknown>>;
}

/**
 * A paragraph's text in the seeded document body.
 * @param index - 0 for "Hello world", 1 for "Second line".
 * @param w - The world.
 * @returns The text.
 */
function paragraphText(index: number, w: World = world): Y.XmlText {
  const group = documentBodyFragment(w.docs[DOCUMENT]!).get(0) as Y.XmlElement;
  const container = group.get(index) as Y.XmlElement;
  return (container.get(0) as Y.XmlElement).get(0) as Y.XmlText;
}

/**
 * A relative position in a text, encoded as the browser sends it.
 * @param text - The text.
 * @param index - The character index.
 * @returns Base64 of `Y.encodeRelativePosition`.
 */
function rel(text: Y.XmlText, index: number): string {
  return Buffer.from(Y.encodeRelativePosition(Y.createRelativePositionFromTypeIndex(text, index))).toString("base64");
}

/** One run of a text and the comment marks on it. */
interface Run {
  insert: string;
  marks: Array<{ key: string; value: unknown }>;
}

/**
 * A text's runs with their comment marks.
 * @param text - The text.
 * @returns The runs.
 */
function runs(text: Y.XmlText): Run[] {
  return (text.toDelta() as Array<{ insert: unknown; attributes?: Record<string, unknown> }>).map((d) => ({
    insert: String(d.insert),
    marks: Object.entries(d.attributes ?? {})
      .filter(([key]) => key.startsWith("comment"))
      .map(([key, value]) => ({ key, value })),
  }));
}

/**
 * Every comment mark in the seeded body.
 * @returns The marks with the text they cover.
 */
function allMarks(): Array<{ insert: string; key: string; value: unknown }> {
  return [0, 1].flatMap((i) => runs(paragraphText(i)).flatMap((r) => r.marks.map((m) => ({ insert: r.insert, ...m }))));
}

// ── Role ────────────────────────────────────────────────────────────

/** One valid request of each type against the seeded documents. */
const EVERY_TYPE: ReadonlyArray<[string, string, Record<string, unknown>]> = [
  [CANVAS, "annotation:sticky:create", { name: "Note", position: { x: 1, y: 2 }, body: "a note" }],
  [CANVAS, "annotation:sticky:reply", { nodeId: NOTE, body: "a reply" }],
  [CANVAS, "annotation:sticky:edit", { nodeId: NOTE, body: "rewritten" }],
  [CANVAS, "annotation:sticky:delete", { nodeId: NOTE, replyId: REPLY }],
  [CANVAS, "annotation:thread:create", { target: { surface: "canvas-media", nodeId: IMAGE }, body: BODY, threadMetadata: { mediaAnchor: MEDIA_ANCHOR } }],
  [MOTION, "annotation:comment:add", { target: { surface: "motion" }, threadId: THREAD_MOTION, body: BODY }],
  [MOTION, "annotation:comment:update", { target: { surface: "motion" }, threadId: THREAD_MOTION, commentId: COMMENT_MOTION, body: BODY }],
  [DOCUMENT, "annotation:comment:delete", { target: { surface: "document" }, threadId: THREAD_DOC, commentId: COMMENT_DOC_2 }],
  [DOCUMENT, "annotation:thread:resolve", { target: { surface: "document" }, threadId: THREAD_DOC }],
  [DOCUMENT, "annotation:thread:unresolve", { target: { surface: "document" }, threadId: THREAD_DOC }],
  [DOCUMENT, "annotation:thread:delete", { target: { surface: "document" }, threadId: THREAD_DOC }],
];

describe("handleAnnotationRpc — caller role (design 4.3)", () => {
  it.each(EVERY_TYPE)("refuses a viewer on %s %s and changes nothing", async (doc, type, payload) => {
    await refused("viewer", AUTHOR, doc, type, payload, "FORBIDDEN");
  });

  it.each(EVERY_TYPE)("refuses a role outside the ladder on %s %s", async (doc, type, payload) => {
    for (const role of ["admin", "", "constructor"]) await refused(role, AUTHOR, doc, type, payload, "FORBIDDEN");
  });

  it.each(["commenter", "editor", "owner"] as const)("lets a %s write a sticky", async (role) => {
    const answer = await call(role, AUTHOR, CANVAS, "annotation:sticky:create", { name: "Note", position: { x: 1, y: 2 }, body: "a note" });
    expect(answer.ok).toBe(true);
  });
});

describe("handleAnnotationRpc — the document the request arrived on", () => {
  it("refuses a request naming another Space than its document", async () => {
    await refused("commenter", AUTHOR, CANVAS, "annotation:sticky:create", { name: "Note", spaceId: SID_DOC, position: { x: 0, y: 0 }, body: "a note" }, "FORBIDDEN");
    await refused("commenter", AUTHOR, DOCUMENT, "annotation:thread:resolve", { spaceId: SID_CANVAS, target: { surface: "document" }, threadId: THREAD_DOC }, "FORBIDDEN");
  });

  it("refuses a request that arrived on the project's meta document", async () => {
    await refused("owner", AUTHOR, projectMetaDocName(PID), "annotation:sticky:create", { name: "Note", spaceId: SID_CANVAS, position: { x: 0, y: 0 }, body: "a note" }, "FORBIDDEN");
  });

  it("refuses a request whose surface does not live in the document's Space type", async () => {
    await refused("commenter", AUTHOR, DOCUMENT, "annotation:sticky:create", { name: "Note", position: { x: 0, y: 0 }, body: "a note" });
    await refused("commenter", AUTHOR, CANVAS, "annotation:thread:resolve", { target: { surface: "document" }, threadId: THREAD_DOC });
    await refused("commenter", AUTHOR, CANVAS, "annotation:comment:add", { target: { surface: "motion" }, threadId: THREAD_MOTION, body: BODY });
  });
});

describe("handleAnnotationRpc — authorship (rights.ts: edit by the author, delete by the author or the owner)", () => {
  it("refuses a sticky rewrite by anyone but its author, the owner included", async () => {
    await refused("commenter", OTHER, CANVAS, "annotation:sticky:edit", { nodeId: NOTE, body: "not mine" }, "FORBIDDEN");
    await refused("owner", OWNER, CANVAS, "annotation:sticky:edit", { nodeId: NOTE, body: "not mine" }, "FORBIDDEN");
    await refused("editor", OTHER, CANVAS, "annotation:sticky:edit", { nodeId: NOTE, replyId: REPLY, body: "not mine" }, "FORBIDDEN");
  });

  it("lets the author rewrite the sticky body and stamps when", async () => {
    const answer = await call("commenter", AUTHOR, CANVAS, "annotation:sticky:edit", { nodeId: NOTE, body: "second thoughts" });
    expect(answer.ok).toBe(true);
    expect(dataOf(NOTE).get("content")).toBe("second thoughts");
    expect(typeof dataOf(NOTE).get("editedAt")).toBe("number");
    expect(dataOf(NOTE).get("createdBy")).toBe(AUTHOR);
  });

  it("lets the author rewrite a reply and stamps when", async () => {
    const answer = await call("commenter", AUTHOR, CANVAS, "annotation:sticky:edit", { nodeId: NOTE, replyId: REPLY, body: "better reply" });
    expect(answer.ok).toBe(true);
    const reply = (dataOf(NOTE).get("replies") as Y.Array<Y.Map<unknown>>).get(0);
    expect(reply.get("content")).toBe("better reply");
    expect(typeof reply.get("editedAt")).toBe("number");
  });

  it("refuses a sticky or reply delete by someone who is neither author nor owner", async () => {
    await refused("commenter", OTHER, CANVAS, "annotation:sticky:delete", { nodeId: NOTE }, "FORBIDDEN");
    await refused("editor", OTHER, CANVAS, "annotation:sticky:delete", { nodeId: NOTE, replyId: REPLY }, "FORBIDDEN");
  });

  it("lets the owner delete someone else's sticky", async () => {
    const answer = await call("owner", OWNER, CANVAS, "annotation:sticky:delete", { nodeId: NOTE });
    expect(answer.ok).toBe(true);
    expect(node(NOTE)).toBeUndefined();
  });

  it("lets the owner delete someone else's reply", async () => {
    const answer = await call("owner", OWNER, CANVAS, "annotation:sticky:delete", { nodeId: NOTE, replyId: REPLY });
    expect(answer.ok).toBe(true);
    expect((dataOf(NOTE).get("replies") as Y.Array<unknown>).length).toBe(0);
    expect(node(NOTE)).toBeDefined();
  });

  it("refuses a thread comment rewrite by anyone but its author", async () => {
    const target = { surface: "canvas-media", nodeId: IMAGE };
    await refused("commenter", OTHER, CANVAS, "annotation:comment:update", { target, threadId: THREAD_MEDIA, commentId: COMMENT_MEDIA, body: BODY }, "FORBIDDEN");
    await refused("owner", OWNER, CANVAS, "annotation:comment:update", { target, threadId: THREAD_MEDIA, commentId: COMMENT_MEDIA, body: BODY }, "FORBIDDEN");
  });

  it("refuses a thread comment or thread delete by someone who is neither author nor owner, and lets the owner", async () => {
    const motion = { surface: "motion" };
    await refused("commenter", OTHER, MOTION, "annotation:comment:delete", { target: motion, threadId: THREAD_MOTION, commentId: COMMENT_MOTION }, "FORBIDDEN");
    await refused("editor", OTHER, DOCUMENT, "annotation:thread:delete", { target: { surface: "document" }, threadId: THREAD_DOC }, "FORBIDDEN");
    const answer = await call("owner", OWNER, DOCUMENT, "annotation:thread:delete", { target: { surface: "document" }, threadId: THREAD_DOC });
    expect(answer.ok).toBe(true);
    expect(documentCommentThreads(world.docs[DOCUMENT]!).has(THREAD_DOC)).toBe(false);
  });

  it("lets any commenter resolve and reopen a thread someone else opened", async () => {
    const target = { surface: "document" };
    expect((await call("commenter", OTHER, DOCUMENT, "annotation:thread:resolve", { target, threadId: THREAD_DOC })).ok).toBe(true);
    const thread = documentCommentThreads(world.docs[DOCUMENT]!).get(THREAD_DOC) as Y.Map<unknown>;
    expect(thread.get("resolved")).toBe(true);
    expect(thread.get("resolvedBy")).toBe(OTHER);
    expect((await call("commenter", OTHER, DOCUMENT, "annotation:thread:unresolve", { target, threadId: THREAD_DOC })).ok).toBe(true);
    expect(thread.get("resolved")).toBe(false);
  });
});

describe("handleAnnotationRpc — targets", () => {
  it.each([
    ["annotation:sticky:reply", { body: "a reply" }],
    ["annotation:sticky:edit", { body: "rewritten" }],
    ["annotation:sticky:delete", {}],
  ] as const)("refuses %s aimed at a node that is not an annotation, and leaves it as it was", async (type, rest) => {
    for (const target of [TEXT_NODE, IMAGE, "d0000000-0000-4000-8000-00000000ffff"]) {
      const before = JSON.stringify(node(target)?.toJSON() ?? null);
      await refused("owner", AUTHOR, CANVAS, type, { nodeId: target, ...rest });
      expect(JSON.stringify(node(target)?.toJSON() ?? null)).toBe(before);
    }
  });

  it.each([
    ["annotation:sticky:reply", { nodeId: NOTE_LOCKED, body: "a reply" }],
    ["annotation:sticky:edit", { nodeId: NOTE_LOCKED, body: "rewritten" }],
    ["annotation:sticky:edit", { nodeId: NOTE_LOCKED, replyId: REPLY, body: "rewritten" }],
    ["annotation:sticky:delete", { nodeId: NOTE_LOCKED }],
    ["annotation:sticky:delete", { nodeId: NOTE_LOCKED, replyId: REPLY }],
  ] as const)("refuses %s on a locked sticky, even by its author", async (type, payload) => {
    await refused("owner", AUTHOR, CANVAS, type, payload);
  });

  it("refuses thread writes on a locked media node", async () => {
    const target = { surface: "canvas-media", nodeId: IMAGE_LOCKED };
    await refused("owner", AUTHOR, CANVAS, "annotation:thread:create", { target, body: BODY, threadMetadata: { mediaAnchor: MEDIA_ANCHOR } });
    await refused("owner", AUTHOR, CANVAS, "annotation:comment:add", { target, threadId: "locked-thread", body: BODY });
  });

  it("refuses a media thread on a node that takes none", async () => {
    for (const nodeId of [TEXT_NODE, NOTE]) {
      await refused("owner", AUTHOR, CANVAS, "annotation:thread:create", { target: { surface: "canvas-media", nodeId }, body: BODY, threadMetadata: { mediaAnchor: MEDIA_ANCHOR } });
    }
  });

  it.each([
    ["a picture still uploading", "m2"],
    ["a paragraph", "b1"],
    ["a block that is not there", "gone"],
  ])("refuses a whole-media comment on %s", async (_label, mediaBlockId) => {
    await refused("commenter", AUTHOR, DOCUMENT, "annotation:thread:create", { target: { surface: "document" }, body: BODY, threadMetadata: { mediaBlockId } });
  });

  it("refuses a comment write on a thread that is not there", async () => {
    await refused("commenter", AUTHOR, MOTION, "annotation:comment:add", { target: { surface: "motion" }, threadId: "no-such-thread", body: BODY });
  });
});

describe("handleAnnotationRpc — the Space's size (document-size-gate.ts)", () => {
  it.each([
    [DOCUMENT, "annotation:thread:create", { target: { surface: "document" }, body: BODY, threadMetadata: { mediaBlockId: "m1" } }],
    [CANVAS, "annotation:sticky:create", { name: "Note", position: { x: 0, y: 0 }, body: "a note" }],
    [MOTION, "annotation:comment:add", { target: { surface: "motion" }, threadId: THREAD_MOTION, body: BODY }],
  ] as const)("refuses an add on a full %s with the size-limit reason", async (name, type, payload) => {
    openDocSizeRecord(world.server.documents.get(name) as Document);
    try {
      recordExact(name, D.L);
      const answer = await refused("commenter", AUTHOR, name, type, payload);
      expect(answer.error?.message).toContain(COLLAB_DOCUMENT_TOO_LARGE_REASON);
    } finally {
      forget(name);
    }
  });
});

describe("handleAnnotationRpc — canvas stickies", () => {
  it("writes a sticky where the page asked, as the caller, named as the page asked, and answers its id", async () => {
    const answer = await call("commenter", OTHER, CANVAS, "annotation:sticky:create", { name: "批注", position: { x: 120.5, y: -40 }, body: "look here" });
    expect(answer.ok).toBe(true);
    const nodeId = answer.result?.nodeId;
    expect(typeof nodeId).toBe("string");
    const entry = node(nodeId as string)!;
    expect(entry).toBeDefined();
    expect(entry.get("id")).toBe(nodeId);
    expect(entry.get("type")).toBe("annotation");
    expect(entry.get("position")).toEqual({ x: 120.5, y: -40 });
    expect(entry.has("parentId")).toBe(false);
    const data = entry.get("data");
    expect(data).toBeInstanceOf(Y.Map);
    const replies = (data as Y.Map<unknown>).get("replies");
    expect(replies).toBeInstanceOf(Y.Array);
    // The creator's interface language names it, as every other default name (inner#2384).
    expect((data as Y.Map<unknown>).toJSON()).toEqual({
      name: "批注",
      createdAt: expect.any(Number),
      createdBy: OTHER,
      locked: false,
      attachments: [],
      content: "look here",
      replies: [],
    });
  });

  it("mints a fresh id for every sticky", async () => {
    const a = await call("commenter", OTHER, CANVAS, "annotation:sticky:create", { name: "Note", position: { x: 0, y: 0 }, body: "one" });
    const b = await call("commenter", OTHER, CANVAS, "annotation:sticky:create", { name: "Note", position: { x: 0, y: 0 }, body: "two" });
    expect(a.result?.nodeId).not.toBe(b.result?.nodeId);
    expect([NOTE, NOTE_LOCKED, TEXT_NODE, IMAGE, IMAGE_LOCKED]).not.toContain(a.result?.nodeId);
  });

  it("never takes the author, a parent or an id from the page", async () => {
    const answer = await call("commenter", OTHER, CANVAS, "annotation:sticky:create", {
      name: "Note",
      position: { x: 0, y: 0 },
      body: "spoofed",
      createdBy: AUTHOR,
      parentId: TEXT_NODE,
      nodeId: NOTE,
    });
    const all = world.docs[CANVAS]!.getMap<Y.Map<unknown>>(CANVAS_NODES_KEY);
    for (const [, entry] of all) {
      const data = entry.get("data") as Y.Map<unknown>;
      if (data.get("content") === "spoofed") {
        expect(data.get("createdBy")).toBe(OTHER);
        expect(entry.has("parentId")).toBe(false);
        expect(entry.get("id")).not.toBe(NOTE);
      }
    }
    expect(dataOf(NOTE).get("content")).toBe("first words");
    if (answer.ok) expect(answer.result?.nodeId).not.toBe(NOTE);
  });

  it("appends a reply under a collab-minted id, authored by the caller", async () => {
    const answer = await call("commenter", OTHER, CANVAS, "annotation:sticky:reply", { nodeId: NOTE, body: "agreed" });
    expect(answer.ok).toBe(true);
    const replies = (dataOf(NOTE).get("replies") as Y.Array<Y.Map<unknown>>).toArray();
    expect(replies).toHaveLength(2);
    const added = replies[1]!;
    expect(added).toBeInstanceOf(Y.Map);
    expect(added.toJSON()).toEqual({ id: expect.any(String), content: "agreed", createdBy: OTHER, createdAt: expect.any(Number) });
    expect(added.get("id")).not.toBe(REPLY);
    expect((added.get("id") as string).length).toBeGreaterThan(0);
  });
});

describe("handleAnnotationRpc — threads on canvas media and Motion", () => {
  it("creates a media thread on the node, opened by the caller, with its anchor", async () => {
    const answer = await call("commenter", OTHER, CANVAS, "annotation:thread:create", {
      target: { surface: "canvas-media", nodeId: IMAGE },
      body: BODY,
      threadMetadata: { mediaAnchor: MEDIA_ANCHOR },
    });
    expect(answer.ok).toBe(true);
    const threadId = answer.result?.threadId as string;
    const thread = mediaThreads(IMAGE).get(threadId)!;
    expect(thread.get("id")).toBe(threadId);
    expect(thread.get("metadata")).toEqual({ mediaAnchor: MEDIA_ANCHOR });
    const first = (thread.get("comments") as Y.Array<Y.Map<unknown>>).get(0);
    expect(first.get("userId")).toBe(OTHER);
    expect(first.get("body")).toEqual(BODY);
  });

  it("creates a Motion thread in the Space's thread map", async () => {
    const answer = await call("commenter", OTHER, MOTION, "annotation:thread:create", {
      target: { surface: "motion" },
      body: BODY,
      threadMetadata: { webAnimationAnchor: MOTION_ANCHOR },
    });
    expect(answer.ok).toBe(true);
    const thread = webAnimationAnnotationThreads(world.docs[MOTION]!).get(answer.result?.threadId as string) as Y.Map<unknown>;
    expect(thread.get("metadata")).toEqual({ webAnimationAnchor: MOTION_ANCHOR });
  });

  it("adds a comment as the caller", async () => {
    const answer = await call("commenter", OTHER, MOTION, "annotation:comment:add", { target: { surface: "motion" }, threadId: THREAD_MOTION, body: BODY });
    expect(answer.ok).toBe(true);
    const thread = webAnimationAnnotationThreads(world.docs[MOTION]!).get(THREAD_MOTION) as Y.Map<unknown>;
    const comments = (thread.get("comments") as Y.Array<Y.Map<unknown>>).toArray();
    expect(comments.map((c) => c.get("userId"))).toEqual([AUTHOR, OTHER]);
  });
});

describe("handleAnnotationRpc — document comments and their marks", () => {
  it("marks exactly the characters of a segment with the thread id", async () => {
    const text = paragraphText(0);
    const answer = await call("commenter", OTHER, DOCUMENT, "annotation:thread:create", {
      target: { surface: "document", segments: [{ start: rel(text, 6), end: rel(text, 11) }] },
      body: BODY,
    });
    expect(answer.ok).toBe(true);
    const threadId = answer.result?.threadId as string;
    expect(documentCommentThreads(world.docs[DOCUMENT]!).has(threadId)).toBe(true);
    const r = runs(paragraphText(0));
    expect(r.map((x) => x.insert)).toEqual(["Hello ", "world"]);
    expect(r[0]!.marks).toEqual([]);
    expect(r[1]!.marks).toHaveLength(1);
    expect(r[1]!.marks[0]!.key).toMatch(HASHED_COMMENT_KEY);
    expect(r[1]!.marks[0]!.value).toEqual({ orphan: false, threadId });
    expect(runs(paragraphText(1)).flatMap((x) => x.marks)).toEqual([]);
  });

  it("skips a segment whose ends sit in different texts, or are reversed, and still creates the thread", async () => {
    const first = paragraphText(0);
    const second = paragraphText(1);
    const answer = await call("commenter", OTHER, DOCUMENT, "annotation:thread:create", {
      target: {
        surface: "document",
        segments: [
          { start: rel(first, 6), end: rel(second, 3) },
          { start: rel(first, 5), end: rel(first, 1) },
          { start: rel(second, 0), end: rel(second, 6) },
        ],
      },
      body: BODY,
    });
    expect(answer.ok).toBe(true);
    const threadId = answer.result?.threadId as string;
    expect(documentCommentThreads(world.docs[DOCUMENT]!).has(threadId)).toBe(true);
    expect(allMarks().map(({ insert, value }) => ({ insert, value }))).toEqual([{ insert: "Second", value: { orphan: false, threadId } }]);
  });

  it("creates a whole-media thread with its block id and marks nothing", async () => {
    const answer = await call("commenter", OTHER, DOCUMENT, "annotation:thread:create", {
      target: { surface: "document" },
      body: BODY,
      threadMetadata: { mediaBlockId: "m1" },
    });
    expect(answer.ok).toBe(true);
    const thread = documentCommentThreads(world.docs[DOCUMENT]!).get(answer.result?.threadId as string) as Y.Map<unknown>;
    expect(thread.get("metadata")).toEqual({ mediaBlockId: "m1" });
    expect(allMarks()).toEqual([]);
  });

  it("keeps an Agent landing's proposal id and its first comment's fromAgent", async () => {
    const text = paragraphText(0);
    const answer = await call("editor", OTHER, DOCUMENT, "annotation:thread:create", {
      target: { surface: "document", segments: [{ start: rel(text, 0), end: rel(text, 5) }] },
      body: BODY,
      threadMetadata: { proposalId: "p-1" },
      commentMetadata: { fromAgent: true },
    });
    expect(answer.ok).toBe(true);
    const thread = documentCommentThreads(world.docs[DOCUMENT]!).get(answer.result?.threadId as string) as Y.Map<unknown>;
    expect(thread.get("metadata")).toEqual({ proposalId: "p-1" });
    expect((thread.get("comments") as Y.Array<Y.Map<unknown>>).get(0).get("metadata")).toEqual({ fromAgent: true });
  });

  it("turns the marks orphan on resolve and delete, and back on reopen", async () => {
    const text = paragraphText(0);
    const created = await call("commenter", AUTHOR, DOCUMENT, "annotation:thread:create", {
      target: { surface: "document", segments: [{ start: rel(text, 0), end: rel(text, 5) }] },
      body: BODY,
    });
    const threadId = created.result?.threadId as string;
    const target = { surface: "document" };
    const open = allMarks();
    expect(open.map(({ insert, value }) => ({ insert, value }))).toEqual([{ insert: "Hello", value: { orphan: false, threadId } }]);

    expect((await call("commenter", OTHER, DOCUMENT, "annotation:thread:resolve", { target, threadId })).ok).toBe(true);
    const resolved = allMarks();
    expect(resolved.map(({ insert, value }) => ({ insert, value }))).toEqual([{ insert: "Hello", value: { orphan: true, threadId } }]);
    expect(resolved[0]!.key).toMatch(HASHED_COMMENT_KEY);
    expect(resolved[0]!.key).not.toBe(open[0]!.key);

    expect((await call("commenter", OTHER, DOCUMENT, "annotation:thread:unresolve", { target, threadId })).ok).toBe(true);
    expect(allMarks()).toEqual(open);

    expect((await call("commenter", AUTHOR, DOCUMENT, "annotation:thread:delete", { target, threadId })).ok).toBe(true);
    expect(documentCommentThreads(world.docs[DOCUMENT]!).has(threadId)).toBe(false);
    expect(allMarks()).toEqual(resolved);
  });

  it("leaves other threads' marks alone when one thread is resolved", async () => {
    const text = paragraphText(0);
    const a = await call("commenter", AUTHOR, DOCUMENT, "annotation:thread:create", { target: { surface: "document", segments: [{ start: rel(text, 0), end: rel(text, 5) }] }, body: BODY });
    const b = await call("commenter", AUTHOR, DOCUMENT, "annotation:thread:create", { target: { surface: "document", segments: [{ start: rel(text, 0), end: rel(text, 11) }] }, body: BODY });
    await call("commenter", AUTHOR, DOCUMENT, "annotation:thread:resolve", { target: { surface: "document" }, threadId: a.result?.threadId });
    const values = allMarks().map(({ insert, value }) => ({ insert, value }));
    expect(values).toContainEqual({ insert: "Hello", value: { orphan: true, threadId: a.result?.threadId } });
    expect(values).toContainEqual({ insert: "Hello", value: { orphan: false, threadId: b.result?.threadId } });
    expect(values).toContainEqual({ insert: " world", value: { orphan: false, threadId: b.result?.threadId } });
  });
});

describe("handleAnnotationRpc — writes stay out of the browser's canvas undo (A6)", () => {
  it("reaches a page as a remote update its canvas UndoManager does not record", async () => {
    const server = world.docs[CANVAS]!;
    const origins: unknown[] = [];
    const updates: Uint8Array[] = [];
    server.on("update", (update: Uint8Array, origin: unknown) => {
      updates.push(update);
      origins.push(origin);
    });
    // The page: a copy of the canvas with the canvas's UndoManager, which records only its own CANVAS_UNDO writes
    // (`packages/web/src/data/yjs/canvas-space.ts`).
    const page = new Y.Doc();
    Y.applyUpdate(page, Y.encodeStateAsUpdate(server));
    const CANVAS_UNDO = Symbol("canvas-undo");
    const undo = new Y.UndoManager([page.getMap(CANVAS_NODES_KEY), page.getMap("edgesMap")], { trackedOrigins: new Set([CANVAS_UNDO]), captureTimeout: 0 });
    const provider = { name: "provider" };

    const answer = await call("commenter", OTHER, CANVAS, "annotation:sticky:create", { name: "Note", position: { x: 0, y: 0 }, body: "a note" });
    expect(answer.ok).toBe(true);
    expect(updates.length).toBeGreaterThan(0);
    for (const origin of origins) {
      expect(origin).not.toBeNull();
      expect((origin as { source?: unknown }).source).not.toBe("connection");
    }
    for (const update of updates) Y.applyUpdate(page, update, provider);
    expect(page.getMap<Y.Map<unknown>>(CANVAS_NODES_KEY).has(answer.result?.nodeId as string)).toBe(true);
    expect(undo.undoStack).toHaveLength(0);
    undo.undo();
    expect(page.getMap<Y.Map<unknown>>(CANVAS_NODES_KEY).has(answer.result?.nodeId as string)).toBe(true);
  });
});

// ── Property: a refused request changes nothing ─────────────────────

/** One operation the property draws. */
interface Op {
  type: string;
  /** Edit: only the author. Delete: the author or the owner. */
  kind: "add" | "edit" | "delete";
  /** Which node kind the operation needs. */
  needs: "annotation" | "image" | "none";
  payload: (nodeId: string) => Record<string, unknown>;
}

const OPS: readonly Op[] = [
  { type: "annotation:sticky:create", kind: "add", needs: "none", payload: () => ({ name: "Note", position: { x: 3, y: 4 }, body: "p" }) },
  { type: "annotation:sticky:reply", kind: "add", needs: "annotation", payload: (nodeId) => ({ nodeId, body: "p" }) },
  { type: "annotation:sticky:edit", kind: "edit", needs: "annotation", payload: (nodeId) => ({ nodeId, body: "p" }) },
  { type: "annotation:sticky:edit", kind: "edit", needs: "annotation", payload: (nodeId) => ({ nodeId, replyId: REPLY, body: "p" }) },
  { type: "annotation:sticky:delete", kind: "delete", needs: "annotation", payload: (nodeId) => ({ nodeId }) },
  { type: "annotation:sticky:delete", kind: "delete", needs: "annotation", payload: (nodeId) => ({ nodeId, replyId: REPLY }) },
  {
    type: "annotation:thread:create",
    kind: "add",
    needs: "image",
    payload: (nodeId) => ({ target: { surface: "canvas-media", nodeId }, body: BODY, threadMetadata: { mediaAnchor: MEDIA_ANCHOR } }),
  },
  { type: "annotation:comment:add", kind: "add", needs: "image", payload: (nodeId) => ({ target: { surface: "canvas-media", nodeId }, threadId: THREAD_MEDIA, body: BODY }) },
  {
    type: "annotation:comment:update",
    kind: "edit",
    needs: "image",
    payload: (nodeId) => ({ target: { surface: "canvas-media", nodeId }, threadId: THREAD_MEDIA, commentId: COMMENT_MEDIA, body: BODY }),
  },
  {
    type: "annotation:comment:delete",
    kind: "delete",
    needs: "image",
    payload: (nodeId) => ({ target: { surface: "canvas-media", nodeId }, threadId: THREAD_MEDIA, commentId: COMMENT_MEDIA }),
  },
  { type: "annotation:thread:delete", kind: "delete", needs: "image", payload: (nodeId) => ({ target: { surface: "canvas-media", nodeId }, threadId: THREAD_MEDIA }) },
];

/** Node id to its kind, as the property's target. */
const TARGETS: ReadonlyArray<[string, "annotation" | "image" | "text"]> = [
  [NOTE, "annotation"],
  [IMAGE, "image"],
  [TEXT_NODE, "text"],
];

describe("handleAnnotationRpc — property: whatever is refused leaves the document byte-identical", () => {
  it("holds over role x operation x author x target x Space", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom("viewer", "commenter", "editor", "owner", "admin"),
        fc.constantFrom(...OPS),
        fc.constantFrom(AUTHOR, OTHER),
        fc.constantFrom(...TARGETS),
        fc.boolean(),
        async (role, op, caller, [nodeId, nodeKind], wrongSpace) => {
          const w = await boot();
          try {
            const canComment = role === "commenter" || role === "editor" || role === "owner";
            const isAuthor = caller === AUTHOR;
            const mustRefuse =
              !canComment ||
              wrongSpace ||
              (op.kind === "edit" && !isAuthor) ||
              (op.kind === "delete" && !isAuthor && role !== "owner") ||
              (op.needs !== "none" && op.needs !== nodeKind);
            const before = state(CANVAS, w);
            const payload = { ...op.payload(nodeId), ...(wrongSpace ? { spaceId: SID_DOC } : {}) };
            const answer = await call(role, caller, CANVAS, op.type, payload, w);
            if (mustRefuse) {
              expect(answer.ok).toBe(false);
              expect(state(CANVAS, w)).toEqual(before);
            } else {
              expect(answer.ok).toBe(true);
            }
          } finally {
            await w.close();
          }
        },
      ),
      { numRuns: 120 },
    );
  });
});

describe("handleAnnotationRpc — one request id runs once (design 4.7)", () => {
  let records: ReturnType<typeof memoryRunRecords>;

  beforeEach(() => {
    records = memoryRunRecords();
  });

  /**
   * Send one request under a given id, with the case's shared records.
   * @param id - The request id.
   * @param userId - The caller.
   * @param type - The request type.
   * @param payload - The payload, without `spaceId`.
   * @returns The answer.
   */
  async function send(id: string, userId: string, type: string, payload: Record<string, unknown>): Promise<Answer> {
    const request = { id, type, payload: { spaceId: SID_CANVAS, ...payload } };
    return handleAnnotationRpc({ hocuspocus: world.server, runRecords: records, limit: UNLIMITED }, { userId, role: "commenter" }, CANVAS, request as never);
  }

  /**
   * The replies on a sticky.
   * @param id - The sticky.
   * @returns How many it holds.
   */
  function replies(id: string): number {
    return (dataOf(id).get("replies") as Y.Array<unknown>).length;
  }

  it("claims the request as the caller, in the annotation scope", async () => {
    await send("req-a", OTHER, "annotation:sticky:reply", { nodeId: NOTE, body: "once" });
    expect(records.claims).toEqual([{ userId: OTHER, scope: "annotation", key: "req-a" }]);
  });

  it("writes a reply sent twice under one id once, and answers the repeat as the first", async () => {
    const first = await send("req-a", OTHER, "annotation:sticky:reply", { nodeId: NOTE, body: "once" });
    const again = await send("req-a", OTHER, "annotation:sticky:reply", { nodeId: NOTE, body: "once" });
    expect(first).toEqual({ id: "req-a", ok: true });
    expect(again).toEqual(first);
    expect(replies(NOTE)).toBe(2);
  });

  it("makes one sticky for a create sent twice, and hands the repeat the same node", async () => {
    const before = world.docs[CANVAS]!.getMap(CANVAS_NODES_KEY).size;
    const first = await send("req-b", OTHER, "annotation:sticky:create", { name: "Note", position: { x: 1, y: 2 }, body: "a note" });
    const again = await send("req-b", OTHER, "annotation:sticky:create", { name: "Note", position: { x: 1, y: 2 }, body: "a note" });
    expect(first.ok).toBe(true);
    expect(again).toEqual(first);
    expect(world.docs[CANVAS]!.getMap(CANVAS_NODES_KEY).size).toBe(before + 1);
  });

  it("answers a repeat that arrives while the first still runs as still running, apart from a refusal", async () => {
    // The first request is held where collab opens the document, so it is running when the repeat arrives.
    const real = world.server.openDirectConnection.bind(world.server);
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let calls = 0;
    vi.spyOn(world.server, "openDirectConnection").mockImplementation(async (...args: Parameters<typeof real>) => {
      calls += 1;
      if (calls === 1) await held;
      return real(...args);
    });
    const first = send("req-c", OTHER, "annotation:sticky:reply", { nodeId: NOTE, body: "slow" });
    await vi.waitFor(() => expect(calls).toBe(1));
    const again = await send("req-c", OTHER, "annotation:sticky:reply", { nodeId: NOTE, body: "slow" });
    expect(again).toMatchObject({ id: "req-c", ok: false, error: { code: "IN_PROGRESS" } });
    release();
    expect(await first).toEqual({ id: "req-c", ok: true });
    expect(replies(NOTE)).toBe(2);
  });

  it("replays a stored refusal without writing, though the same request would land now", async () => {
    const refusedFirst = await send("req-d", OTHER, "annotation:sticky:reply", { nodeId: NOTE_LOCKED, body: "too late" });
    expect(refusedFirst.ok).toBe(false);
    world.docs[CANVAS]!.transact(() => dataOf(NOTE_LOCKED).set("locked", false));
    const again = await send("req-d", OTHER, "annotation:sticky:reply", { nodeId: NOTE_LOCKED, body: "too late" });
    expect(again).toEqual(refusedFirst);
    expect(replies(NOTE_LOCKED)).toBe(1);
    // A new id is a new request, and lands.
    expect((await send("req-e", OTHER, "annotation:sticky:reply", { nodeId: NOTE_LOCKED, body: "too late" })).ok).toBe(true);
    expect(replies(NOTE_LOCKED)).toBe(2);
  });

  it("refuses the same id with other content as INVALID_INPUT, and writes nothing", async () => {
    await send("req-f", OTHER, "annotation:sticky:reply", { nodeId: NOTE, body: "first words" });
    const before = state(CANVAS);
    const other = await send("req-f", OTHER, "annotation:sticky:reply", { nodeId: NOTE, body: "other words" });
    expect(other).toMatchObject({ id: "req-f", ok: false, error: { code: "INVALID_INPUT" } });
    expect(state(CANVAS)).toEqual(before);
  });

  // The page's send queue relies on which answers are kept under the id (inner#2291 design 4.7, review round 3): an
  // INTERNAL from the run is final and replayed, so a Retry must send a new id; a BUSY is never kept, so a Retry under
  // the same id runs.
  it("keeps an INTERNAL from the run under the id and replays it to a resend without running again", async () => {
    const opened = vi.spyOn(world.server, "openDirectConnection").mockRejectedValueOnce(new Error("store unavailable"));
    const first = await send("req-h", OTHER, "annotation:sticky:reply", { nodeId: NOTE, body: "failed" });
    expect(first).toMatchObject({ id: "req-h", ok: false, error: { code: "INTERNAL" } });
    const again = await send("req-h", OTHER, "annotation:sticky:reply", { nodeId: NOTE, body: "failed" });
    expect(again).toEqual(first);
    expect(opened).toHaveBeenCalledTimes(1);
    expect(replies(NOTE)).toBe(1);
  });

  it("keeps no BUSY under the id: once the limit lets the caller through, the same id runs", async () => {
    const limit = vi.fn<(userId: string) => Promise<boolean>>().mockResolvedValueOnce(false).mockResolvedValue(true);
    const request = { id: "req-i", type: "annotation:sticky:reply", payload: { spaceId: SID_CANVAS, nodeId: NOTE, body: "later" } };
    const busy = await handleAnnotationRpc({ hocuspocus: world.server, runRecords: records, limit }, { userId: OTHER, role: "commenter" }, CANVAS, request as never);
    expect(busy).toMatchObject({ id: "req-i", ok: false, error: { code: "BUSY" } });
    const again = await handleAnnotationRpc({ hocuspocus: world.server, runRecords: records, limit }, { userId: OTHER, role: "commenter" }, CANVAS, request as never);
    expect(again).toEqual({ id: "req-i", ok: true });
    expect(replies(NOTE)).toBe(2);
  });

  describe("a document comment sent again with its words elsewhere, the body having been edited", () => {
    /** A document thread request, as it is sent first. */
    const thread = (): Record<string, unknown> => ({
      target: { surface: "document", segments: [{ start: rel(paragraphText(0), 0), end: rel(paragraphText(0), 5) }] },
      body: BODY,
    });

    /**
     * Send a document thread request, with the case's shared records.
     * @param payload - The payload, without `spaceId`.
     * @param docName - The document it arrives on.
     * @param type - Its type.
     * @returns The answer.
     */
    async function sendThread(payload: Record<string, unknown>, docName = DOCUMENT, type = "annotation:thread:create"): Promise<Answer> {
      const spaceId = docName.split("-").slice(-5).join("-");
      const request = { id: "req-t", type, payload: { spaceId, ...payload } };
      return handleAnnotationRpc({ hocuspocus: world.server, runRecords: records, limit: UNLIMITED }, { userId: OTHER, role: "commenter" }, docName, request as never);
    }

    it.each([
      ["other positions", (): unknown => [{ start: rel(paragraphText(1), 0), end: rel(paragraphText(1), 6) }]],
      ["another number of runs", (): unknown => [
        { start: rel(paragraphText(0), 0), end: rel(paragraphText(0), 2) },
        { start: rel(paragraphText(1), 0), end: rel(paragraphText(1), 6) },
      ]],
    ])("runs once and answers the repeat as the first when only the segments differ: %s", async (_how, segments) => {
      const first = await sendThread(thread());
      expect(first).toMatchObject({ id: "req-t", ok: true });
      const before = state(DOCUMENT);
      const again = await sendThread({ ...thread(), target: { surface: "document", segments: segments() } });

      expect(again).toEqual(first);
      expect(state(DOCUMENT)).toEqual(before);
      expect(allMarks().map(({ insert }) => insert)).toEqual(["Hello"]);
    });

    const elsewhere = (): Record<string, unknown> => ({ surface: "document", segments: [{ start: rel(paragraphText(1), 0), end: rel(paragraphText(1), 6) }] });
    it.each<[string, () => Parameters<typeof sendThread>]>([
      ["other words", () => [{ ...thread(), body: bodyFromMentionText("something else") }]],
      ["other words and other segments", () => [{ ...thread(), target: elsewhere(), body: bodyFromMentionText("something else") }]],
      ["other metadata and other segments", () => [{ ...thread(), target: elsewhere(), threadMetadata: { proposalId: "p-1" } }]],
      ["a media block in place of words", () => [{ ...thread(), target: { surface: "document" }, threadMetadata: { mediaBlockId: "m1" } }]],
      ["another document and other segments", () => [{ ...thread(), target: elsewhere() }, documentSpaceDocName(PID, SID_3D)]],
      ["another request type", () => [{ target: { surface: "document" }, threadId: THREAD_DOC }, DOCUMENT, "annotation:thread:resolve"]],
    ])("control: answers INVALID_INPUT and writes nothing when it differs in anything else: %s", async (_how, other) => {
      await sendThread(thread());
      const before = state(DOCUMENT);
      expect(await sendThread(...other())).toMatchObject({ id: "req-t", ok: false, error: { code: "INVALID_INPUT" } });
      expect(state(DOCUMENT)).toEqual(before);
    });
  });

  it("keys the id per caller: another caller's same id is their own request", async () => {
    await send("req-g", OTHER, "annotation:sticky:reply", { nodeId: NOTE, body: "mine" });
    await send("req-g", OTHER, "annotation:sticky:reply", { nodeId: NOTE, body: "mine" });
    expect((await send("req-g", AUTHOR, "annotation:sticky:reply", { nodeId: NOTE, body: "mine" })).ok).toBe(true);
    expect(replies(NOTE)).toBe(3);
  });
});

// ── A settled document thread's marks move only with the thread (inner#2291 F4) ──

/**
 * Open a document thread on "Hello" as the author, so the body carries its comment mark.
 * @param w - The world.
 * @returns The thread's id.
 */
async function markedThread(w: World = world): Promise<string> {
  const text = paragraphText(0, w);
  const created = await call("commenter", AUTHOR, DOCUMENT, "annotation:thread:create", {
    target: { surface: "document", segments: [{ start: rel(text, 0), end: rel(text, 5) }] },
    body: BODY,
  }, w);
  expect(created.ok).toBe(true);
  return created.result?.threadId as string;
}

describe("handleAnnotationRpc — a refused resolve, reopen or delete leaves the thread's marks as they were", () => {
  it("refuses a thread delete by someone who neither opened it nor owns the project, marks included", async () => {
    const threadId = await markedThread();
    expect(allMarks()).toHaveLength(1);
    await refused("editor", OTHER, DOCUMENT, "annotation:thread:delete", { target: { surface: "document" }, threadId }, "FORBIDDEN");
    await refused("commenter", OTHER, DOCUMENT, "annotation:thread:delete", { target: { surface: "document" }, threadId }, "FORBIDDEN");
    expect(allMarks().map(({ insert, value }) => ({ insert, value }))).toEqual([{ insert: "Hello", value: { orphan: false, threadId } }]);
  });

  it.each(["annotation:thread:resolve", "annotation:thread:unresolve", "annotation:thread:delete"])(
    "answers %s of a thread that was never there NOT_FOUND and changes nothing",
    async (type) => {
      await markedThread();
      await refused("owner", OWNER, DOCUMENT, type, { target: { surface: "document" }, threadId: "f0000000-0000-4000-8000-0000000000ff" }, "NOT_FOUND");
    },
  );

  it.each(["annotation:thread:resolve", "annotation:thread:unresolve", "annotation:thread:delete"])(
    "answers %s of a deleted thread whose marks remain NOT_FOUND and leaves those marks settled",
    async (type) => {
      const threadId = await markedThread();
      expect((await call("commenter", AUTHOR, DOCUMENT, "annotation:thread:delete", { target: { surface: "document" }, threadId })).ok).toBe(true);
      expect(allMarks().map(({ value }) => value)).toEqual([{ orphan: true, threadId }]);
      await refused("owner", OWNER, DOCUMENT, type, { target: { surface: "document" }, threadId }, "NOT_FOUND");
    },
  );
});

describe("handleAnnotationRpc — property: a refused document thread request leaves the body byte-identical", () => {
  it("holds over role x operation x caller x a live or deleted marked thread", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom("viewer", "commenter", "editor", "owner", "admin"),
        fc.constantFrom("annotation:thread:resolve", "annotation:thread:unresolve", "annotation:thread:delete"),
        fc.constantFrom(AUTHOR, OTHER),
        fc.boolean(),
        async (role, type, caller, gone) => {
          const w = await boot();
          try {
            const threadId = await markedThread(w);
            if (gone) expect((await call("commenter", AUTHOR, DOCUMENT, "annotation:thread:delete", { target: { surface: "document" }, threadId }, w)).ok).toBe(true);
            const canComment = role === "commenter" || role === "editor" || role === "owner";
            const mustRefuse = !canComment || gone || (type === "annotation:thread:delete" && caller !== AUTHOR && role !== "owner");
            const before = state(DOCUMENT, w);
            const answer = await call(role, caller, DOCUMENT, type, { target: { surface: "document" }, threadId }, w);
            if (mustRefuse) {
              expect(answer.ok).toBe(false);
              expect(state(DOCUMENT, w)).toEqual(before);
            } else {
              expect(answer.ok).toBe(true);
            }
          } finally {
            await w.close();
          }
        },
      ),
      { numRuns: 60 },
    );
  });
});

// ── The 3D Space holds no annotation (inner#2291 F9) ────────────────

describe("handleAnnotationRpc — a request that arrived on a 3D Space document", () => {
  it("is answered INVALID_INPUT and writes nothing there", async () => {
    const name = threeDSpaceDocName(PID, SID_3D);
    const holder = await world.server.openDirectConnection(name, { user: { id: "seed" } });
    try {
      const doc = holder.document as unknown as Y.Doc;
      const before = Y.encodeStateAsUpdate(doc);
      const others = [CANVAS, DOCUMENT, MOTION].map((n) => state(n));
      for (const [type, payload] of [
        ["annotation:sticky:create", { name: "Note", position: { x: 0, y: 0 }, body: "a note" }],
        ["annotation:thread:create", { target: { surface: "motion" }, body: BODY, threadMetadata: { webAnimationAnchor: MOTION_ANCHOR } }],
        ["annotation:thread:resolve", { target: { surface: "document" }, threadId: THREAD_DOC }],
      ] as const) {
        const answer = await call("owner", OWNER, name, type, payload);
        expect(answer).toMatchObject({ ok: false, error: { code: "INVALID_INPUT" } });
      }
      expect(Y.encodeStateAsUpdate(doc)).toEqual(before);
      expect([CANVAS, DOCUMENT, MOTION].map((n) => state(n))).toEqual(others);
    } finally {
      await holder.disconnect();
    }
  });
});

// ── Refusals, a rate limit and a failing claim around the run-once records (inner#2291 F5, F19) ──

describe("handleAnnotationRpc — what is refused before the request id is claimed", () => {
  /**
   * Send one request with the given records and limit.
   * @param records - The run-once records.
   * @param role - The caller's role.
   * @param docName - Where it arrived.
   * @param type - Its type.
   * @param payload - Its payload, `spaceId` taken from `docName` unless given.
   * @param limit - The rate limit.
   * @returns The answer.
   */
  async function sendWith(
    records: ReturnType<typeof memoryRunRecords>,
    role: string,
    docName: string,
    type: string,
    payload: Record<string, unknown>,
    limit: (userId: string) => Promise<boolean> = UNLIMITED,
  ): Promise<Answer> {
    const spaceId = docName.split("-").slice(-5).join("-");
    const request = { id: "req-x", type, payload: { spaceId, ...payload } };
    return handleAnnotationRpc({ hocuspocus: world.server, runRecords: records, limit }, { userId: OTHER, role: role as Role }, docName, request as never);
  }

  it("answers a viewer FORBIDDEN and claims nothing", async () => {
    const records = memoryRunRecords();
    const answer = await sendWith(records, "viewer", CANVAS, "annotation:sticky:reply", { nodeId: NOTE, body: "hi" });
    expect(answer).toMatchObject({ id: "req-x", ok: false, error: { code: "FORBIDDEN" } });
    expect(records.claims).toEqual([]);
  });

  it("answers a request naming another Space FORBIDDEN and claims nothing", async () => {
    const records = memoryRunRecords();
    const answer = await sendWith(records, "commenter", CANVAS, "annotation:sticky:reply", { spaceId: SID_DOC, nodeId: NOTE, body: "hi" });
    expect(answer).toMatchObject({ ok: false, error: { code: "FORBIDDEN" } });
    expect(records.claims).toEqual([]);
  });

  it("answers a surface its Space kind does not hold INVALID_INPUT and claims nothing", async () => {
    const records = memoryRunRecords();
    const answer = await sendWith(records, "commenter", DOCUMENT, "annotation:sticky:reply", { nodeId: NOTE, body: "hi" });
    expect(answer).toMatchObject({ ok: false, error: { code: "INVALID_INPUT" } });
    expect(records.claims).toEqual([]);
  });

  it("answers a viewer the same way on a repeat, so a refusal is never stored under the id", async () => {
    const records = memoryRunRecords();
    await sendWith(records, "viewer", CANVAS, "annotation:sticky:reply", { nodeId: NOTE, body: "hi" });
    const before = state(CANVAS);
    // The same id from the same person once they may comment is a new request, not the stored refusal.
    const later = await sendWith(records, "commenter", CANVAS, "annotation:sticky:reply", { nodeId: NOTE, body: "hi" });
    expect(later.ok).toBe(true);
    expect(state(CANVAS)).not.toEqual(before);
  });

  it("counts each request against its caller's rate limit", async () => {
    const limit = vi.fn(async (): Promise<boolean> => true);
    const answer = await sendWith(memoryRunRecords(), "commenter", CANVAS, "annotation:sticky:reply", { nodeId: NOTE, body: "hi" }, limit);
    expect(answer.ok).toBe(true);
    expect(limit).toHaveBeenCalledTimes(1);
    expect(limit).toHaveBeenCalledWith(OTHER);
  });

  it("answers a caller over the rate limit BUSY, claims nothing and writes nothing", async () => {
    const records = memoryRunRecords();
    const before = [CANVAS, DOCUMENT, MOTION].map((n) => state(n));
    const answer = await sendWith(records, "commenter", CANVAS, "annotation:sticky:create", { name: "Note", position: { x: 1, y: 2 }, body: "a note" }, async () => false);
    expect(answer).toMatchObject({ id: "req-x", ok: false, error: { code: "BUSY" } });
    expect(records.claims).toEqual([]);
    expect([CANVAS, DOCUMENT, MOTION].map((n) => state(n))).toEqual(before);
  });
});

describe("handleAnnotationRpc — the run-once records fail (Redis down)", () => {
  it("answers INTERNAL, logs the failure and lets no rejection escape", async () => {
    logged.error.mockClear();
    const records = memoryRunRecords();
    const down = { ...records, claim: vi.fn(async () => Promise.reject(new Error("Connection is closed."))) };
    const before = state(CANVAS);
    const request = { id: "req-y", type: "annotation:sticky:reply", payload: { spaceId: SID_CANVAS, nodeId: NOTE, body: "hi" } };
    const answer = await handleAnnotationRpc({ hocuspocus: world.server, runRecords: down, limit: UNLIMITED }, { userId: OTHER, role: "commenter" }, CANVAS, request as never);
    expect(answer).toMatchObject({ id: "req-y", ok: false, error: { code: "INTERNAL" } });
    expect(logged.error).toHaveBeenCalled();
    expect(state(CANVAS)).toEqual(before);
  });
});

// Root AGENTS.md "Health checks": auth failures and rate-limit hits produce structured logs. Every FORBIDDEN (a
// Viewer, a request naming another Space, a rewrite or delete by someone it is not theirs to change) and every BUSY
// is logged once as a warning; other refusals and writes that land are not (inner#2291).
describe("handleAnnotationRpc — auth failures and rate-limit hits are logged", () => {
  beforeEach(() => {
    logged.warn.mockClear();
  });

  /**
   * Assert the one warning a refusal leaves.
   * @param docName - Where the request arrived.
   * @param type - Its type.
   * @param userId - Its caller.
   * @param code - The refusal's code.
   */
  function expectRefusalLogged(docName: string, type: string, userId: string, code: string): void {
    expect(logged.warn).toHaveBeenCalledTimes(1);
    expect(logged.warn).toHaveBeenCalledWith({ ctx: { docName, type, userId }, code }, "annotation_request_refused");
  }

  it.each([
    ["a Viewer's request", "viewer", AUTHOR, CANVAS, "annotation:sticky:reply", { nodeId: NOTE, body: "hi" }],
    ["a request naming another Space", "commenter", AUTHOR, CANVAS, "annotation:sticky:create", { name: "Note", spaceId: SID_DOC, position: { x: 0, y: 0 }, body: "a note" }],
    ["a rewrite by someone not its author", "commenter", OTHER, CANVAS, "annotation:sticky:edit", { nodeId: NOTE, body: "not mine" }],
    ["a delete by neither its author nor the Owner", "commenter", OTHER, CANVAS, "annotation:sticky:delete", { nodeId: NOTE }],
    ["a thread delete by neither its author nor the Owner", "editor", OTHER, DOCUMENT, "annotation:thread:delete", { target: { surface: "document" }, threadId: THREAD_DOC }],
  ] as const)("logs %s once as FORBIDDEN", async (_case, role, userId, docName, type, payload) => {
    await refused(role, userId, docName, type, payload, "FORBIDDEN");
    expectRefusalLogged(docName, type, userId, "FORBIDDEN");
  });

  it("logs a caller over the rate limit once as BUSY", async () => {
    const request = { id: "req-busy", type: "annotation:sticky:create", payload: { spaceId: SID_CANVAS, name: "Note", position: { x: 1, y: 2 }, body: "a note" } };
    const answer = await handleAnnotationRpc({ hocuspocus: world.server, runRecords: memoryRunRecords(), limit: async () => false }, { userId: OTHER, role: "commenter" }, CANVAS, request as never);
    expect(answer).toMatchObject({ ok: false, error: { code: "BUSY" } });
    expectRefusalLogged(CANVAS, "annotation:sticky:create", OTHER, "BUSY");
  });

  it.each([
    ["NOT_FOUND", "owner", OWNER, DOCUMENT, "annotation:thread:delete", { target: { surface: "document" }, threadId: "f0000000-0000-4000-8000-0000000000ff" }],
    ["INVALID_INPUT", "commenter", AUTHOR, DOCUMENT, "annotation:sticky:reply", { nodeId: NOTE, body: "hi" }],
    ["CONFLICT", "owner", AUTHOR, CANVAS, "annotation:sticky:reply", { nodeId: NOTE_LOCKED, body: "a reply" }],
  ] as const)("logs no warning for a %s refusal", async (code, role, userId, docName, type, payload) => {
    await refused(role, userId, docName, type, payload, code);
    expect(logged.warn).not.toHaveBeenCalled();
  });

  it("logs no warning for a write that lands", async () => {
    const answer = await call("commenter", OTHER, CANVAS, "annotation:sticky:reply", { nodeId: NOTE, body: "hi" });
    expect(answer.ok).toBe(true);
    expect(logged.warn).not.toHaveBeenCalled();
  });
});
