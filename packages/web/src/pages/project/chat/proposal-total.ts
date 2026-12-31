// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { formatCredits, t, type ProposalPrice } from '@breatic/shared';
import { sumEstimates } from '@breatic/shared/pricing';

/**
 * What the generations of a proposal come to, as one line.
 * @param prices - Their estimates.
 * @param locale - The language on screen.
 * @returns The line, or null when nothing is estimated.
 */
export function proposalTotal(prices: readonly ProposalPrice[] | undefined, locale: string): string | null {
  const sum = sumEstimates((prices ?? []).map((price) => price.estimate));
  if (sum === undefined) return null;
  const credits = formatCredits(sum.credits, locale);
  // A sum holding a run that may cost more and one that may cost less bounds nothing either way, as the Agent's
  // total line says too; runs it leaves out are then named, since "about" alone would read as the whole cost.
  if (sum.ceiling && sum.left > 0) return t('chat.proposal.totalLeftOut', { credits, count: sum.left });
  if (sum.floor && !sum.ceiling) return t('chat.proposal.totalAtLeast', { credits });
  if (sum.ceiling && !sum.floor) return t('chat.proposal.totalAtMost', { credits });
  return t('chat.proposal.total', { credits });
}
