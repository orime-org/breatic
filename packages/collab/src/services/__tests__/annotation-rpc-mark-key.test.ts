// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The comment mark collab writes is the one the browser writes (inner#2291 design 4.4). BlockNote's comment mark is
 * an overlapping mark (`excludes: ""`), and y-prosemirror stores such a mark on the Yjs text under the attribute key
 * `comment--<hash>`, the hash being `hashOfJSON(mark.toJSON())` (`sync-plugin.js` `marksToAttributes`). A key that
 * differs from the browser's for the same `{ orphan, threadId }` would leave two marks where the editor expects one.
 *
 * The expected key is taken from y-prosemirror itself: a ProseMirror document carrying the mark is written into a
 * Yjs fragment through `prosemirrorJSONToYXmlFragment`, and the key read off the result. y-prosemirror is the
 * dependency the implementation adds to collab (design 4.4); until then this file fails to load. ProseMirror's model
 * is loaded from beside y-prosemirror, so the schema is built by the same copy y-prosemirror reads it with.
 */

import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import { prosemirrorJSONToYXmlFragment, yXmlFragmentToProsemirrorJSON } from "y-prosemirror";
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

import { bodyFromMentionText, documentBodyFragment, documentSpaceDocName } from "@breatic/shared";
import { createLiveServer } from "../../__tests__/helpers/live-hocuspocus.js";
import { handleAnnotationRpc } from "@collab/services/annotation-rpc.js";
import { memoryRunRecords } from "../../__tests__/helpers/memory-run-records.js";

const PID = "11111111-1111-4111-8111-111111111111";
const SID = "22222222-2222-4222-8222-222222222202";
const DOC = documentSpaceDocName(PID, SID);
const USER = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

/** The slice of prosemirror-model this file uses. */
interface ProseMirrorModel {
  Schema: new (spec: unknown) => unknown;
}

/**
 * ProseMirror's model as y-prosemirror loads it: resolved from y-prosemirror's own location, ES module build.
 * @returns The module.
 */
async function proseMirrorModel(): Promise<ProseMirrorModel> {
  const fromHere = createRequire(import.meta.url);
  const besideYProsemirror = createRequire(fromHere.resolve("y-prosemirror"));
  const cjs = besideYProsemirror.resolve("prosemirror-model");
  return (await import(pathToFileURL(join(dirname(cjs), "index.js")).href)) as ProseMirrorModel;
}

/**
 * A schema with BlockNote's comment mark: attributes `orphan` then `threadId`, overlapping (`excludes: ""`).
 * @returns The schema.
 */
async function commentSchema(): Promise<unknown> {
  const { Schema } = await proseMirrorModel();
  return new Schema({
    nodes: {
      doc: { content: "paragraph+" },
      paragraph: { content: "text*" },
      text: {},
    },
    marks: {
      comment: {
        excludes: "",
        inclusive: false,
        attrs: { orphan: { default: false }, threadId: { default: "" } },
      },
    },
  });
}

/**
 * The attribute key y-prosemirror writes for a comment mark.
 * @param attrs - The mark's attributes.
 * @param attrs.orphan - Whether its thread is resolved or gone.
 * @param attrs.threadId - Its thread.
 * @returns The key.
 */
async function yProsemirrorKey(attrs: { orphan: boolean; threadId: string }): Promise<string> {
  const doc = new Y.Doc();
  const fragment = doc.getXmlFragment("prosemirror");
  prosemirrorJSONToYXmlFragment(
    (await commentSchema()) as never,
    { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Hello", marks: [{ type: "comment", attrs }] }] }] },
    fragment,
  );
  const text = (fragment.get(0) as Y.XmlElement).get(0) as Y.XmlText;
  const [run] = text.toDelta() as Array<{ attributes?: Record<string, unknown> }>;
  const keys = Object.keys(run?.attributes ?? {});
  expect(keys).toHaveLength(1);
  return keys[0]!;
}

let server: ReturnType<typeof createLiveServer>;
let close: () => Promise<void>;
let live: Y.Doc;

beforeEach(async () => {
  server = createLiveServer();
  const holder = await server.openDirectConnection(DOC, { user: { id: "seed" } });
  await holder.transact((doc) => {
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
  });
  live = holder.document as unknown as Y.Doc;
  close = () => holder.disconnect();
});

afterEach(async () => {
  await close();
});

/**
 * The body's only text.
 * @returns The text.
 */
function bodyText(): Y.XmlText {
  const group = documentBodyFragment(live).get(0) as Y.XmlElement;
  return ((group.get(0) as Y.XmlElement).get(0) as Y.XmlElement).get(0) as Y.XmlText;
}

/**
 * Send one request as a commenter.
 * @param type - The type.
 * @param payload - The payload, without `spaceId`.
 * @returns The answer's result.
 */
async function rpc(type: string, payload: Record<string, unknown>): Promise<Record<string, unknown> | undefined> {
  const answer = (await handleAnnotationRpc({ hocuspocus: server, runRecords: memoryRunRecords(), limit: async () => true }, { userId: USER, role: "commenter" }, DOC, {
    id: "rpc-1",
    type,
    payload: { spaceId: SID, ...payload },
  } as never)) as unknown as { ok: boolean; result?: Record<string, unknown> };
  expect(answer).toMatchObject({ ok: true });
  return answer.result;
}

/**
 * The comment mark keys on the body's first run.
 * @returns The keys and their values.
 */
function markedRun(): Record<string, unknown> {
  const [, run] = bodyText().toDelta() as Array<{ insert: string; attributes?: Record<string, unknown> }>;
  expect(run?.insert).toBe("world");
  return run?.attributes ?? {};
}

describe("comment mark key", () => {
  it("is y-prosemirror's key for the same mark, open and then resolved", async () => {
    const text = bodyText();
    const rel = (i: number): string => Buffer.from(Y.encodeRelativePosition(Y.createRelativePositionFromTypeIndex(text, i))).toString("base64");
    const created = await rpc("annotation:thread:create", {
      target: { surface: "document", segments: [{ start: rel(6), end: rel(11) }] },
      body: bodyFromMentionText("about this word"),
    });
    const threadId = created?.threadId as string;

    const open = await yProsemirrorKey({ orphan: false, threadId });
    expect(markedRun()).toEqual({ [open]: { orphan: false, threadId } });

    await rpc("annotation:thread:resolve", { target: { surface: "document" }, threadId });
    const resolved = await yProsemirrorKey({ orphan: true, threadId });
    expect(resolved).not.toBe(open);
    expect(markedRun()).toEqual({ [resolved]: { orphan: true, threadId } });
  });

  it("reads back through y-prosemirror as one comment mark", async () => {
    const text = bodyText();
    const rel = (i: number): string => Buffer.from(Y.encodeRelativePosition(Y.createRelativePositionFromTypeIndex(text, i))).toString("base64");
    const created = await rpc("annotation:thread:create", {
      target: { surface: "document", segments: [{ start: rel(6), end: rel(11) }] },
      body: bodyFromMentionText("about this word"),
    });
    const json = yXmlFragmentToProsemirrorJSON(documentBodyFragment(live)) as unknown as {
      content: Array<{ content: Array<{ content: Array<{ content: Array<{ text: string; marks?: unknown[] }> }> }> }>;
    };
    const runs = json.content[0]!.content[0]!.content[0]!.content;
    expect(runs).toEqual([
      { type: "text", text: "Hello " },
      { type: "text", text: "world", marks: [{ type: "comment", attrs: { orphan: false, threadId: created?.threadId } }] },
    ]);
  });
});
