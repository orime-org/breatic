// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The annotation request contract (inner#2291 design 4.2 and 4.6): every role's annotation write reaches collab as an
 * `annotation:*` stateless request shaped `{ id, type, payload }`. These cases pin what the shared schema accepts:
 * one valid request of each of the eleven types, the per-surface metadata whitelist, and the body bounds
 * (NOTE_MAX_CHARS for a sticky, none but non-blank for a thread comment).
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
    ["annotation:sticky:create", { name: "Note", position: { x: 10, y: -20.5 }, body: "a note" }],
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
    expect(accepts(req("annotation:sticky:create", { name: "Note", position: { x: 0, y: 0 }, body: "a note", threadMetadata: { proposalId: "p-1" } }))).toBe(false);
    expect(accepts(req("annotation:sticky:reply", { nodeId: NODE, body: "a reply", metadata: { fromAgent: true } }))).toBe(false);
    expect(accepts(req("annotation:sticky:edit", { nodeId: NODE, body: "x", metadata: {} }))).toBe(false);
  });
});

describe("AnnotationRpcRequestSchema — document target", () => {
  it("accepts a comment over a document of 1500 paragraphs, one segment each", () => {
    const segments = Array.from({ length: 1500 }, () => SEGMENT);
    expect(accepts(req("annotation:thread:create", { target: { ...DOCUMENT, segments }, body: BODY }))).toBe(true);
  });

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

describe("AnnotationRpcRequestSchema — a new sticky's name", () => {
  it("carries the name the creator's interface gives it, within the name cap (inner#2384)", () => {
    const sticky = (payload: Record<string, unknown>): boolean => accepts(req("annotation:sticky:create", { position: { x: 0, y: 0 }, body: "a note", ...payload }));
    expect(sticky({ name: "批注" })).toBe(true);
    expect(sticky({})).toBe(false);
    expect(sticky({ name: "" })).toBe(false);
    expect(sticky({ name: "x".repeat(256) })).toBe(false);
  });
});

describe("AnnotationRpcRequestSchema — body format and length", () => {
  it("takes a sticky body up to the cap and refuses one past it", () => {
    expect(accepts(req("annotation:sticky:create", { name: "Note", position: { x: 0, y: 0 }, body: "x".repeat(NOTE_MAX_CHARS) }))).toBe(true);
    expect(accepts(req("annotation:sticky:create", { name: "Note", position: { x: 0, y: 0 }, body: "x".repeat(NOTE_MAX_CHARS + 1) }))).toBe(false);
    expect(accepts(req("annotation:sticky:reply", { nodeId: NODE, body: "x".repeat(NOTE_MAX_CHARS + 1) }))).toBe(false);
    expect(accepts(req("annotation:sticky:edit", { nodeId: NODE, replyId: REPLY, body: "x".repeat(NOTE_MAX_CHARS + 1) }))).toBe(false);
  });

  it("counts a sticky mention as its @name, as the write box does", () => {
    const mention = shared.mentionMarkdown(MEMBER, "Al");
    const body = "x".repeat(NOTE_MAX_CHARS - 3) + mention;
    expect(shared.mentionPlainText(body)).toHaveLength(NOTE_MAX_CHARS);
    expect(body.length).toBeGreaterThan(NOTE_MAX_CHARS);
    expect(accepts(req("annotation:sticky:create", { name: "Note", position: { x: 0, y: 0 }, body }))).toBe(true);
  });

  it("refuses an empty sticky body and a sticky body that is not a string", () => {
    expect(accepts(req("annotation:sticky:create", { name: "Note", position: { x: 0, y: 0 }, body: "" }))).toBe(false);
    expect(accepts(req("annotation:sticky:create", { name: "Note", position: { x: 0, y: 0 }, body: BODY }))).toBe(false);
  });

  // Design 4.3 (user 2026-12-10): a thread comment body is not bounded by NOTE_MAX_CHARS or a paragraph count on the
  // server; only the document size gate and the message limit stop it. The write box keeps its maxLength, and an
  // Agent-landed comment carries a whole rewrite, as on main; an update carries no source, so the cap cannot be
  // lifted for the Agent alone.
  it.each([
    ["one 400-character paragraph", shared.bodyFromMentionText("x".repeat(400))],
    ["two 200-character paragraphs", ["a".repeat(200), "b".repeat(200)].flatMap((t) => shared.bodyFromMentionText(t) as unknown[])],
    ["60 paragraphs", Array.from({ length: 60 }, (_unused, i) => shared.bodyFromMentionText(`p${i % 10}`) as unknown[]).flat()],
  ])("takes a thread comment body past the write box cap: %s", (_case, body) => {
    expect(accepts(req("annotation:thread:create", { target: { ...DOCUMENT, segments: [SEGMENT] }, body }))).toBe(true);
    expect(accepts(req("annotation:thread:create", { target: DOCUMENT, body, threadMetadata: { mediaBlockId: "block-1" } }))).toBe(true);
    expect(accepts(req("annotation:thread:create", { target: MEDIA, body, threadMetadata: { mediaAnchor: MEDIA_ANCHOR } }))).toBe(true);
    expect(accepts(req("annotation:thread:create", { target: MOTION, body, threadMetadata: { webAnimationAnchor: MOTION_ANCHOR } }))).toBe(true);
    expect(accepts(req("annotation:comment:add", { target: DOCUMENT, threadId: THREAD, body }))).toBe(true);
    expect(accepts(req("annotation:comment:update", { target: MEDIA, threadId: THREAD, commentId: COMMENT, body }))).toBe(true);
  });

  // The body web's prepareComment (document-proposal-landing.ts) builds from an Agent rewrite: the rewrite's
  // non-blank blocks (commentTextOf), each through asCommentBody, flattened.
  it("takes an Agent-landed document thread made from a 450-character rewrite", () => {
    const rewrite = ["a".repeat(150), "", "b".repeat(150), "c".repeat(150)];
    const body = rewrite.filter((t) => t.trim() !== "").flatMap((t) => shared.bodyFromMentionText(t) as unknown[]);
    expect(
      accepts(
        req("annotation:thread:create", {
          target: { ...DOCUMENT, segments: [SEGMENT] },
          body,
          threadMetadata: { proposalId: "p-1" },
          commentMetadata: { fromAgent: true },
        }),
      ),
    ).toBe(true);
    const single = shared.bodyFromMentionText("x".repeat(450));
    expect(
      accepts(
        req("annotation:thread:create", { target: DOCUMENT, body: single, threadMetadata: { mediaBlockId: "block-1", proposalId: "p-1" }, commentMetadata: { fromAgent: true } }),
      ),
    ).toBe(true);
  });

  it("still refuses a blank thread comment body and an empty one", () => {
    for (const body of [shared.bodyFromMentionText(""), shared.bodyFromMentionText("   "), [], [{ type: "paragraph", content: [] }]]) {
      expect(accepts(req("annotation:comment:add", { target: DOCUMENT, threadId: THREAD, body }))).toBe(false);
      expect(accepts(req("annotation:thread:create", { target: MOTION, body, threadMetadata: { webAnimationAnchor: MOTION_ANCHOR } }))).toBe(false);
      expect(accepts(req("annotation:comment:update", { target: MEDIA, threadId: THREAD, commentId: COMMENT, body }))).toBe(false);
    }
  });

  // A mention's name is bounded by the studio name contract (`.max(255)` in schemas/api.ts), the longest name a
  // member can carry.
  it("takes a mention named with a 255-character name and refuses 256", () => {
    const named = (name: string): unknown => shared.bodyFromMentionText(`${shared.mentionMarkdown(MEMBER, name)} hi`);
    expect(accepts(req("annotation:comment:add", { target: DOCUMENT, threadId: THREAD, body: named("n".repeat(255)) }))).toBe(true);
    expect(accepts(req("annotation:comment:add", { target: DOCUMENT, threadId: THREAD, body: named("n".repeat(256)) }))).toBe(false);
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

// A comment body is exactly what the write box makes (`bodyFromMentionText`, web's `asCommentBody`): paragraphs of
// plain text runs and mention inlines, nothing else, so nothing the length cap does not count can ride along.
describe("AnnotationRpcRequestSchema — a comment body is the write box's shape and nothing more", () => {
  const RUN = { type: "text", text: "looks good", styles: {} };
  const MENTION = { type: "mention", props: { userId: MEMBER, name: "Al" } };

  /**
   * Whether all three body-carrying requests take a body.
   * @param body - The body.
   * @returns One verdict per request type.
   */
  function takes(body: unknown): boolean[] {
    return [
      accepts(req("annotation:thread:create", { target: MOTION, body, threadMetadata: { webAnimationAnchor: MOTION_ANCHOR } })),
      accepts(req("annotation:comment:add", { target: DOCUMENT, threadId: THREAD, body })),
      accepts(req("annotation:comment:update", { target: MEDIA, threadId: THREAD, commentId: COMMENT, body })),
    ];
  }

  it("takes what the write box makes, with and without a mention", () => {
    expect(takes(shared.bodyFromMentionText("looks good"))).toEqual([true, true, true]);
    expect(takes(shared.bodyFromMentionText(`ask ${shared.mentionMarkdown(MEMBER, "Al")} about it`))).toEqual([true, true, true]);
    expect(takes(shared.bodyFromMentionText(shared.mentionMarkdown(MEMBER, "Al")))).toEqual([true, true, true]);
  });

  it.each([
    ["a block that is not a paragraph", [{ type: "heading", content: [RUN] }]],
    ["props on a block", [{ type: "paragraph", props: { textColor: "red" }, content: [RUN] }]],
    ["children on a block", [{ type: "paragraph", content: [RUN], children: [] }]],
    ["an extra key on a block", [{ type: "paragraph", content: [RUN], id: "b1" }]],
    ["a block whose content is a string", [{ type: "paragraph", content: "looks good" }]],
    ["an inline of an unknown type", [{ type: "paragraph", content: [RUN, { type: "link", href: "https://example.test", content: [RUN] }] }]],
    ["an extra key on a text run", [{ type: "paragraph", content: [{ ...RUN, colour: "red" }] }]],
    ["a styled text run", [{ type: "paragraph", content: [{ ...RUN, styles: { bold: true } }] }]],
    ["a text run without text", [{ type: "paragraph", content: [RUN, { type: "text", styles: {} }] }]],
    ["a mention naming no user id", [{ type: "paragraph", content: [RUN, { type: "mention", props: { userId: "not-a-uuid", name: "Al" } }] }]],
    ["an extra key on a mention", [{ type: "paragraph", content: [RUN, { ...MENTION, extra: 1 }] }]],
    ["an extra key in a mention's props", [{ type: "paragraph", content: [RUN, { ...MENTION, props: { ...MENTION.props, role: "owner" } }] }]],
    ["a block that is not an object", [{ type: "paragraph", content: [RUN] }, "looks good"]],
  ])("refuses %s", (_case, body) => {
    expect(takes(body)).toEqual([false, false, false]);
  });

  it("refuses huge text hidden outside the runs the cap counts", () => {
    const hidden = "x".repeat(100_000);
    for (const body of [
      [{ type: "paragraph", content: [RUN], note: hidden }],
      [{ type: "paragraph", content: [{ ...RUN, hidden }] }],
      [{ type: "paragraph", content: [RUN, { type: "image", url: hidden }] }],
      [{ type: "paragraph", content: [RUN] }, { type: "codeBlock", content: [{ type: "text", text: hidden, styles: {} }] }],
    ]) {
      expect(takes(body)).toEqual([false, false, false]);
    }
  });
});

// inner#2291: a caller over the annotation rate limit is told to wait, apart from a refusal (`BUSY`, a Space RPC code).
describe("AnnotationRpcResponseSchema — a caller over the rate limit", () => {
  it("takes an answer marked BUSY", () => {
    expect(shared.AnnotationRpcResponseSchema.safeParse({ id: "r1", ok: false, error: { code: "BUSY", message: "Too many requests" } }).success).toBe(true);
  });
});
