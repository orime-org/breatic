// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * How typing after a trigger narrows the slash menu (inner#1125 design 5.3).
 */

import { includesIgnoringCase } from '@web/lib/text-case';

/**
 * The entries whose names hold the query, in the order given. Each entry is
 * matched against every name it has (the interface language's and the
 * English one), ignoring case.
 * @param ids - The entries, in menu order.
 * @param query - What is typed after the trigger.
 * @param namesOf - The names of an entry.
 * @returns The entries that match.
 */
export function filterInsertEntries<Id extends string>(
  ids: readonly Id[],
  query: string,
  namesOf: (id: Id) => readonly string[],
): Id[] {
  if (query === '') return [...ids];
  return ids.filter((id) => namesOf(id).some((name) => includesIgnoringCase(name, query)));
}

/** What the close rule reads. */
interface NoMatchState {
  /** The query filtered by. */
  readonly query: string;
  /** Whether it matched any entry. */
  readonly matched: boolean;
  /** The length of the last query that matched. */
  readonly lastUsefulLength: number;
  /** Whether an input method composition is in progress. */
  readonly composing: boolean;
}

/**
 * Whether the menu closes: on a query that starts with a space, as TipTap,
 * Outline, AFFiNE and Lexical close theirs, or once the query has run past
 * every name, more than three characters beyond the last query that matched,
 * as BlockNote's own menu does. Never while composing.
 * @param state - The query and what it matched.
 * @returns True when the menu closes.
 */
export function closesForNoMatch(state: NoMatchState): boolean {
  if (state.composing) return false;
  if (/^\s/u.test(state.query)) return true;
  if (state.matched) return false;
  return state.query.length - state.lastUsefulLength > 3;
}
