// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/** How long a Seedance 2.5 draft can still be made into its final (inner#2410). */

import type { DraftInfo } from '@breatic/shared';

/** One day, in milliseconds. */
const DAY_MS = 86_400_000;

/**
 * Whole days left to make a draft's final, the day under way counted; 0 once its time is up.
 * @param draft - The draft.
 * @param validDays - How many days after it finished a draft can be finished, as the catalog serves it.
 * @param now - The time to count from, in epoch ms.
 * @returns The days left.
 */
export function draftDaysLeft(draft: Pick<DraftInfo, 'createdAt'>, validDays: number, now: number): number {
  const endsAt = new Date(draft.createdAt).getTime() + validDays * DAY_MS;
  return Math.max(0, Math.ceil((endsAt - now) / DAY_MS));
}
