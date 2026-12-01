// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import type { RecentFeedItem } from '@web/data/api/studios';
import type { RecentItem } from '@web/pages/studio/recent/recent-types';

/**
 * Map a `GET /studios/recent` wire row to the Recent landing's view model.
 *
 * The wire contract (`RecentFeedItem`, derived from shared) lists projects, and
 * the card URL is `/project/{slug}-{id}`. Keeps the wire→view derivation in one place (the
 * same split as the canvas `node-view`), so `RecentCard` consumes only the view
 * shape and never the raw wire row.
 * @param item - one recent-feed row from the server.
 * @returns the view-model recent item for `RecentCard`.
 */
export function toRecentItemView(item: RecentFeedItem): RecentItem {
  return {
    id: item.projectId,
    slug: item.slug,
    name: item.name,
    thumbnailUrl: item.thumbnailUrl,
    lastOpenedAt: item.lastOpenedAt,
    studioId: item.studioId,
    studioName: item.studioName,
    myRole: item.myRole,
  };
}
