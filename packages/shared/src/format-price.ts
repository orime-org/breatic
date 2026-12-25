// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Writes a price the way the user's locale writes money.
 *
 * The currency comes from the server beside the amount, because which currency
 * a plan is sold in is a fact about the plan, not about who is looking at it.
 * Hard-coding a symbol throws that fact away, and dividing by 100 into a
 * string drops a trailing zero — 1250 would read as "12.5", which is not how
 * money is written anywhere.
 * @param amountCents - The price in the currency's smallest unit.
 * @param currency - Its ISO 4217 code, as the server supplies it.
 * @param locale - Which locale's conventions to write it in.
 * @returns The formatted price.
 */
export function formatPrice(
  amountCents: number,
  currency: string,
  locale: string,
): string {
  return new Intl.NumberFormat(locale, {
    style: "currency",
    currency: currency.toUpperCase(),
  }).format(amountCents / 100);
}
