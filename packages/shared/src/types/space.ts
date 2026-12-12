// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Space — Yjs-resident sub-region of a project (v10 §5.3.1).
 *
 * Spaces have NO PG table. Their entries live in the project's Yjs
 * `meta` doc (`project-{pid}/meta`) under `Y.Map('spaces')`. The
 * `yjs_documents` table only persists Yjs binary blobs — both for
 * the meta doc itself and for each Space's content doc (e.g.
 * `project-{pid}/canvas-{spaceId}`).
 *
 * `tasks.space_id` (PG) references a Space by id but does NOT have
 * an FK constraint — Spaces are not in PG, so there is no FK target.
 * It's a plain UUID string for round-tripping through the BullMQ
 * payload + worker handler.
 */

/**
 * Space kinds.
 *
 * Every kind carries its own collaborative content document: the Canvas, the
 * Document body, the 3D scene, the Timeline and, for a Motion Space
 * (`web_animation`), its annotation threads.
 */
import { z } from "zod";

/**
 * Zod schema mirror of {@link SpaceType}. Used by cross-process RPC
 * payloads (e.g. `space-rpc.ts`) for runtime validation.
 */
export const SpaceTypeSchema = z.enum(["canvas", "document", "timeline", "3d", "web_animation"]);

export type SpaceType = z.infer<typeof SpaceTypeSchema>;

/** The catalog key of each Space type's name, as the create-Space picker shows it. */
const SPACE_TYPE_NAME_KEY: Readonly<Record<SpaceType, string>> = {
  canvas: "spaces.kind.canvas",
  document: "spaces.kind.document",
  timeline: "spaces.kind.timeline",
  "3d": "spaces.kind.threeD",
  web_animation: "spaces.kind.webAnimation",
};

/**
 * The catalog key of a Space type's name: the name a new Space of that type
 * is given, in its creator's interface language (inner#2384).
 * @param type - The Space type.
 * @returns The catalog key.
 */
export function spaceTypeNameKey(type: SpaceType): string {
  return SPACE_TYPE_NAME_KEY[type];
}

/**
 * Whether a Space of this type has content the Agent can read. A Timeline's,
 * a 3D Space's or a Motion Space's cannot: only its name and type are known.
 * @param type - The Space's type.
 * @returns True when its content is read.
 * @throws {never} Never.
 */
export function spaceContentReadable(type: SpaceType): boolean {
  return type === "canvas" || type === "document";
}

/**
 * One entry in `meta.spaces` (the canonical Space record).
 *
 * Persisted exclusively in Yjs; surfaced here as a TypeScript type
 * for cross-process payloads (Redis control-plane events) and
 * frontend hooks that read the meta Y.Map.
 */
export interface Space {
  id: string;
  type: SpaceType;
  name: string;
  /** Display order in the tab bar (smaller = leftmost). */
  order: number;
  /**
   * Tab lock — UX guard against accidental deletion. NOT a security
   * mechanism (writes are gated by `requireRole` / Hocuspocus
   * readOnly, not by this flag).
   */
  locked: boolean;
  /** Epoch ms. */
  createdAt: number;
}
