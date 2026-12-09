// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * inner#2342: the request an annotation write sends. Its excerpt is cut by characters, never inside one, and the
 * request refuses text that is not whole Unicode, which the database would refuse after the notices were planned.
 */
import { describe, expect, it } from "vitest";

import { ANNOTATION_NOTICE_EXCERPT_MAX, annotationNoticeExcerpt, annotationNoticeRequestSchema } from "@shared/annotation-notice.js";

const SPACE = { id: "33333333-3333-4333-8333-333333333333", name: "Script", type: "document" };
const base = { mentions: [], replies: [], space: SPACE, target: { surface: "document", threadId: "t1" }, excerpt: "ok" };

describe("annotationNoticeExcerpt", () => {
  it("keeps a character whole when the cut falls inside it", () => {
    const text = `${"a".repeat(ANNOTATION_NOTICE_EXCERPT_MAX - 1)}😀tail`;
    const cut = annotationNoticeExcerpt(text);
    expect(() => encodeURIComponent(cut)).not.toThrow();
    expect([...cut]).toHaveLength(ANNOTATION_NOTICE_EXCERPT_MAX);
    expect(cut.endsWith("😀")).toBe(true);
  });

  it("reads mentions as @name and trims the ends", () => {
    expect(annotationNoticeExcerpt(" hi [@Ann](mention:11111111-1111-4111-8111-111111111111) ")).toBe("hi @Ann");
  });
});

describe("annotationNoticeRequestSchema", () => {
  it("takes an excerpt of the longest length in characters, emoji included", () => {
    expect(annotationNoticeRequestSchema.safeParse({ ...base, excerpt: "😀".repeat(ANNOTATION_NOTICE_EXCERPT_MAX) }).success).toBe(true);
    expect(annotationNoticeRequestSchema.safeParse({ ...base, excerpt: "😀".repeat(ANNOTATION_NOTICE_EXCERPT_MAX + 1) }).success).toBe(false);
  });

  it("refuses text that is not whole Unicode", () => {
    expect(annotationNoticeRequestSchema.safeParse({ ...base, excerpt: "half \ud83d" }).success).toBe(false);
    expect(annotationNoticeRequestSchema.safeParse({ ...base, space: { ...SPACE, name: "\udc00" } }).success).toBe(false);
  });
});
