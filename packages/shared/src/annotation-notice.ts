// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The notices an annotation write asks for (inner#2342): the request the page sends after writing, and the place in a
 * Space a notice opens. The page posts it; the server validates it and stores `space`, `target` and `excerpt` in the
 * notice's payload; the bell reads them back to open the annotation.
 */
import { z } from "zod";

import { mentionPlainText } from "@shared/annotation-mention.js";

/** The longest excerpt a notice carries. */
export const ANNOTATION_NOTICE_EXCERPT_MAX = 140;

/**
 * Text as whole Unicode, at most `max` characters (code points). A half character -- a lone surrogate -- is refused:
 * the database refuses it in JSON, and every notice of the request would be lost with it.
 * @param max - The most characters.
 * @returns The schema.
 * @throws {never} Never.
 */
function wholeText(max: number): z.ZodType<string> {
  return z.string().refine((value) => !LONE_SURROGATE.test(value) && [...value].length <= max);
}

/** A surrogate with no partner: half of a character. */
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

/**
 * The words a notice shows: the annotation's text, its mentions read as "@name", cut to the most a notice carries
 * between characters.
 * @param text - The annotation's text, mentions written as markdown.
 * @returns The excerpt.
 * @throws {never} Never.
 */
export function annotationNoticeExcerpt(text: string): string {
  return [...mentionPlainText(text).trim()].slice(0, ANNOTATION_NOTICE_EXCERPT_MAX).join("");
}

/** Where in a Space an annotation lives, one shape per kind of annotation. */
export const annotationTargetSchema = z.discriminatedUnion("surface", [
  z.object({ surface: z.literal("document"), threadId: z.string().min(1).max(200) }),
  z.object({ surface: z.literal("canvas-sticky"), nodeId: z.string().min(1).max(200) }),
  z.object({ surface: z.literal("canvas-media"), nodeId: z.string().min(1).max(200), threadId: z.string().min(1).max(200) }),
]);

export type AnnotationTarget = z.infer<typeof annotationTargetSchema>;

/** The Space an annotation is in, as the page knew it when writing. */
export const annotationSpaceSchema = z.object({
  id: z.string().uuid(),
  name: wholeText(200),
  type: z.string().min(1).max(40),
});

/** What the page asks for after writing an annotation. */
export const annotationNoticeRequestSchema = z.object({
  mentions: z.array(z.string().uuid()),
  replies: z.array(z.string().uuid()),
  space: annotationSpaceSchema,
  target: annotationTargetSchema,
  excerpt: wholeText(ANNOTATION_NOTICE_EXCERPT_MAX),
});

export type AnnotationNoticeRequest = z.infer<typeof annotationNoticeRequestSchema>;

/** The payload an annotation notice stores. */
export const annotationNoticePayloadSchema = annotationNoticeRequestSchema
  .pick({ space: true, target: true, excerpt: true })
  .extend({ fromUserId: z.string().uuid() });

export type AnnotationNoticePayload = z.infer<typeof annotationNoticePayloadSchema>;
