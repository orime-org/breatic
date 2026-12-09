// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Who may rewrite or remove one annotation or reply.
 *
 * Editing follows authorship alone — an owner cannot rewrite what someone else
 * said, because a reply further down was written against those words. Deleting
 * follows either: your own, or an owner clearing the board. Pages use it to
 * decide which controls render; collab enforces the same answer on every
 * annotation write (inner#2291), so both sides read this one rule.
 */

import { canComment, type ProjectRole } from "@shared/types/role.js";

/** What this person may do to one annotation or one reply. */
export interface AnnotationRights {
  /** May rewrite this particular body. */
  canEdit: boolean;
  /** May remove this particular annotation or reply. */
  canDelete: boolean;
}

/** Who is asking about which annotation. */
export interface RightsInput {
  /** This person's role on the project. */
  role: ProjectRole;
  /** This person's user id, absent until the project query answers. */
  viewerId: string | undefined;
  /** The `createdBy` on the annotation or reply being judged. */
  authorId: string;
}

/**
 * The rights one person has over one annotation or reply.
 * @param input - Who is asking about what.
 * @param input.role - Their role on the project.
 * @param input.viewerId - Their user id.
 * @param input.authorId - Who wrote it.
 * @returns What they may do.
 */
export function annotationRights({ role, viewerId, authorId }: RightsInput): AnnotationRights {
  const mayWrite = canComment(role);
  // An empty id on either side means "unknown", and unknown never matches:
  // two anonymous sides are not the same person.
  const isAuthor = viewerId !== undefined && viewerId.length > 0 && viewerId === authorId;
  return {
    canEdit: mayWrite && isAuthor,
    canDelete: mayWrite && (isAuthor || role === "owner"),
  };
}
