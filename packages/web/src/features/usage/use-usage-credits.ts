// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import * as React from 'react';
import { useQuery, type QueryKey } from '@tanstack/react-query';

import type { UsageRange } from '@breatic/shared';

import { latestRead } from '@web/lib/latest-read';

/** The credits consumed over a range, as a usage view shows them. */
interface UsageCredits<View> {
  /** The range picked. */
  range: UsageRange;
  /** Picks another. */
  setRange: (next: UsageRange) => void;
  /** The figures to show and the range they are of: the picked one's, or the last one's until those are in. */
  shown: { range: UsageRange; view: View } | undefined;
  /** The picked range could not be read. */
  failed: boolean;
  /** The figures shown are the last range's, and the picked one's are on their way. */
  waiting: boolean;
  /** Reads the picked range again. */
  retry: () => void;
}

/**
 * Reads the credits consumed over the range picked, starting on the last 30
 * days. Another range leaves the last one's figures up until its own are in,
 * and when it cannot be read; a range that could not be read again keeps none,
 * the one left included.
 * @param queryKey - Where the credits are kept, without the range.
 * @param read - Reads one range.
 * @returns The range and its figures.
 */
export function useUsageCredits<View>(queryKey: QueryKey, read: (range: UsageRange) => Promise<View>): UsageCredits<View> {
  const [range, setRange] = React.useState<UsageRange>('30d');
  // The range whose figures were last in. Only which one is kept here: its figures are read where they are, so a failure since then takes them away.
  const [last, setLast] = React.useState(range);
  const query = useQuery({ queryKey: [...queryKey, range], queryFn: () => read(range), staleTime: 0 });
  const held = latestRead(useQuery({ queryKey: [...queryKey, last], queryFn: () => read(last), enabled: false })).data;
  const { data, failed } = latestRead(query);
  if (data !== undefined && last !== range) setLast(range);
  const shown = data !== undefined ? { range, view: data } : held !== undefined ? { range: last, view: held } : undefined;
  const { refetch } = query;
  const retry = React.useCallback((): void => void refetch(), [refetch]);
  return { range, setRange, shown, failed, waiting: !failed && shown !== undefined && shown.range !== range, retry };
}
