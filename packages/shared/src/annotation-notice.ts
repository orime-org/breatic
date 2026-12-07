// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The notices an annotation write asks for (inner#2342): the request the page sends after writing, and the place in a
 * Space a notice opens. The page posts it; the server validates it and stores `space`, `target` and `excerpt` in the
 * notice's payload; the bell reads them back to open the annotation.
 */
import { z } from "zod";

/** The longest excerpt a notice carries. */
export const ANNOTATION_NOTICE_EXCERPT_MAX = 140;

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
  name: z.string().max(200),
  type: z.string().min(1).max(40),
});

/** What the page asks for after writing an annotation. */
export const annotationNoticeRequestSchema = z.object({
  mentions: z.array(z.string().uuid()),
  replies: z.array(z.string().uuid()),
  space: annotationSpaceSchema,
  target: annotationTargetSchema,
  excerpt: z.string().max(ANNOTATION_NOTICE_EXCERPT_MAX),
});

export type AnnotationNoticeRequest = z.infer<typeof annotationNoticeRequestSchema>;

/** The payload an annotation notice stores. */
export const annotationNoticePayloadSchema = annotationNoticeRequestSchema
  .pick({ space: true, target: true, excerpt: true })
  .extend({ fromUserId: z.string().uuid() });

export type AnnotationNoticePayload = z.infer<typeof annotationNoticePayloadSchema>;
