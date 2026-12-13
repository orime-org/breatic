// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import type { ProjectRole } from '@breatic/shared';
/** The caller's role on a recent item (studio redesign role names). */
export type RecentItemRole = ProjectRole;

/**
 * A project the user recently opened, aggregated across all
 * studios for the cross-studio "Recent" landing (`/studio`). Because the
 * landing spans studios, each item carries its source studio so the card
 * can label provenance (spec §2.1).
 */
export interface RecentItem {
  /** Stable UUID primary key (URL design: project uses UUID). */
  id: string;
  /** Hand-written english url slug (not unique; uuid disambiguates). */
  slug: string;
  /** Display name (may be non-latin; may repeat). */
  name: string;
  thumbnailUrl: string | null;
  /** ISO-8601 timestamp this user last opened the item (per-user, spec §2.1). */
  lastOpenedAt: string;
  studioId: string;
  /** Source studio display name, shown as the card provenance label. */
  studioName: string;
  myRole: RecentItemRole;
}
