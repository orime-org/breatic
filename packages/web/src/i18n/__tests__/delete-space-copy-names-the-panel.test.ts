// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Deleting a Space says where to get it back: the panel is named by the title it opens under (inner#2466), so the
 * owner can find it on the page.
 */

import { describe, expect, it } from 'vitest';

import { LOCALE_CATALOGS, readPath } from '@web/test-utils/locale-catalogs';

describe('the delete Space sentence', () => {
  it.each(LOCALE_CATALOGS)('in %s names the panel that restores it', (tag, catalog) => {
    const lower = (key: string): string => String(readPath(catalog, key)).toLocaleLowerCase(tag);
    expect(lower('spaces.drawer.action.deleteConfirmDescription')).toContain(lower('activity.header'));
  });
});
