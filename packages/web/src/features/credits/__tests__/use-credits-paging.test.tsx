// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import * as React from 'react';
import { QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';

import { AppQueryClient } from '@web/app/providers/app-query-client';
import { useCreditsPaging } from '@web/features/credits/use-credits-paging';

/** The list's end stays in view: it asks for more whenever the list lets it. */
vi.mock('@web/lib/use-scrolled-to-end', () => ({
  useScrolledToEnd: ({ enabled, onReachEnd }: { enabled: boolean; onReachEnd: () => void }) => {
    React.useEffect(() => { if (enabled) onReachEnd(); }, [enabled, onReachEnd]);
    return { scrollerRef: () => {}, sentinelRef: () => {} };
  },
}));

it('lets a re-read end before it asks for the next page, so a new row is not lost (inner#1045)', async () => {
  const client = new AppQueryClient({ defaultOptions: { queries: { retry: false } } });
  const reads: { cursor: string | undefined; answer: (page: { items: string[]; nextCursor: string | null }) => void }[] = [];
  const read = (cursor: string | undefined): Promise<{ items: string[]; nextCursor: string | null }> =>
    new Promise((resolve) => { reads.push({ cursor, answer: resolve }); });
  const { result } = renderHook(() => useCreditsPaging({ queryKey: ['rows'], read, enabled: true }), {
    wrapper: ({ children }: { children: React.ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>,
  });
  await waitFor(() => expect(reads).toHaveLength(1));
  act(() => reads[0]!.answer({ items: ['old'], nextCursor: 'c' }));
  await waitFor(() => expect(reads).toHaveLength(2));

  // A change lands while the next page is on its way: the list is read again from its start.
  act(() => { void client.invalidateQueries({ queryKey: ['rows'] }); });
  await waitFor(() => expect(reads.length).toBeGreaterThan(2));
  act(() => reads[2]!.answer({ items: ['new', 'old'], nextCursor: 'c' }));
  await waitFor(() => expect(reads.at(-1)!.cursor).toBe('c'));
  act(() => reads.at(-1)!.answer({ items: ['older'], nextCursor: null }));
  await waitFor(() => expect(result.current.rows).toEqual(['new', 'old', 'older']));
});
