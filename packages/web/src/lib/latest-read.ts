// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import type { UseQueryResult } from '@tanstack/react-query';

/**
 * What a query may show. A query keeps what it read before when it is read
 * again and that fails, and goes on keeping it while it is retried; figures
 * shown from it would pass for the present ones, and an old limit in an open
 * form would be saved back. So a failed re-read counts as a failed first read:
 * nothing to show until a read succeeds.
 * @param query - The query.
 * @returns `data`, undefined while there is nothing to show, and `failed`, whether the last read failed and none is out.
 */
export function latestRead<T>(query: Pick<UseQueryResult<T>, 'data' | 'isError' | 'isFetching'>): { data: T | undefined; failed: boolean } {
  return { data: query.isError ? undefined : query.data, failed: query.isError && !query.isFetching };
}
