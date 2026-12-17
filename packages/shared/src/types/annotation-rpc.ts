// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Annotation write requests (inner#2291).
 *
 * Every role's annotation and comment writes reach collab as a stateless
 * request on the Space document's own connection, so a Commenter, whose
 * connection is read-only, can write them and nothing else. Collab checks
 * the caller and writes the Space document itself. The envelope is the one
 * Space RPCs use: `{ id, type, payload }` answered by `{ id, ok, result? }`.
 */

import { z } from "zod";
import { MENTION_USER_ID, mentionPlainText, mentionTextFromBody } from "@shared/annotation-mention.js";
import { MediaAnnotationAnchorSchema } from "@shared/canvas/media-annotation.js";
import { WebAnimationAnchorSchema } from "@shared/timeline/web-animation-anchor.js";
import { SpaceRpcErrorCodeSchema } from "@shared/types/space-rpc.js";
import { STUDIO_NAME_MAX_CHARS } from "@shared/schemas/api.js";
import { AssignmentMarkSchema } from "@shared/annotation-assignment.js";

/**
 * How much one person may write on one note or comment, in characters, a
 * mention counting as its "@name" (user 2026-09-16). Every annotation write
 * box takes it as `maxLength`, and collab refuses a longer body.
 */
export const NOTE_MAX_CHARS = 300;

const IdSchema = z.string().min(1).max(200);
const SpaceIdSchema = z.string().min(1).max(64);

/**
 * Whether a typed text fits one note: not blank, at most `NOTE_MAX_CHARS`.
 * @param text - The text, mentions as markdown.
 * @returns True when it fits.
 */
function fitsNote(text: string): boolean {
  const plain = mentionPlainText(text);
  return plain.trim().length > 0 && plain.length <= NOTE_MAX_CHARS;
}

/** A sticky's body: the write box's text, mentions as markdown. */
const StickyBodySchema = z.string().max(NOTE_MAX_CHARS * 20).refine(fitsNote);

/** One run of a comment's words: plain text, or a mention, as `bodyFromMentionText` writes them. */
const CommentRunSchema = z.union([
  z.object({ type: z.literal("text"), text: z.string(), styles: z.object({}).strict() }).strict(),
  z.object({
    type: z.literal("mention"),
    props: z.object({ userId: z.string().regex(MENTION_USER_ID), name: z.string().max(STUDIO_NAME_MAX_CHARS) }).strict(),
  }).strict(),
]);

/**
 * A thread comment's body: exactly the paragraphs of text and mentions the write box and an Agent landing produce
 * (`bodyFromMentionText`), so nothing a note does not show can be stored in it. Its length is bounded by the
 * write box and, on the server, by the document size gate: an Agent's comment was never held to `NOTE_MAX_CHARS`
 * (inner#2291 design 4.3).
 */
const CommentBodySchema = z
  .array(z.object({ type: z.literal("paragraph"), content: z.array(CommentRunSchema) }).strict())
  .refine((body) => mentionPlainText(mentionTextFromBody(body)).trim().length > 0);

/** One run of words to mark: two `Y.encodeRelativePosition` results, base64. */
const SegmentSchema = z
  .object({ start: z.string().min(1).max(1024), end: z.string().min(1).max(1024) })
  .strict();

const DocumentTargetSchema = z.object({ surface: z.literal("document") }).strict();
const DocumentCreateTargetSchema = z
  .object({ surface: z.literal("document"), segments: z.array(SegmentSchema).min(1).optional() })
  .strict();
const MediaTargetSchema = z.object({ surface: z.literal("canvas-media"), nodeId: IdSchema }).strict();
const MotionTargetSchema = z.object({ surface: z.literal("motion") }).strict();

/** Where a thread lives, for every thread request but a create. */
export const AnnotationThreadTargetSchema = z.discriminatedUnion("surface", [
  DocumentTargetSchema,
  MediaTargetSchema,
  MotionTargetSchema,
]);
export type AnnotationThreadTarget = z.infer<typeof AnnotationThreadTargetSchema>;

const threadOp = { spaceId: SpaceIdSchema, target: AnnotationThreadTargetSchema, threadId: IdSchema };

/** A new document thread: on words (`segments`) or on a whole media block (`mediaBlockId`). */
const DocumentThreadCreateSchema = z
  .object({
    spaceId: SpaceIdSchema,
    target: DocumentCreateTargetSchema,
    body: CommentBodySchema,
    threadMetadata: z
      .object({ mediaBlockId: IdSchema.optional(), proposalId: IdSchema.optional() })
      .strict()
      .optional(),
    commentMetadata: z.object({ fromAgent: z.literal(true) }).strict().optional(),
  })
  .strict()
  .refine((p) => (p.target.segments !== undefined) !== (p.threadMetadata?.mediaBlockId !== undefined), {
    message: "A document thread is on words or on a media block",
  })
  .refine((p) => p.commentMetadata === undefined || p.threadMetadata?.proposalId !== undefined, {
    message: "Only an Agent-landed thread marks its comment",
  });

const MediaThreadCreateSchema = z
  .object({
    spaceId: SpaceIdSchema,
    target: MediaTargetSchema,
    body: CommentBodySchema,
    threadMetadata: z.object({ mediaAnchor: MediaAnnotationAnchorSchema }).strict(),
  })
  .strict();

const MotionThreadCreateSchema = z
  .object({
    spaceId: SpaceIdSchema,
    target: MotionTargetSchema,
    body: CommentBodySchema,
    threadMetadata: z.object({ webAnimationAnchor: WebAnimationAnchorSchema }).strict(),
  })
  .strict();

/** A new thread on any of the three thread surfaces. */
export const AnnotationThreadCreatePayloadSchema = z.union([
  DocumentThreadCreateSchema,
  MediaThreadCreateSchema,
  MotionThreadCreateSchema,
]);
export type AnnotationThreadCreatePayload = z.infer<typeof AnnotationThreadCreatePayloadSchema>;

const envelope = { id: IdSchema.max(64) };

export const AnnotationRpcRequestSchema = z.discriminatedUnion("type", [
  z.object({
    ...envelope,
    type: z.literal("annotation:sticky:create"),
    payload: z
      .object({
        spaceId: SpaceIdSchema,
        // The page names it in its creator's interface language, as every default name (inner#2384).
        name: z.string().trim().min(1).max(STUDIO_NAME_MAX_CHARS),
        position: z.object({ x: z.number().finite(), y: z.number().finite() }).strict(),
        body: StickyBodySchema,
      })
      .strict(),
  }),
  z.object({
    ...envelope,
    type: z.literal("annotation:sticky:reply"),
    payload: z
      .object({ spaceId: SpaceIdSchema, nodeId: IdSchema, body: StickyBodySchema, assignment: AssignmentMarkSchema.optional() })
      .strict(),
  }),
  z.object({
    ...envelope,
    type: z.literal("annotation:sticky:edit"),
    payload: z
      .object({ spaceId: SpaceIdSchema, nodeId: IdSchema, replyId: IdSchema.optional(), body: StickyBodySchema })
      .strict(),
  }),
  z.object({
    ...envelope,
    type: z.literal("annotation:sticky:delete"),
    payload: z.object({ spaceId: SpaceIdSchema, nodeId: IdSchema, replyId: IdSchema.optional() }).strict(),
  }),
  z.object({ ...envelope, type: z.literal("annotation:thread:create"), payload: AnnotationThreadCreatePayloadSchema }),
  z.object({
    ...envelope,
    type: z.literal("annotation:comment:add"),
    payload: z.object({ ...threadOp, body: CommentBodySchema, assignment: AssignmentMarkSchema.optional() }).strict(),
  }),
  z.object({
    ...envelope,
    type: z.literal("annotation:comment:update"),
    payload: z.object({ ...threadOp, commentId: IdSchema, body: CommentBodySchema }).strict(),
  }),
  z.object({
    ...envelope,
    type: z.literal("annotation:comment:delete"),
    payload: z.object({ ...threadOp, commentId: IdSchema }).strict(),
  }),
  z.object({ ...envelope, type: z.literal("annotation:thread:resolve"), payload: z.object(threadOp).strict() }),
  z.object({ ...envelope, type: z.literal("annotation:thread:unresolve"), payload: z.object(threadOp).strict() }),
  z.object({ ...envelope, type: z.literal("annotation:thread:delete"), payload: z.object(threadOp).strict() }),
]);
export type AnnotationRpcRequest = z.infer<typeof AnnotationRpcRequestSchema>;

/** Every request type, for routing stateless messages by their `type` prefix. */
export const ANNOTATION_RPC_PREFIX = "annotation:";

/**
 * Why collab did not write: a refusal (the Space RPC codes), or `IN_PROGRESS` for a repeat of a request id it is
 * still running (inner#2291 design 4.7), which is no answer yet, as the server's run-once marks its 409.
 */
export const AnnotationRpcErrorCodeSchema = z.enum([...SpaceRpcErrorCodeSchema.options, "IN_PROGRESS"]);
export type AnnotationRpcErrorCode = z.infer<typeof AnnotationRpcErrorCodeSchema>;

export const AnnotationRpcResponseSchema = z.discriminatedUnion("ok", [
  z.object({
    id: z.string().min(1).max(64),
    ok: z.literal(true),
    /** A sticky create answers with the node collab made, a thread create with its thread, an assignment reply already on its annotation with that. */
    result: z
      .union([
        z.object({ nodeId: z.string() }).strict(),
        z.object({ threadId: z.string() }).strict(),
        z.object({ alreadyWritten: z.literal(true) }).strict(),
      ])
      .optional(),
  }),
  z.object({
    id: z.string().min(1).max(64),
    ok: z.literal(false),
    // `reason` names a refusal the page acts on, such as a request shape from an older release (inner#2384).
    error: z.object({ code: AnnotationRpcErrorCodeSchema, message: z.string(), reason: z.string().optional() }),
  }),
]);
export type AnnotationRpcResponse = z.infer<typeof AnnotationRpcResponseSchema>;
