// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Split what a run of several results was charged across its successful results' history rows (inner#2037), so the
 * rows add up to the charge exactly. Each result gets the floor of its share of the charged cents, by its own credits;
 * the cents left over go one each to the largest fractional parts, the lower place in the run first on a tie. When
 * every result's credits are 0 the cents are split evenly the same way.
 * @param charged - What the run was charged, already in whole cents (`toChargeCredits`).
 * @param cells - The successful results: their places in the run and their own credits.
 * @returns Each result's credits, in the order given, each zero or more.
 */
export function splitChargedCredits(charged: number, cells: readonly { index: number; credits: number }[]): number[] {
  const cents = Number.isFinite(charged) && charged > 0 ? Math.round(charged * 100) : 0;
  const weights = cells.map(({ credits }) => (Number.isFinite(credits) && credits > 0 ? credits : 0));
  const sum = weights.reduce((total, weight) => total + weight, 0);
  const exact = weights.map((weight) => (sum > 0 ? (cents * weight) / sum : cents / cells.length));
  const split = exact.map((share) => Math.floor(share));
  let left = cents - split.reduce((total, share) => total + share, 0);
  const byRemainder = cells
    .map((cell, i) => ({ i, index: cell.index, rest: (exact[i] ?? 0) - (split[i] ?? 0) }))
    .sort((a, b) => b.rest - a.rest || a.index - b.index);
  for (const { i } of byRemainder) {
    if (left <= 0) break;
    split[i] = (split[i] ?? 0) + 1;
    left -= 1;
  }
  return split.map((share) => share / 100);
}

/**
 * Split what a run writing several nodes or outputs was charged evenly across them, so their history rows add up to
 * it (`splitChargedCredits`, which gives the leftover cents to the earlier ones).
 * @param charged - What the run was charged.
 * @param count - How many nodes or outputs share it.
 * @returns Each one's credits, in order.
 */
export function evenShares(charged: number, count: number): number[] {
  return splitChargedCredits(charged, Array.from({ length: count }, (_, index) => ({ index, credits: 0 })));
}
