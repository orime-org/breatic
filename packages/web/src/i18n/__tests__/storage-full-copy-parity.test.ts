// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { describe, expect, it } from 'vitest';

import { LOCALE_CATALOGS, readPath } from '@web/test-utils/locale-catalogs';

// The sentences that say a full storage refused an upload or a generation: the server's, the plan prompt's and the
// bell's. A language without one shows a bare key.
const STORAGE_FULL_KEYS = [
  'server.storage.quota_exceeded_upload',
  'server.storage.quota_exceeded_generate',
  'canvas.generatePanel.errorStorageFull',
  'canvas.upload.storageFull',
  'membership.limit.storageUpload',
  'membership.limit.storageGenerate',
  'notifications.headline.storageQuotaExceeded',
] as const;

describe.each(STORAGE_FULL_KEYS)('%s in every language', (key) => {
  it.each(LOCALE_CATALOGS)('%s has the sentence', (_tag, catalog) => {
    const message = readPath(catalog, key);
    expect(typeof message).toBe('string');
    expect((message as string).trim()).not.toBe('');
  });
});
