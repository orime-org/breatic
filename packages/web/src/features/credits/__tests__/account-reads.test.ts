// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { QueryClient } from '@tanstack/react-query';
import { describe, expect, it } from 'vitest';

import { invalidateAccountReads, invalidateAfterLedgerWrite, STUDIO_CREDITS_ROOT } from '@web/features/credits/account-reads';

const PAGE = [...STUDIO_CREDITS_ROOT, 'acme', 'all', 'all'];

// inner#1680: credits assigned from the panel over a Studio's credits page must show on that page.
describe('the reads a credit write makes stale', () => {
  it.each([
    ['a write that moved credits', invalidateAfterLedgerWrite, true],
    ['a write that moved none', invalidateAccountReads, false],
  ] as const)('%s marks a Studio credits page stale: %s', async (_name, invalidate, stale) => {
    const client = new QueryClient();
    client.setQueryData(PAGE, {});
    await invalidate(client, 'u1');
    expect(client.getQueryState(PAGE)?.isInvalidated).toBe(stale);
  });
});
