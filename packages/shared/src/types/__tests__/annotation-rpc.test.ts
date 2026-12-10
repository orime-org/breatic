// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The annotation request contract (inner#2291 design 4.2 and 4.6): every role's annotation write reaches collab as an
 * `annotation:*` stateless request shaped `{ id, type, payload }`. These cases pin what the shared schema accepts:
 * one valid request of each of the eleven types, the per-surface metadata whitelist, and the existing length cap.
 *
 * The schema is read off the main entry (`@shared/index.js`), so a missing export fails as an assertion rather than
 * as a module load error, and a schema only reachable through a sub-barrel fails too.
 */

import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import * as shared from "@shared/index.js";

/** The surface of a zod schema these cases use. */
interface ParseSchema {
  safeParse(value: unknown): { success: boolean };
}

/**
 * The request schema from the main entry.
 * @returns The schema.
 */
function schema(): ParseSchema {
  const value = (shared as Record<string, unknown>).AnnotationRpcRequestSchema;
  expect(value, "@breatic/shared exports AnnotationRpcRequestSchema").toBeDefined();
  expect(typeof (value as ParseSchema).safeParse).toBe("function");
  return value as ParseSchema;
}

/**
 * Whether the schema accepts a request.
 * @param request - The request.
 * @returns True when it parses.
 */
function accepts(request: unknown): boolean {
  return schema().safeParse(request).success;
}

/**
 * How much one person may write on one note or comment, in characters: the web's `NOTE_MAX_CHARS`
 * (`packages/web/src/spaces/canvas/annotation/caps.ts`), which every annotation write box takes as `maxLength`,
 * a mention counting as its "@name".
 */
const NOTE_MAX_CHARS = 300;

const SPACE = "33333333-3333-4333-8333-333333333333";
const NODE = "44444444-4444-4444-8444-444444444444";
const REPLY = "55555555-5555-4555-8555-555555555555";
const THREAD = "66666666-6666-4666-8666-666666666666";
const COMMENT = "77777777-7777-4777-8777-777777777777";
const MEMBER = "88888888-8888-4888-8888-888888888888";
const EXECUTION = "99999999-9999-4999-8999-999999999999";

/**
 * A relative position in a text, encoded as the browser sends it.
 * @param text - The text.
 * @param index - The character index.
 * @returns Base64 of `Y.encodeRelativePosition`.
 */
function rel(text: Y.Text, index: number): string {
  return Buffer.from(Y.encodeRelativePosition(Y.createRelativePositionFromTypeIndex(text, index))).toString("base64");
}

const doc = new Y.Doc();
const text = doc.getText("t");
text.insert(0, "Hello world");
const SEGMENT = { start: rel(text, 6), end: rel(text, 11) };

const BODY = shared.bodyFromMentionText("looks good");
const MEDIA_ANCHOR = { media: "https://assets.example.test/a.png", time: null, frame: null, pin: { x: 0.5, y: 0.5 }, marks: [] };
const MOTION_ANCHOR = { executionId: EXECUTION, timeSeconds: 1.5, point: null };

const DOCUMENT = { surface: "document" } as const;
const MEDIA = { surface: "canvas-media", nodeId: NODE } as const;
const MOTION = { surface: "motion" } as const;

/**
 * One request.
 * @param type - Its type.
 * @param payload - Its payload, `spaceId` added.
 * @returns The request.
 */
function req(type: string, payload: Record<string, unknown>): unknown {
  return { id: "rpc-1", type, payload: { spaceId: SPACE, ...payload } };
}

describe("AnnotationRpcRequestSchema — one valid request of each type", () => {
  it.each([
    ["annotation:sticky:create", { position: { x: 10, y: -20.5 }, body: "a note" }],
    ["annotation:sticky:reply", { nodeId: NODE, body: "a reply" }],
    ["annotation:sticky:edit", { nodeId: NODE, body: "rewritten body" }],
    ["annotation:sticky:edit", { nodeId: NODE, replyId: REPLY, body: "rewritten reply" }],
    ["annotation:sticky:delete", { nodeId: NODE }],
    ["annotation:sticky:delete", { nodeId: NODE, replyId: REPLY }],
    ["annotation:thread:create", { target: { ...DOCUMENT, segments: [SEGMENT] }, body: BODY }],
    ["annotation:thread:create", { target: DOCUMENT, body: BODY, threadMetadata: { mediaBlockId: "block-1" } }],
    [
      "annotation:thread:create",
      { target: { ...DOCUMENT, segments: [SEGMENT] }, body: BODY, threadMetadata: { proposalId: "p-1" }, commentMetadata: { fromAgent: true } },
    ],
    ["annotation:thread:create", { target: MEDIA, body: BODY, threadMetadata: { mediaAnchor: MEDIA_ANCHOR } }],
    ["annotation:thread:create", { target: MOTION, body: BODY, threadMetadata: { webAnimationAnchor: MOTION_ANCHOR } }],
    ["annotation:comment:add", { target: DOCUMENT, threadId: THREAD, body: BODY }],
    ["annotation:comment:update", { target: MEDIA, threadId: THREAD, commentId: COMMENT, body: BODY }],
    ["annotation:comment:delete", { target: MOTION, threadId: THREAD, commentId: COMMENT }],
    ["annotation:thread:resolve", { target: DOCUMENT, threadId: THREAD }],
    ["annotation:thread:unresolve", { target: MEDIA, threadId: THREAD }],
    ["annotation:thread:delete", { target: MOTION, threadId: THREAD }],
  ])("%s parses", (type, payload) => {
    expect(accepts(req(type, payload))).toBe(true);
  });

  it("refuses an unknown type, a missing id and a missing spaceId", () => {
    expect(accepts(req("annotation:sticky:move", { nodeId: NODE, position: { x: 0, y: 0 } }))).toBe(false);
    expect(accepts({ type: "annotation:sticky:delete", payload: { spaceId: SPACE, nodeId: NODE } })).toBe(false);
    expect(accepts({ id: "rpc-1", type: "annotation:sticky:delete", payload: { nodeId: NODE } })).toBe(false);
  });
});

describe("AnnotationRpcRequestSchema — metadata whitelist (design 4.2)", () => {
  it("refuses an unknown thread metadata key on every surface", () => {
    for (const target of [{ ...DOCUMENT, segments: [SEGMENT] }, MEDIA, MOTION]) {
      expect(accepts(req("annotation:thread:create", { target, body: BODY, threadMetadata: { color: "red" } }))).toBe(false);
    }
  });

  it("refuses a known key beside an unknown one", () => {
    expect(
      accepts(req("annotation:thread:create", { target: DOCUMENT, body: BODY, threadMetadata: { mediaBlockId: "block-1", extra: 1 } })),
    ).toBe(false);
  });

  it("refuses a key that belongs to another surface", () => {
    expect(accepts(req("annotation:thread:create", { target: MEDIA, body: BODY, threadMetadata: { mediaBlockId: "block-1" } }))).toBe(false);
    expect(accepts(req("annotation:thread:create", { target: MOTION, body: BODY, threadMetadata: { mediaAnchor: MEDIA_ANCHOR } }))).toBe(false);
    expect(
      accepts(req("annotation:thread:create", { target: { ...DOCUMENT, segments: [SEGMENT] }, body: BODY, threadMetadata: { webAnimationAnchor: MOTION_ANCHOR } })),
    ).toBe(false);
  });

  it("refuses a Motion anchor that WebAnimationAnchorSchema refuses", () => {
    const bad = { ...MOTION_ANCHOR, executionId: "not-a-uuid" };
    expect(accepts(req("annotation:thread:create", { target: MOTION, body: BODY, threadMetadata: { webAnimationAnchor: bad } }))).toBe(false);
    const extra = { ...MOTION_ANCHOR, colour: "red" };
    expect(accepts(req("annotation:thread:create", { target: MOTION, body: BODY, threadMetadata: { webAnimationAnchor: extra } }))).toBe(false);
  });

  it("accepts fromAgent only on a document create that carries a proposalId", () => {
    const target = { ...DOCUMENT, segments: [SEGMENT] };
    expect(accepts(req("annotation:thread:create", { target, body: BODY, commentMetadata: { fromAgent: true } }))).toBe(false);
    expect(
      accepts(req("annotation:thread:create", { target, body: BODY, threadMetadata: { mediaBlockId: "block-1" }, commentMetadata: { fromAgent: true } })),
    ).toBe(false);
    expect(
      accepts(req("annotation:thread:create", { target: MEDIA, body: BODY, threadMetadata: { mediaAnchor: MEDIA_ANCHOR }, commentMetadata: { fromAgent: true } })),
    ).toBe(false);
    expect(
      accepts(req("annotation:thread:create", { target, body: BODY, threadMetadata: { proposalId: "p-1" }, commentMetadata: { fromAgent: true, by: "x" } })),
    ).toBe(false);
  });

  it("refuses any metadata on replies, updates and stickies", () => {
    expect(accepts(req("annotation:comment:add", { target: DOCUMENT, threadId: THREAD, body: BODY, commentMetadata: { fromAgent: true } }))).toBe(false);
    expect(accepts(req("annotation:comment:add", { target: DOCUMENT, threadId: THREAD, body: BODY, threadMetadata: { proposalId: "p-1" } }))).toBe(false);
    expect(
      accepts(req("annotation:comment:update", { target: DOCUMENT, threadId: THREAD, commentId: COMMENT, body: BODY, commentMetadata: { fromAgent: true } })),
    ).toBe(false);
    expect(accepts(req("annotation:sticky:create", { position: { x: 0, y: 0 }, body: "a note", threadMetadata: { proposalId: "p-1" } }))).toBe(false);
    expect(accepts(req("annotation:sticky:reply", { nodeId: NODE, body: "a reply", metadata: { fromAgent: true } }))).toBe(false);
    expect(accepts(req("annotation:sticky:edit", { nodeId: NODE, body: "x", metadata: {} }))).toBe(false);
  });
});

describe("AnnotationRpcRequestSchema — document target", () => {
  it("refuses segments on a whole-media comment", () => {
    expect(
      accepts(req("annotation:thread:create", { target: { ...DOCUMENT, segments: [SEGMENT] }, body: BODY, threadMetadata: { mediaBlockId: "block-1" } })),
    ).toBe(false);
  });

  it("refuses segments outside a create", () => {
    expect(accepts(req("annotation:comment:add", { target: { ...DOCUMENT, segments: [SEGMENT] }, threadId: THREAD, body: BODY }))).toBe(false);
    expect(accepts(req("annotation:thread:resolve", { target: { ...DOCUMENT, segments: [SEGMENT] }, threadId: THREAD }))).toBe(false);
  });

  it("refuses a canvas-media target without a node", () => {
    expect(accepts(req("annotation:thread:resolve", { target: { surface: "canvas-media" }, threadId: THREAD }))).toBe(false);
  });
});

describe("AnnotationRpcRequestSchema — body format and length (NOTE_MAX_CHARS)", () => {
  it("takes a sticky body up to the cap and refuses one past it", () => {
    expect(accepts(req("annotation:sticky:create", { position: { x: 0, y: 0 }, body: "x".repeat(NOTE_MAX_CHARS) }))).toBe(true);
    expect(accepts(req("annotation:sticky:create", { position: { x: 0, y: 0 }, body: "x".repeat(NOTE_MAX_CHARS + 1) }))).toBe(false);
    expect(accepts(req("annotation:sticky:reply", { nodeId: NODE, body: "x".repeat(NOTE_MAX_CHARS + 1) }))).toBe(false);
    expect(accepts(req("annotation:sticky:edit", { nodeId: NODE, replyId: REPLY, body: "x".repeat(NOTE_MAX_CHARS + 1) }))).toBe(false);
  });

  it("counts a sticky mention as its @name, as the write box does", () => {
    const mention = shared.mentionMarkdown(MEMBER, "Al");
    const body = "x".repeat(NOTE_MAX_CHARS - 3) + mention;
    expect(shared.mentionPlainText(body)).toHaveLength(NOTE_MAX_CHARS);
    expect(body.length).toBeGreaterThan(NOTE_MAX_CHARS);
    expect(accepts(req("annotation:sticky:create", { position: { x: 0, y: 0 }, body }))).toBe(true);
  });

  it("refuses an empty sticky body and a sticky body that is not a string", () => {
    expect(accepts(req("annotation:sticky:create", { position: { x: 0, y: 0 }, body: "" }))).toBe(false);
    expect(accepts(req("annotation:sticky:create", { position: { x: 0, y: 0 }, body: BODY }))).toBe(false);
  });

  it("takes a thread comment body up to the cap and refuses one past it", () => {
    const at = shared.bodyFromMentionText("x".repeat(NOTE_MAX_CHARS));
    const past = shared.bodyFromMentionText("x".repeat(NOTE_MAX_CHARS + 1));
    expect(accepts(req("annotation:comment:add", { target: DOCUMENT, threadId: THREAD, body: at }))).toBe(true);
    expect(accepts(req("annotation:comment:add", { target: DOCUMENT, threadId: THREAD, body: past }))).toBe(false);
    expect(accepts(req("annotation:thread:create", { target: MOTION, body: past, threadMetadata: { webAnimationAnchor: MOTION_ANCHOR } }))).toBe(false);
    expect(accepts(req("annotation:comment:update", { target: MEDIA, threadId: THREAD, commentId: COMMENT, body: past }))).toBe(false);
  });

  it("refuses a thread comment body that is a plain string", () => {
    expect(accepts(req("annotation:comment:add", { target: DOCUMENT, threadId: THREAD, body: "looks good" }))).toBe(false);
  });
});

describe("AnnotationRpcResponseSchema — a repeat of a request still running (design 4.7)", () => {
  /**
   * Whether the main entry's response schema accepts a value.
   * @param value - The answer.
   * @returns Whether it parses.
   */
  function answers(value: unknown): boolean {
    return shared.AnnotationRpcResponseSchema.safeParse(value).success;
  }

  // A repeat of an id collab is still running is answered apart from a refusal, the way the server's run-once marks
  // its 409 `Idempotency-Status: in_progress`: the page shows it failed and may resend under the same id.
  it("takes an answer marked IN_PROGRESS", () => {
    expect(answers({ id: "r1", ok: false, error: { code: "IN_PROGRESS", message: "Still running" } })).toBe(true);
  });

  it("still refuses a code nobody answers with", () => {
    expect(answers({ id: "r1", ok: false, error: { code: "RUNNING", message: "x" } })).toBe(false);
  });
});
