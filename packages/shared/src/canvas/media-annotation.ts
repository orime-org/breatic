// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Review annotations on canvas image, video and audio nodes (inner#2222). Each node keeps its
 * threads in its own data under {@link MEDIA_ANNOTATION_THREADS_KEY}, in the BlockNote thread
 * shape Document comments and Motion annotations use; a thread's metadata carries where it points.
 * The canvas seeds the map when it creates a node, and collab adds it to nodes saved before.
 *
 * An anchor records the picture it was written on (`media`, the node's `content` then), so a node
 * that changes picture shows that picture's threads and a picture restored from history brings its
 * threads back. Positions are shares of the picture, as the markup drawings' are.
 */

import { z } from "zod";

/** The key of a media node's thread map in its data. */
export const MEDIA_ANNOTATION_THREADS_KEY = "annotationThreads";

/** The node kinds that take annotations. */
export const MEDIA_ANNOTATION_NODE_TYPES = ["image", "video", "audio"] as const;

/** A node kind that takes annotations. */
export type MediaAnnotationNodeType = (typeof MEDIA_ANNOTATION_NODE_TYPES)[number];

/**
 * Whether a node kind takes annotations.
 * @param type - The node's kind.
 * @returns True for image, video and audio.
 * @throws {never} Never.
 */
export function isMediaAnnotationNodeType(type: string): type is MediaAnnotationNodeType {
  return (MEDIA_ANNOTATION_NODE_TYPES as readonly string[]).includes(type);
}

const share = z.number().finite();
const common = { id: z.string().min(1), color: z.string().min(1), size: z.number().finite().positive() };

/** One drawn object, positions as shares of the picture. */
export const MarkObjectSchema = z.discriminatedUnion("kind", [
  z.object({ ...common, kind: z.enum(["arrow", "line"]), x1: share, y1: share, x2: share, y2: share }).strict(),
  z.object({ ...common, kind: z.enum(["rect", "ellipse"]), x: share, y: share, w: share, h: share }).strict(),
  z.object({ ...common, kind: z.literal("pen"), points: z.array(z.tuple([share, share])) }).strict(),
  z.object({ ...common, kind: z.literal("text"), x: share, y: share, text: z.string() }).strict(),
]);

/** One drawn object. */
export type MarkObject = z.infer<typeof MarkObjectSchema>;

const seconds = z.number().finite().min(0);

/** Where a media annotation points. */
export const MediaAnnotationAnchorSchema = z
  .object({
    /** The node's `content` when the thread was written. */
    media: z.string().min(1),
    /** A point (`start === end`) or a range, in seconds; null for the whole media. */
    time: z.object({ start: seconds, end: seconds }).strict().refine((t) => t.start <= t.end).nullable(),
    /** On video, the frame the pin and drawings belong to, in seconds. */
    frame: seconds.nullable(),
    pin: z.object({ x: z.number().min(0).max(1), y: z.number().min(0).max(1) }).strict().nullable(),
    marks: z.array(MarkObjectSchema),
  })
  .strict();

/** A media annotation's anchor. */
export type MediaAnnotationAnchor = z.infer<typeof MediaAnnotationAnchorSchema>;

/**
 * Whether an anchor holds only what its node kind can: an image has no time, audio has no
 * picture, and on video a pin or drawing belongs to exactly one frame.
 * @param anchor - The anchor.
 * @param kind - The node's kind.
 * @returns True when the kind can hold it.
 * @throws {never} Never.
 */
function fitsKind(anchor: MediaAnnotationAnchor, kind: MediaAnnotationNodeType): boolean {
  const onPicture = anchor.pin !== null || anchor.marks.length > 0;
  switch (kind) {
    case "image":
      return anchor.time === null && anchor.frame === null;
    case "audio":
      return !onPicture && anchor.frame === null;
    case "video":
      return onPicture === (anchor.frame !== null);
  }
}

/**
 * Read the anchor out of a thread's metadata.
 * @param metadata - The thread's metadata, as stored.
 * @param kind - The kind of node the thread is on.
 * @returns The anchor, or null when there is no valid one for that kind.
 * @throws {never} Never.
 */
export function readMediaAnnotationAnchor(metadata: unknown, kind: MediaAnnotationNodeType): MediaAnnotationAnchor | null {
  if (typeof metadata !== "object" || metadata === null) return null;
  const parsed = MediaAnnotationAnchorSchema.safeParse((metadata as Record<string, unknown>).mediaAnchor);
  return parsed.success && fitsKind(parsed.data, kind) ? parsed.data : null;
}
