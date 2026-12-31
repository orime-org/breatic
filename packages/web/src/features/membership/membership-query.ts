// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import type { QueryClient } from '@tanstack/react-query';
import { CHANGE_WENT_THROUGH_REASON } from '@breatic/shared';

import { ApiException } from '@web/data/api/types';
import { STUDIO_USAGE_QUERY_ROOT } from '@web/data/api/usage';
import { refreshCurrentUser } from '@web/stores/current-user';

/**
 * What every account's membership answer is cached under. Invalidating it
 * refreshes the panel whichever account is signed in.
 */
export const MEMBERSHIP_QUERY_ROOT = ['account', 'membership'] as const;

/**
 * The cache key the membership panel's answer lives under.
 *
 * Keyed on the account, the way the notification inbox is; the provider also
 * empties the whole cache when the signed-in account changes
 * (`QueryClientProvider`).
 * @param userId - The signed-in account, or null before it is known.
 * @returns The query key.
 */
export function membershipQueryKey(
  userId: string | null,
): readonly [...typeof MEMBERSHIP_QUERY_ROOT, string | null] {
  return [...MEMBERSHIP_QUERY_ROOT, userId];
}

/**
 * The address parameter that opens the membership panel on any signed-in page,
 * as `?panel=membership` (inner#2158, inner#1058): the prepaid expiry reminder
 * and the automatic charge reminder, in the bell and in the mail, lead there. As
 * `?panel=credits` it opens the credits panel where packs are assigned
 * (inner#1680).
 */
export const MEMBERSHIP_PANEL_PARAM = 'panel';

/**
 * Reads again what the account holds, for the panel and the account menu. A
 * quote lives under the same root and is left alone: it is asked for once
 * what it is judged against is known. A Usage tab under the panel shows the
 * plan's storage and reads again on its own; nobody waits for it.
 * @param client - The query client.
 * @param userId - The signed-in account.
 * @returns Once both have answered.
 */
export async function rereadMembership(client: QueryClient, userId: string | null): Promise<void> {
  void client.invalidateQueries({ queryKey: STUDIO_USAGE_QUERY_ROOT });
  await Promise.all([
    client.invalidateQueries({ queryKey: membershipQueryKey(userId), exact: true }),
    refreshCurrentUser(),
  ]);
}

/**
 * Whether a request was turned down, as against one that failed and may have
 * taken effect all the same.
 * @param err - What the request rejected with.
 * @returns True for a 4xx.
 */
export function isRefusal(err: unknown): err is ApiException {
  return err instanceof ApiException && err.status >= 400 && err.status < 500;
}

/**
 * Whether a change is made and only the account shows it later.
 * @param err - What the request rejected with.
 * @returns True when the billing service said so.
 */
export function wentThrough(err: unknown): boolean {
  return err instanceof ApiException && err.reason === CHANGE_WENT_THROUGH_REASON;
}

/**
 * Whether an action that takes effect as it is asked for ended without anyone
 * knowing if it did.
 * @param err - What the request rejected with.
 * @returns False for a refusal and for one known to have gone through.
 */
export function isUnknownOutcome(err: unknown): boolean {
  return !isRefusal(err) && !wentThrough(err);
}
