// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { noop, type QueryClient, type QueryKey } from '@tanstack/react-query';

/**
 * Read queries again because something says what they show has changed.
 * Invalidating alone misses a first read that is still out: that read may have
 * been answered before the change, is not started over, and counts as fresh
 * when it lands. Such a query is read once more after it. Canceling it instead
 * would fail whoever else is waiting for the same read.
 * @param client - The query client.
 * @param queryKey - What to read again: every query whose key starts with it.
 */
export function readAgain(client: QueryClient, queryKey: QueryKey): void {
  const firstReads = client.getQueryCache().findAll({ queryKey, fetchStatus: 'fetching' }).filter((query) => query.state.data === undefined);
  void client.invalidateQueries({ queryKey });
  for (const query of firstReads) {
    void query.promise?.catch(noop).then(() => client.invalidateQueries({ queryKey: query.queryKey, exact: true }));
  }
}
