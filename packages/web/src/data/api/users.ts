// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { USER_LOOKUP_MAX_IDS } from '@breatic/shared';

import { apiGet, apiPatch } from '@web/data/api/request';

export interface UserSummary {
  id: string;
  name: string;
  email: string;
  avatarUrl?: string;
  /** The personal studio's slug, shown as `@handle`; absent before onboarding. */
  handle?: string;
}

/**
 * Raw user row as returned by `GET /users` — the profile fields live on the
 * personal studio, so `username` can be null mid-onboarding and `avatar_url`
 * is snake_case on the wire. The frontend maps this into `UserSummary`.
 */
interface RawUserRow {
  id: string;
  email: string;
  username: string | null;
  avatar_url: string | null;
  handle?: string | null;
}

/**
 * Maps a raw user row to the camelCase `UserSummary` the UI consumes. Falls
 * back to the email local-part when `username` is null (a user between the
 * two registration steps has no personal-studio name yet).
 * @param row - The raw user row from the API.
 * @returns The mapped user summary.
 */
function toUserSummary(row: RawUserRow): UserSummary {
  return {
    id: row.id,
    name: row.username ?? row.email.split('@')[0]!,
    email: row.email,
    avatarUrl: row.avatar_url ?? undefined,
    ...(row.handle ? { handle: row.handle } : {}),
  };
}

export const usersApi = {
  /**
   * Record the account's language, which later emails are written in.
   * @param locale - One of the shipped locale codes.
   * @returns The language now stored.
   * @throws {ApiException} When the request fails or the server returns an error envelope.
   */
  setLocale(locale: string): Promise<{ locale: string }> {
    return apiPatch<{ locale: string }>('/users/me/locale', { locale });
  },
  search(query: string) {
    return apiGet<{ users: UserSummary[] }>('/users', { params: { q: query } });
  },
  /**
   * Batch-fetch user profiles by id for the project-member roster merge.
   * Returns `[]` without hitting the API when `ids` is empty so callers can
   * pass an empty roster unconditionally.
   *
   * Asked in batches of `USER_LOOKUP_MAX_IDS`, because that is all the
   * endpoint answers for and it drops the rest without saying so: a board
   * naming more people than that had everybody past the cap come back
   * nameless, and nothing on either side reported it.
   * @param ids - The user ids to resolve into profiles.
   * @returns The matching user summaries (empty when `ids` is empty).
   * @throws {ApiException} When the request fails or the server returns an error envelope.
   */
  async getByIds(ids: readonly string[]): Promise<UserSummary[]> {
    if (ids.length === 0) return [];
    const batches: Promise<RawUserRow[]>[] = [];
    for (let from = 0; from < ids.length; from += USER_LOOKUP_MAX_IDS) {
      const batch = ids.slice(from, from + USER_LOOKUP_MAX_IDS);
      batches.push(
        apiGet<RawUserRow[]>('/users', { params: { ids: batch.join(',') } }),
      );
    }
    const answered = await Promise.all(batches);
    return answered.flat().map(toUserSummary);
  },
};
