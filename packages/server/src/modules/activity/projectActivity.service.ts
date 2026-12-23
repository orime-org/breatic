// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Server-side helpers for the project activity feed (ADR 2026-07-04
 * project-activity-feed).
 *
 * Writing goes through {@link recordProjectActivity}: append the PG row
 * via the core repo, then announce it on the control plane so collab
 * relays the live `activity:new` signal to connected members.
 * Best-effort by design - the business mutation the activity describes
 * has already committed, so a failed audit row logs instead of
 * propagating.
 *
 * Reading goes through {@link listProjectActivities}: keyset pagination
 * over (created_at DESC, id DESC) with an opaque cursor.
 */

import {
  createLogger,
  projectActivitiesRepo,
  encodeActivityCursor,
  decodeActivityCursor,
  type NewProjectActivity,
} from "@breatic/core";
import { appendProjectActivity, assetService, materialFacts } from "@breatic/domain";
import type { ProjectActivityEntry, ProjectActivityPage } from "@breatic/shared";
import { getActivityFeedPageLimits } from "@server/config/limits.js";

const logger = createLogger("project-activity");

/**
 * Append one activity row + announce it to the collab control plane.
 * Never throws: the described mutation is already committed, so an
 * audit failure is logged for repair instead of failing the caller.
 * @param activity - The activity row to append.
 * @returns Nothing.
 */
export async function recordProjectActivity(
  activity: NewProjectActivity,
): Promise<void> {
  const appended = await appendProjectActivity(activity);
  if (!appended.ok) {
    logger.error(
      {
        err: appended.err,
        projectId: activity.projectId,
        activityType: activity.type,
      },
      "activity_record_failed",
    );
  }
}

/**
 * One keyset page of a project's activity feed, newest first.
 * @param projectId - Project whose feed to read.
 * @param rawCursor - Opaque cursor from the previous page, if any.
 * @param rawLimit - Requested page size; clamped to [1, 100], default 50.
 * @param opts - Optional narrowing.
 * @param opts.spaceIds - Keep to these Spaces' entries.
 * @returns The page items + the next opaque cursor (null at the end).
 */
export async function listProjectActivities(
  projectId: string,
  rawCursor: string | undefined,
  rawLimit: number | undefined,
  opts: { spaceIds?: readonly string[] } = {},
): Promise<ProjectActivityPage> {
  const pageLimits = getActivityFeedPageLimits();
  const limit = Math.min(
    Math.max(rawLimit ?? pageLimits.default, 1),
    pageLimits.max,
  );
  // Malformed cursors decode to null = first page (they arrive from
  // the network; a garbage cursor must not 500 the feed).
  const cursor = rawCursor ? decodeActivityCursor(rawCursor) : null;
  // One row past the page says whether another page exists, so a feed that
  // ends exactly at a page boundary gives no cursor to an empty page.
  const rows = await projectActivitiesRepo.listByProject(projectId, cursor, limit + 1, opts);
  const page = rows.slice(0, limit);
  const last = page[page.length - 1];
  const nextCursor =
    rows.length > limit && last
      ? encodeActivityCursor(last.cursorAt, last.entry.id)
      : null;
  return { items: await withCovers(projectId, page.map((row) => row.entry)), nextCursor };
}

/**
 * Give each video entry without a cover the one the ledger holds now: an entry
 * is written once, when its file lands, and the cover may be made after it
 * (inner#2379).
 * @param projectId - The Project the entries belong to.
 * @param entries - The entries of one page.
 * @returns The entries, in order.
 * @throws {unknown} When the Project is gone or the ledger cannot be read.
 */
async function withCovers(projectId: string, entries: readonly ProjectActivityEntry[]): Promise<ProjectActivityEntry[]> {
  /**
   * The video an entry shows without a cover.
   * @param entry - The entry.
   * @returns Its address, or undefined when it needs none.
   */
  const bareVideo = (entry: ProjectActivityEntry): string | undefined => {
    const { payload } = entry;
    return payload.kind === "video" && typeof payload.fileUrl === "string" && payload.thumbnailUrl === undefined ? payload.fileUrl : undefined;
  };
  const bare = entries.map(bareVideo).filter((url) => url !== undefined);
  if (bare.length === 0) return [...entries];
  const ledger = await materialFacts(await assetService.resolveOwnerStudioId(projectId), bare);
  return entries.map((entry) => {
    const facts = ledger.get(bareVideo(entry) ?? "") ?? "missing";
    const thumbnailUrl = facts === "missing" ? null : facts.media.coverUrl;
    return thumbnailUrl === null ? entry : { ...entry, payload: { ...entry.payload, thumbnailUrl } };
  });
}

/**
 * How many entries a project's activity feed holds.
 * @param projectId - Project whose feed to count.
 * @param opts - Optional narrowing.
 * @param opts.spaceIds - Count only these Spaces' entries.
 * @returns The count.
 */
export async function countProjectActivities(projectId: string, opts: { spaceIds?: readonly string[] } = {}): Promise<number> {
  return projectActivitiesRepo.countByProject(projectId, opts);
}
