// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The assignment mark on an annotation reply (inner#2413 design 3.5): a sticky reply and a thread comment may carry
 * `assignment: { messageId, kind }`, `kind` being `assigned` or `finished`, which collab records on the annotation so
 * the same reply is never written twice. No other request carries it, and nothing else may ride inside it.
 *
 * The schema is read off the main entry (`@shared/index.js`), as `annotation-rpc.test.ts` reads it.
 */

import { describe, expect, it } from "vitest";
import * as shared from "@shared/index.js";

const SPACE = "33333333-3333-4333-8333-333333333333";
const NODE = "44444444-4444-4444-8444-444444444444";
const THREAD = "66666666-6666-4666-8666-666666666666";
const COMMENT = "77777777-7777-4777-8777-777777777777";
const BODY = shared.bodyFromMentionText("My Agent \"Scout\" has finished");

/**
 * Whether the request schema takes a request.
 * @param type - The request type.
 * @param payload - Its payload, `spaceId` added.
 * @returns True when it parses.
 */
function accepts(type: string, payload: Record<string, unknown>): boolean {
  return shared.AnnotationRpcRequestSchema.safeParse({ id: "rpc-1", type, payload: { spaceId: SPACE, ...payload } }).success;
}

const STICKY_REPLY = { nodeId: NODE, body: "I've assigned this to my Agent \"Scout\"" };
const COMMENT_ADD = { target: { surface: "document" }, threadId: THREAD, body: BODY };

describe("AnnotationRpcRequestSchema — the assignment mark (inner#2413 design 3.5)", () => {
  it("takes either kind on a sticky reply", () => {
    expect(accepts("annotation:sticky:reply", { ...STICKY_REPLY, assignment: { messageId: "m-1", kind: "assigned" } })).toBe(true);
    expect(accepts("annotation:sticky:reply", { ...STICKY_REPLY, assignment: { messageId: "m-1", kind: "finished" } })).toBe(true);
  });

  it("takes either kind on a comment added to a Document or media thread", () => {
    expect(accepts("annotation:comment:add", { ...COMMENT_ADD, assignment: { messageId: "m-1", kind: "assigned" } })).toBe(true);
    expect(
      accepts("annotation:comment:add", { ...COMMENT_ADD, target: { surface: "canvas-media", nodeId: NODE }, assignment: { messageId: "m-1", kind: "finished" } }),
    ).toBe(true);
  });

  it("keeps the mark it parsed", () => {
    const parsed = shared.AnnotationRpcRequestSchema.parse({
      id: "rpc-1",
      type: "annotation:sticky:reply",
      payload: { spaceId: SPACE, ...STICKY_REPLY, assignment: { messageId: "m-1", kind: "finished" } },
    });
    expect((parsed.payload as { assignment?: unknown }).assignment).toEqual({ messageId: "m-1", kind: "finished" });
  });

  it("still takes both replies without a mark, as every manual reply is sent", () => {
    expect(accepts("annotation:sticky:reply", STICKY_REPLY)).toBe(true);
    expect(accepts("annotation:comment:add", COMMENT_ADD)).toBe(true);
  });

  it("refuses a kind it does not know", () => {
    expect(accepts("annotation:sticky:reply", { ...STICKY_REPLY, assignment: { messageId: "m-1", kind: "done" } })).toBe(false);
    expect(accepts("annotation:comment:add", { ...COMMENT_ADD, assignment: { messageId: "m-1", kind: "started" } })).toBe(false);
  });

  it("refuses a mark without a message, with an empty one, or with a kind missing", () => {
    expect(accepts("annotation:sticky:reply", { ...STICKY_REPLY, assignment: { kind: "assigned" } })).toBe(false);
    expect(accepts("annotation:sticky:reply", { ...STICKY_REPLY, assignment: { messageId: "", kind: "assigned" } })).toBe(false);
    expect(accepts("annotation:comment:add", { ...COMMENT_ADD, assignment: { messageId: "m-1" } })).toBe(false);
    expect(accepts("annotation:comment:add", { ...COMMENT_ADD, assignment: { messageId: 42, kind: "finished" } })).toBe(false);
  });

  it("refuses anything else riding inside the mark", () => {
    expect(accepts("annotation:sticky:reply", { ...STICKY_REPLY, assignment: { messageId: "m-1", kind: "assigned", agent: "Scout" } })).toBe(false);
    expect(accepts("annotation:comment:add", { ...COMMENT_ADD, assignment: { messageId: "m-1", kind: "finished", by: "x" } })).toBe(false);
  });

  it("refuses a mark that is not an object", () => {
    expect(accepts("annotation:sticky:reply", { ...STICKY_REPLY, assignment: "m-1:assigned" })).toBe(false);
    expect(accepts("annotation:comment:add", { ...COMMENT_ADD, assignment: null })).toBe(false);
  });

  it("refuses the mark on every other request", () => {
    const assignment = { messageId: "m-1", kind: "assigned" };
    expect(accepts("annotation:sticky:create", { position: { x: 0, y: 0 }, body: "a note", assignment })).toBe(false);
    expect(accepts("annotation:sticky:edit", { nodeId: NODE, body: "x", assignment })).toBe(false);
    expect(accepts("annotation:comment:update", { ...COMMENT_ADD, commentId: COMMENT, assignment })).toBe(false);
    expect(accepts("annotation:thread:resolve", { target: { surface: "document" }, threadId: THREAD, assignment })).toBe(false);
  });
});
