// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * A pasted Seedance 2.5 draft keeps saying it is one in its history (inner#2410, design 5.4 "copy"): a paste's media
 * history item may carry the draft info its content is, in the `DraftInfo` shape, so the history row it makes holds
 * `metadata.draft` as the worker's rows do.
 */

import { describe, expect, it } from "vitest";

import { canvasPasteSchema, pasteHistoryItemSchema } from "@shared/schemas/api.js";

const NODE = "5e2f8c1a-3b4d-4e6f-8a9b-0c1d2e3f4a5b";
const DRAFT = { taskId: "33333333-3333-4333-8333-333333333333", resultIndex: 1, createdAt: "2026-12-14T12:00:00.000Z", duration: 8, aspectRatio: "9:16", videoSeconds: 0 };
const ITEM = { node_id: NODE, kind: "media" as const, content: "https://resource-dev.breatic.cc/video/2026-12-01/1_draft.mp4" };

describe("pasteHistoryItemSchema: a draft", () => {
  it("keeps the draft info a media item carries", () => {
    const parsed = pasteHistoryItemSchema.safeParse({ ...ITEM, draft: DRAFT });
    expect(parsed.success).toBe(true);
    expect((parsed.data as Record<string, unknown> | undefined)?.draft).toEqual(DRAFT);
  });

  it("keeps a draft whose ratio the first frame decided (null)", () => {
    const parsed = pasteHistoryItemSchema.safeParse({ ...ITEM, draft: { ...DRAFT, aspectRatio: null } });
    expect(parsed.success).toBe(true);
    expect((parsed.data as Record<string, unknown> | undefined)?.draft).toEqual({ ...DRAFT, aspectRatio: null });
  });

  it("takes an item with no draft as before", () => {
    const parsed = pasteHistoryItemSchema.safeParse(ITEM);
    expect(parsed.success).toBe(true);
    expect(parsed.data).not.toHaveProperty("draft");
  });

  it.each([
    ["a task id that is no string", { ...DRAFT, taskId: 7 }],
    ["a result index that is no number", { ...DRAFT, resultIndex: "1" }],
    ["no createdAt", { taskId: DRAFT.taskId, resultIndex: 1, duration: 8, aspectRatio: "9:16", videoSeconds: 0 }],
    ["a duration that is no number", { ...DRAFT, duration: "8" }],
    ["no videoSeconds", { taskId: DRAFT.taskId, resultIndex: 1, createdAt: DRAFT.createdAt, duration: 8, aspectRatio: "9:16" }],
    ["a string", "draft"],
  ])("rejects a draft with %s", (_name, draft) => {
    expect(pasteHistoryItemSchema.safeParse({ ...ITEM, draft }).success).toBe(false);
  });

  it("carries the draft through the whole paste body", () => {
    const parsed = canvasPasteSchema.safeParse({ project_id: "11111111-1111-4111-8111-111111111111", urls: [ITEM.content], pairs: [], history: [{ ...ITEM, draft: DRAFT }] });
    expect(parsed.success).toBe(true);
    expect((parsed.data?.history[0] as Record<string, unknown> | undefined)?.draft).toEqual(DRAFT);
  });
});
