// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { noop, QueryClient, type InvalidateOptions, type InvalidateQueryFilters, type QueryKey } from '@tanstack/react-query';

/**
 * The query client the app runs on: a change that arrives while a read is out
 * is never lost.
 *
 * TanStack's own client joins a read that has nothing on screen yet, and
 * starts none for a query nobody is showing; either way the read's success
 * then clears the mark, so an answer from before the change passes for a new
 * one. Here such a read is followed by one more, however many changes came
 * during it (RTK Query's `invalidationBehavior: 'immediately'`).
 */
export class AppQueryClient extends QueryClient {
  /**
   * Marks the matching queries as out of date and reads the ones on screen
   * again, once more after a read already out has ended. `cancelRefetch: false`
   * asks to join that read instead.
   * @param filters - Which queries.
   * @param options - How to read again.
   * @returns Settles once the reads started or joined here have.
   */
  override invalidateQueries<TTaggedQueryKey extends QueryKey = QueryKey>(
    filters?: InvalidateQueryFilters<TTaggedQueryKey>,
    options?: InvalidateOptions,
  ): Promise<void> {
    const out = options?.cancelRefetch === false
      ? []
      : this.getQueryCache().findAll({ ...filters, fetchStatus: 'fetching' }).map((query) => ({ query, read: query.promise }));
    const done = super.invalidateQueries(filters, options);
    for (const { query, read } of out) {
      // A read replaced above ends at once, and this joins its replacement. Of several changes during one read, the first starts the next read and the others join it.
      void read?.catch(noop).then(() => super.invalidateQueries({ queryKey: query.queryKey, exact: true, refetchType: filters?.refetchType }, { cancelRefetch: false }));
    }
    return done;
  }
}
