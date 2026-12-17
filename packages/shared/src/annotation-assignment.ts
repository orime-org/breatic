// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * An annotation assigned to one of the user's built-in Agents (inner#2413).
 *
 * Assigning sends the Agent a message carrying the annotation as an
 * `annotation` chat attachment, and writes two replies into the annotation's
 * thread under the assigner's name: one when the message is sent, one when the
 * turn that answers it ends normally. Each reply's write request carries an
 * assignment mark, and collab records `<messageId>:<kind>` on the annotation
 * itself, never on the reply, so the same reply is never written twice, by any
 * page, at any time.
 */

import { z } from "zod";
import { annotationTargetSchema } from "@shared/annotation-notice.js";
import { MediaAnnotationAnchorSchema } from "@shared/canvas/media-annotation.js";

/** Longest message id a mark carries; chat message ids are uuids. */
const MESSAGE_ID_MAX = 128;

/** Which of the two replies an assignment writes. */
export const AssignmentReplyKindSchema = z.enum(["assigned", "finished"]);
export type AssignmentReplyKind = z.infer<typeof AssignmentReplyKindSchema>;

/** The mark an assignment reply carries: the chat message that assigned it, and which reply this is. */
export const AssignmentMarkSchema = z
  .object({ messageId: z.string().min(1).max(MESSAGE_ID_MAX), kind: AssignmentReplyKindSchema })
  .strict();
export type AssignmentMark = z.infer<typeof AssignmentMarkSchema>;

/** Where collab keeps the record of the replies already written, on a sticky's data and a thread's metadata. */
export const AGENT_REPLIES_KEY = "agentReplies";

/**
 * The key one assignment reply is recorded under.
 * @param mark - The reply's mark.
 * @returns `<messageId>:<kind>`.
 */
export function assignmentRecordKey(mark: AssignmentMark): string {
  return `${mark.messageId}:${mark.kind}`;
}

/**
 * The replies an annotation's record holds, as {@link assignmentRecordKey} names them.
 * @param value - What is kept under {@link AGENT_REPLIES_KEY}, on a sticky's data or in a thread's metadata.
 * @returns The keys; none when nothing was recorded.
 */
export function assignmentRecord(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((key): key is string => typeof key === "string") : [];
}

/** One comment of an assigned annotation, as the Agent is shown it: who wrote it, its text (mentions as "@name"), when (ISO). */
const AnnotationChipCommentSchema = z.object({
  author: z.string(),
  text: z.string(),
  at: z.string(),
});

/**
 * The snapshot an `annotation` attachment carries: the Space, where the
 * annotation is in it, what it quotes, its comments, whether its thread is
 * resolved (a sticky has none), and whether it came from an assignment.
 */
export const annotationChipSnapshotSchema = z.object({
  spaceId: z.string().min(1).max(64),
  spaceName: z.string(),
  target: annotationTargetSchema,
  assigned: z.boolean(),
  quote: z.string().optional(),
  /** Where a media annotation points: its time, frame, pin and drawings, as the node keeps them. */
  anchor: MediaAnnotationAnchorSchema.omit({ media: true }).optional(),
  comments: z.array(AnnotationChipCommentSchema),
  resolved: z.boolean().optional(),
});
export type AnnotationChipSnapshot = z.infer<typeof annotationChipSnapshotSchema>;
