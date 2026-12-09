// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Project-level role types (v10 §7.2.1).
 *
 * Four roles on one ladder, each holding every right of the one below.
 * `owner` is the unique top role per project (enforced by a partial unique
 * index on `project_members`). `editor` changes content. `commenter` reads
 * everything and writes annotations and comments only (inner#2291).
 * `viewer` reads.
 *
 * `admin` is gone — v6 simplification. Don't reintroduce.
 */

/** Four project-level roles. */
export type ProjectRole = "owner" | "editor" | "commenter" | "viewer";

/**
 * Numeric rank for >= comparisons. Higher = more privileged.
 *
 * Compare through {@link hasRoleAtLeast}, which refuses a role string this
 * table does not know.
 */
export const ROLE_RANK: Record<ProjectRole, number> = {
  viewer: 1,
  commenter: 2,
  editor: 3,
  owner: 4,
};

/**
 * Whether `role` is a known role ranked at or above `min`.
 *
 * A stored role string that is not on the ladder is refused: `undefined < n`
 * is false in JavaScript, so a bare `ROLE_RANK[role] < ROLE_RANK[min]` check
 * would let it through.
 *
 * @param role - The member's role as stored; any string.
 * @param min - The lowest role allowed.
 * @returns True only when `role` is on the ladder and at or above `min`.
 */
export function hasRoleAtLeast(role: string | null | undefined, min: ProjectRole): boolean {
  if (role === null || role === undefined || !Object.hasOwn(ROLE_RANK, role)) return false;
  return ROLE_RANK[role as ProjectRole] >= ROLE_RANK[min];
}

/**
 * Whether `role` may change a Project's content (Editor and Owner).
 *
 * @param role - The member's role.
 * @returns True for editor and owner.
 */
export function canEditContent(role: string | null | undefined): boolean {
  return hasRoleAtLeast(role, "editor");
}

/**
 * Whether `role` may write annotations and comments (Commenter and above).
 *
 * @param role - The member's role.
 * @returns True for commenter, editor and owner.
 */
export function canComment(role: string | null | undefined): boolean {
  return hasRoleAtLeast(role, "commenter");
}

/**
 * Whether `role` is a member below the owner: who may leave a Project and who
 * may receive it.
 * @param role - The member's role as stored; any string.
 * @returns True for viewer, commenter and editor.
 */
export function isCollaboratorRole(role: string | null | undefined): boolean {
  return hasRoleAtLeast(role, "viewer") && role !== "owner";
}

/**
 * Whether `role` may ask the owner for editor access (Viewer and Commenter).
 * @param role - The member's role as stored; any string.
 * @returns True for viewer and commenter.
 */
export function canRequestEditorAccess(role: string | null | undefined): boolean {
  return hasRoleAtLeast(role, "viewer") && !canEditContent(role);
}

/**
 * One row of the `project_members` table — who has what role on a
 * given project.
 *
 * `addedBy` is `null` for the owner row written at project-creation
 * time (the creator has no inviter).
 */
export interface ProjectMember {
  projectId: string;
  userId: string;
  role: ProjectRole;
  addedBy: string | null;
  addedAt: Date;
  deletedAt: Date | null;
}
