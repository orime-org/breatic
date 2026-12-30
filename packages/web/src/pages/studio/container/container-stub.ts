// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

// The container view the page starts from: empty, never invented data. The page
// puts the real studio over it and hands each tab what its own API returned.

import type { StudioContainerView } from '@web/pages/studio/container/container-types';

/**
 * The empty container view. `studio` is a placeholder (StudioContainerPage
 * overrides it with the real `GET /studio/:slug`); `projects` and `members`
 * are unused, since the page reads both from their own APIs.
 * @returns an empty studio container view.
 */
export function getEmptyContainerView(): StudioContainerView {
  return {
    studio: {
      id: '',
      slug: '',
      name: '',
      type: 'team',
      memberCount: 0,
      avatarUrl: null,
      bio: null,
      myStudioRole: null,
    },
    projects: [],
    members: [],
  };
}
