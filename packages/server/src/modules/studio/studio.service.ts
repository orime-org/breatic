// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Studio service — personal studio lifecycle.
 *
 * Every user gets exactly one personal studio, created in the second
 * registration step (`POST /auth/setup-studio`): the user picks a slug,
 * and the studio is written with `slug = name = the chosen slug`,
 * `type = 'personal'`. The studio row + the creator's `admin`
 * `studio_members` row are written atomically (mirrors project + owner).
 *
 * A user's display name lives on their personal studio's `name` (the
 * `users` table no longer carries a `username` — email-registration
 * rewrite, 2026-06-06).
 *
 * Stays in `@server` for slice 1; the move to `@breatic/domain` (so the
 * worker can use it for billing_source) is deferred — just-in-time, when
 * a second consumer actually needs it.
 */

import { studioRepo } from "@breatic/domain";
import * as studioInvitationsRepo from "@server/modules/studio/studioInvitations.repo.js";
import { isUniqueViolation } from "@server/utils/pg-error.js";
import { db, ConflictError, NotFoundError, lockLimitsForUser, env } from "@breatic/core";
import {
  studioMembersRepo,
  studioAuthService,
  creditLotService,
} from "@breatic/domain";
import { getTrialGrantCredits } from "@server/config/credits.js";
import { sendCreditArrivalMail } from "@server/modules/credit/credit-arrival-mail.js";
import {
  t,
  serializeCreditMicro,
  SLUG_REGEX,
  RESERVED_STUDIO_SLUGS,
  STUDIO_SLUG_BOUNDS,
} from "@breatic/shared";
import type {
  Studio,
  StudioDetail,
  StudioMembersView,
  StudioSummary,
} from "@breatic/shared";

/**
 * Create the user's personal studio with the slug they chose at
 * onboarding, plus the creator's admin `studio_members` row, atomically.
 *
 * `slug = name = slug` and `type = 'personal'`. The slug's format must
 * already be validated by the caller (route layer via `setupStudioSchema`)
 * and uniqueness pre-checked; this method still wraps the insert so a
 * concurrent duplicate slug (lost the pre-check race) surfaces as a typed
 * `ConflictError` instead of a raw 500. Both the global-unique slug index
 * (`studios_slug_idx`) and the one-personal-per-user index
 * (`studios_owner_personal_idx`) back the conflict.
 * @param userId - The authenticated user's UUID (becomes the studio creator + admin)
 * @param slug - The validated, lowercased URL handle the user chose
 * @returns The freshly created personal studio
 * @throws {ConflictError} if the slug is already taken, or the user
 *   already has a personal studio (unique-index violation)
 */
export async function createPersonalStudio(
  userId: string,
  slug: string,
): Promise<Studio> {
  let created: { studio: Studio; trial: Awaited<ReturnType<typeof creditLotService.grantTrialCredits>> };
  try {
    created = await db.transaction(async (tx) => {
      const studio = await studioRepo.createPersonalStudio(userId, slug, slug, tx);
      await studioMembersRepo.insertAdmin(studio.id, userId, tx);
      // In the same transaction, so a grant cannot commit alongside a studio
      // that did not. How many to give is read here because the file it comes
      // from is this package's to read; whether to give any at all is the
      // grant's own question, and it answers silently.
      //
      // The read itself is behind the same flag the grant checks, because an
      // argument is evaluated before the call that discards it: a deployment
      // that charges nobody has no `config/credits.yaml` to open, and reading
      // it anyway would fail registration over a figure about to be thrown
      // away.
      const trial = await creditLotService.grantTrialCredits(
        {
          userId,
          studioId: studio.id,
          credits: env.CHARGING_ENABLED ? getTrialGrantCredits() : 0,
        },
        tx,
      );
      return { studio, trial };
    });
  } catch (err) {
    if (isUniqueViolation(err)) {
      throw new ConflictError(t("server.studio.slug_taken"));
    }
    throw err;
  }
  if (created.trial !== null) {
    await sendCreditArrivalMail({
      userId, source: "trial", credits: created.trial.purchasedCredits, repaidCredits: serializeCreditMicro(0n),
      availableCredits: created.trial.purchasedCredits, studioName: created.studio.name,
    });
  }
  return created.studio;
}



/**
 * Create a team studio with the creator as its sole admin, atomically.
 *
 * Unlike a personal studio, how many active team studios a user may administer
 * comes from their complete membership reading: configured or negotiated
 * limits, with expiry resolved at read time. The studio row +
 * the creator's admin `studio_members` row are written in one transaction
 * (mirrors `createPersonalStudio`); the limit is checked inside the same
 * transaction, on that same handle so the check does not reach for a second
 * pooled connection. Base is zero, so an account on that tier is refused
 * before anything is written.
 *
 * `lockLimitsForUser` takes the account's row for the rest of the
 * transaction, which is what makes the ceiling hold when two requests arrive
 * together: without it both count, both see room, and both insert. That was
 * tolerable while the number was an internal cap of 50; it is not now that it
 * is what somebody paid for. Different accounts lock different rows and never
 * wait on each other.
 *
 * A taken slug (lost the `studios_slug_idx` race) surfaces as a typed
 * `ConflictError` — that one stays a race by design, since global slug
 * uniqueness is the index's job, not this function's.
 * @param userId - The authenticated user's UUID (becomes the studio admin)
 * @param name - The display name (independent of the slug)
 * @param slug - The validated, globally-unique URL handle
 * @returns The freshly created team studio
 * @throws {ConflictError} if the slug is already taken, or the user has
 *   reached the per-user team-studio limit
 */
export async function createTeamStudio(
  userId: string,
  name: string,
  slug: string,
): Promise<Studio> {
  try {
    return await db.transaction(async (tx) => {
      const { team_studios: limit } = await lockLimitsForUser(userId, tx);
      const count = await studioRepo.countTeamStudiosAdministeredBy(userId, tx);
      if (count >= limit) {
        // The number goes INTO the sentence. It used to be written into the
        // catalogs ("the limit of 50 team studios"), which was true while the
        // cap was a constant and became false for every tier the moment it
        // stopped being one.
        throw new ConflictError(
          t("server.studio.team_limit_reached", { limit }),
        );
      }
      const studio = await studioRepo.createTeamStudio(userId, slug, name, tx);
      await studioMembersRepo.insertAdmin(studio.id, userId, tx);
      return studio;
    });
  } catch (err) {
    if (isUniqueViolation(err)) {
      throw new ConflictError(t("server.studio.slug_taken"));
    }
    throw err;
  }
}

/**
 * Check whether a studio slug is available, for the live (debounced)
 * availability indicator in the create and rename forms.
 *
 * A UX helper only — it tells the user early what the write would say. The
 * authoritative guards are the schema (shape, length, reserved words) and the
 * `studios_slug_idx` unique index, so a slug reported available here can still
 * lose a concurrent race and surface as `409` on submit. Checks run in the
 * order the user would hit them, so the reason names the first real problem.
 *
 * `excludeStudioId` is what makes this usable while renaming: a studio's
 * current slug is held by itself, and without the exclusion the form would
 * report the admin's own handle as taken the moment they focus the field.
 * @param slug - The candidate slug to check
 * @param excludeStudioId - The studio being renamed, whose own claim on the
 *   slug does not count as taken; omit when creating
 * @returns `{ available: true }`, or `{ available: false, reason }` with the
 *   first failure (`format` / `length` / `reserved` / `taken`)
 */
export async function checkStudioSlug(
  slug: string,
  excludeStudioId?: string,
): Promise<{
  available: boolean;
  reason?: "format" | "length" | "reserved" | "taken";
}> {
  if (!SLUG_REGEX.test(slug)) {
    return { available: false, reason: "format" };
  }
  if (
    slug.length < STUDIO_SLUG_BOUNDS.min ||
    slug.length > STUDIO_SLUG_BOUNDS.max
  ) {
    return { available: false, reason: "length" };
  }
  if (RESERVED_STUDIO_SLUGS.has(slug)) {
    return { available: false, reason: "reserved" };
  }
  const taken = await studioRepo.isSlugTaken(slug, excludeStudioId);
  return taken ? { available: false, reason: "taken" } : { available: true };
}

/**
 * Apply a settings patch to a studio — display name, slug, and/or bio.
 *
 * The route gates the caller as the studio's admin; this enforces what the
 * gate cannot. Absent fields are left untouched, so the form can send only
 * what changed. An empty-string bio clears it and is stored as `null`, so
 * "no bio" has exactly one representation in the column.
 *
 * Personal studios are editable here, unlike the membership operations that
 * refuse them: a personal studio's name, handle and bio ARE its owner's
 * profile. What a personal studio has no meaningful version of is being
 * transferred, left, or having members — not being renamed.
 *
 * Slug uniqueness is left to the `studios_slug_idx` unique index rather than a
 * pre-check: a pre-check races, the index does not. The violation is mapped to
 * a conflict so a lost race reads the same as a slug that was already taken.
 *
 * Changing the slug frees the old one immediately — no alias, no redirect
 * (rule 7). Every existing link to the old address stops working, which is why
 * a caller is expected to confirm it with the user first. Where that
 * confirmation lives is the frontend's business, not this layer's.
 * @param slug - The studio's CURRENT slug (from the URL)
 * @param patch - The fields to change; at least one must be present
 * @param patch.name - New display name
 * @param patch.slug - New URL handle
 * @param patch.bio - New bio; the empty string clears it
 * @returns The updated studio
 * @throws {NotFoundError} no active studio has that slug
 * @throws {ConflictError} the requested slug is already taken
 */
export async function updateStudio(
  slug: string,
  patch: { name?: string; slug?: string; bio?: string },
): Promise<Studio> {
  const studio = await studioRepo.getBySlug(slug);
  if (!studio) {
    throw new NotFoundError(t("server.error.not_found"));
  }
  try {
    const updated = await studioRepo.updateStudio(studio.id, {
      ...(patch.name !== undefined ? { name: patch.name } : {}),
      ...(patch.slug !== undefined ? { slug: patch.slug } : {}),
      ...(patch.bio !== undefined ? { bio: patch.bio === "" ? null : patch.bio } : {}),
    });
    if (!updated) {
      throw new NotFoundError(t("server.error.not_found"));
    }
    return updated;
  } catch (err) {
    if (isUniqueViolation(err)) {
      throw new ConflictError(t("server.studio.slug_taken"));
    }
    throw err;
  }
}

/**
 * Look up a user's personal studio without creating one.
 *
 * Returns `null` when the user has registered but not yet completed the
 * slug-setup step. Callers that require a studio to exist (project
 * creation, the `/auth/me` onboarding gate) treat `null` as "needs
 * onboarding".
 * @param userId - User UUID
 * @returns The user's personal studio, or `null` if none exists
 */
export async function getPersonalStudio(userId: string): Promise<Studio | null> {
  return studioRepo.getPersonalByCreator(userId);
}

/**
 * Resolve the display `name`, `avatarUrl` and URL `slug` (the `@handle`) of
 * each user's personal studio in one query.
 *
 * Backs the `/users` batch display-info endpoint — name and avatar both live
 * on the personal studio now (pointer model; avatar moved off `users`
 * 2026-07-22, #1808). Users without a personal studio (mid-onboarding) are
 * simply absent from the returned map; callers fall back to the email
 * local-part (and a null avatar).
 * @param userIds - User UUIDs to resolve (deduped + capped by the caller)
 * @returns Map of `userId → { name, avatarUrl, slug }` (missing for users with no studio)
 */
export async function getPersonalStudioIdentitiesByUserIds(
  userIds: string[],
): Promise<Map<string, { name: string; avatarUrl: string | null; slug: string }>> {
  return studioRepo.getPersonalIdentitiesByCreators(userIds);
}

/**
 * Resolve the display `name` + URL `slug` (handle) of each user's personal
 * studio in one query.
 *
 * The bell notification actor-identity source: the slug is the `@handle` shown
 * beside the name and the `/studio/{slug}` link target. Users mid-onboarding
 * (no personal studio) are absent from the map; callers fall back.
 * @param userIds - User UUIDs to resolve (deduped + capped by the caller)
 * @returns Map of `userId → { name, slug }` (missing for users with no studio)
 */
export async function getPersonalStudioProfilesByUserIds(
  userIds: string[],
): Promise<Map<string, { name: string; slug: string }>> {
  return studioRepo.getPersonalProfilesByCreators(userIds);
}

/**
 * Resolve a studio by its URL slug, or `null` if no active studio has it.
 *
 * A thin lookup used by callers that need the studio id behind a slug param
 * without the extra member-count / role joins `getStudioDetail` carries (e.g.
 * `project.service.listByStudioSlug`, which then lists the studio's projects
 * for the viewer).
 * @param slug - The studio's URL handle
 * @returns The studio, or `null` when no active studio has that slug
 */
export async function getStudioBySlug(slug: string): Promise<Studio | null> {
  return studioRepo.getBySlug(slug);
}

/**
 * Resolve one studio's public-facing shell by slug, for the container page.
 *
 * The shell is visible to **any** authenticated user (decision A — a
 * studio's `/studio/{slug}` page is its front door, like a profile page):
 * a non-member gets a `200` with `myStudioRole: null`, NOT a
 * `403`. Private content inside the studio's tabs is gated by role in later
 * slices. `memberCount` is the active member count (a personal studio has
 * 1: its creator/admin).
 * @param slug - The studio's URL handle
 * @param userId - The viewing user's UUID (resolves their role on this studio)
 * @returns The studio detail, with the viewer's role (`null` = non-member)
 * @throws {NotFoundError} when no active studio has that slug
 */
export async function getStudioDetail(
  slug: string,
  userId: string,
): Promise<StudioDetail> {
  const studio = await studioRepo.getBySlug(slug);
  if (!studio) {
    throw new NotFoundError(t("server.error.not_found"));
  }
  const counts = await studioRepo.countMembersByStudioIds([studio.id]);
  const myStudioRole = await studioAuthService.loadStudioRole(userId, studio.id);
  return {
    id: studio.id,
    slug: studio.slug,
    name: studio.name,
    type: studio.type,
    avatarUrl: studio.avatarUrl,
    bio: studio.bio,
    memberCount: counts.get(studio.id) ?? 0,
    myStudioRole,
  };
}

/**
 * List every studio the user is an active member of, for the switcher.
 *
 * The user's personal studio is always returned first; the remaining
 * studios follow in creation order (the repo orders by `created_at`, and
 * `Array.prototype.sort` is stable, so equal-type entries keep that order).
 * `memberCount` is resolved in a single grouped query (no N+1).
 * @param userId - The authenticated user's UUID
 * @returns The user's studios as summaries, personal-first
 */
export async function listUserStudios(
  userId: string,
): Promise<StudioSummary[]> {
  const userStudios = await studioRepo.listByUser(userId);
  if (userStudios.length === 0) return [];
  const counts = await studioRepo.countMembersByStudioIds(
    userStudios.map((s) => s.id),
  );
  const summaries: StudioSummary[] = userStudios.map((s) => ({
    id: s.id,
    slug: s.slug,
    name: s.name,
    type: s.type,
    avatarUrl: s.avatarUrl,
    bio: s.bio,
    memberCount: counts.get(s.id) ?? 0,
    myStudioRole: s.myStudioRole,
  }));
  return summaries.sort((a, b) =>
    a.type === b.type ? 0 : a.type === "personal" ? -1 : 1,
  );
}

/**
 * List a studio's Members-tab view, resolved by slug: the active members plus,
 * for an ADMIN viewer, the in-flight pending invitations.
 *
 * The studio-shell decision A applies — visible to any authenticated user, but
 * only members' tabs call this. Each member's display `name` comes from their
 * personal studio (the `users` table has no username). Pending invitations are
 * returned ONLY to an admin viewer (they carry the invitee's email — not leaked
 * to non-admins); every other viewer gets an empty `pendingInvitations`.
 * @param slug - The studio's URL handle
 * @param viewerUserId - The viewing user (their role gates pending visibility)
 * @returns Active members (oldest-first) + pending invitations (admins only)
 * @throws {NotFoundError} when no active studio has that slug
 */
export async function getStudioMembers(
  slug: string,
  viewerUserId: string,
): Promise<StudioMembersView> {
  const studio = await studioRepo.getBySlug(slug);
  if (!studio) {
    throw new NotFoundError(t("server.error.not_found"));
  }
  const rows = await studioMembersRepo.listByStudio(studio.id);
  const members = rows.map((m) => ({
    userId: m.userId,
    name: m.name,
    email: m.email,
    avatarUrl: m.avatarUrl,
    role: m.role,
    addedAt: m.addedAt.toISOString(),
  }));
  const viewerRole = await studioAuthService.loadStudioRole(
    viewerUserId,
    studio.id,
  );
  const pendingInvitations =
    viewerRole === "admin"
      ? await studioInvitationsRepo.listPendingByStudio(studio.id)
      : [];
  return { members, pendingInvitations };
}
