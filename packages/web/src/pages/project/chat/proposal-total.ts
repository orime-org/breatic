// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { formatCredits, t, type ProposalPrice } from '@breatic/shared';
import { sumEstimates } from '@breatic/shared/pricing';

/** The line's words: about, at least, at most, and about with runs left out. */
type TotalKeys = Readonly<Record<'about' | 'atLeast' | 'atMost' | 'leftOut', string>>;

const TO_RUN: TotalKeys = { about: 'chat.proposal.total', atLeast: 'chat.proposal.totalAtLeast', atMost: 'chat.proposal.totalAtMost', leftOut: 'chat.proposal.totalLeftOut' };
const STARTED: TotalKeys = { about: 'chat.sceneProposal.credits', atLeast: 'chat.local.cost.atLeast', atMost: 'chat.local.cost.atMost', leftOut: 'chat.local.cost.leftOut' };

/**
 * Several generations' estimates as one line.
 * @param prices - Their estimates.
 * @param locale - The language on screen.
 * @param keys - The line's words.
 * @returns The line, or null when nothing is estimated.
 */
function totalLine(prices: readonly ProposalPrice[] | undefined, locale: string, keys: TotalKeys): string | null {
  const sum = sumEstimates((prices ?? []).map((price) => price.estimate));
  if (sum === undefined) return null;
  const credits = formatCredits(sum.credits, locale);
  // A sum holding a run that may cost more and one that may cost less bounds nothing either way, as the Agent's
  // total line says too; runs it leaves out are then named, since "about" alone would read as the whole cost.
  if (sum.ceiling && sum.left > 0) return t(keys.leftOut, { credits, count: sum.left });
  if (sum.floor && !sum.ceiling) return t(keys.atLeast, { credits });
  if (sum.ceiling && !sum.floor) return t(keys.atMost, { credits });
  return t(keys.about, { credits });
}

/**
 * What the generations of a proposal come to when the user runs it.
 * @param prices - Their estimates.
 * @param locale - The language on screen.
 * @returns The line, or null when nothing is estimated.
 */
export function proposalTotal(prices: readonly ProposalPrice[] | undefined, locale: string): string | null {
  return totalLine(prices, locale, TO_RUN);
}

/**
 * What generations a local Agent has started come to.
 * @param prices - Their estimates.
 * @param locale - The language on screen.
 * @returns The line, or null when nothing is estimated.
 */
export function startedTotal(prices: readonly ProposalPrice[] | undefined, locale: string): string | null {
  return totalLine(prices, locale, STARTED);
}
