// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import type { QueryClient } from '@tanstack/react-query';

import { ApiException } from '@web/data/api/types';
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
 * The address parameter that opens the membership panel on the studio page,
 * as `?panel=membership` (inner#2158): the prepaid expiry reminder's renew
 * entrance, in the bell and in the mail, leads there.
 */
export const MEMBERSHIP_PANEL_PARAM = 'panel';

/** The billing service's reason for a purchase whose amount or day is no longer the one confirmed. */
export const QUOTE_EXPIRED = 'quote_expired';

/** The billing service's reason for a change that went through and is not on the account yet. */
const CHANGE_WENT_THROUGH = 'change_went_through';

/**
 * Reads again what the account holds, for the panel and the account menu. A
 * quote lives under the same root and is left alone: it is asked for once
 * what it is judged against is known.
 * @param client - The query client.
 * @param userId - The signed-in account.
 * @returns Once both have answered.
 */
export async function rereadMembership(client: QueryClient, userId: string | null): Promise<void> {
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
  return err instanceof ApiException && err.reason === CHANGE_WENT_THROUGH;
}

/**
 * Whether a change that charges as it is asked for ended without anyone
 * knowing if it did.
 * @param err - What the request rejected with.
 * @returns False for a refusal and for one known to have gone through.
 */
export function isUnknownOutcome(err: unknown): boolean {
  return !isRefusal(err) && !wentThrough(err);
}
