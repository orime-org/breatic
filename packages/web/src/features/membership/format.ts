// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Turning the membership numbers into something a person reads.
 *
 * A byte count is not one of them: `formatBytes` reads the same ceilings but
 * the canvas shows one too, so it lives in `lib/format-bytes.ts`.
 */

import { daysLeftUntil } from '@breatic/shared';
import type { BillingPeriod, TierPrice } from '@breatic/shared';

/**
 * How full a progress bar should be drawn.
 *
 * Capped at one: an account can sit above its own ceiling — limits are judged
 * when an action happens and never applied backwards — and the figures beside
 * the bar report that honestly, but a bar cannot be drawn past its end.
 *
 * A ceiling of zero is a real ceiling rather than a missing one (`base` grants
 * zero team studios), so it does not divide: anything used against it is full,
 * nothing used against it is empty.
 * @param used - How much is spent.
 * @param limit - The ceiling it is spent against.
 * @returns A number from 0 to 1.
 */
export function usageRatio(used: number, limit: number): number {
  if (limit <= 0) return used > 0 ? 1 : 0;
  return Math.min(1, used / limit);
}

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
    style: 'currency',
    currency: currency.toUpperCase(),
  }).format(amountCents / 100);
}

/**
 * Whole days left until an instant, counting a part day as a day, as the
 * prepaid panel tells how long a term has to run (inner#2158).
 * @param iso - The instant, ISO 8601.
 * @returns The days left; zero once it has passed.
 */
export function daysLeft(iso: string): number {
  return Math.max(0, daysLeftUntil(iso, new Date()));
}

/**
 * One billing period after an instant, on the calendar in UTC: the same day
 * of the next month (its last day where it has no such day) or of the next
 * year, at the same time of day. This is how a prepaid term is extended
 * (inner#2158 §8.2).
 * @param from - Where the period starts.
 * @param period - Which period.
 * @returns Where it ends.
 */
export function addBillingPeriod(from: Date, period: 'month' | 'year'): Date {
  const year = from.getUTCFullYear() + (period === 'year' ? 1 : 0);
  const month = from.getUTCMonth() + (period === 'month' ? 1 : 0);
  // Day 0 of the month after is the last day of this one; `Date.UTC` carries a
  // month of 12 into the next year.
  const lastDay = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  return new Date(Date.UTC(
    year,
    month,
    Math.min(from.getUTCDate(), lastDay),
    from.getUTCHours(),
    from.getUTCMinutes(),
    from.getUTCSeconds(),
    from.getUTCMilliseconds(),
  ));
}

/**
 * How much less a year costs than twelve months bought one at a time.
 *
 * Worked out from the two prices rather than written down, so the sentence it
 * feeds stays true when either price changes. Rounded to a whole percent,
 * which is what the sentence says it is.
 *
 * A year that costs the same as twelve months, or more, answers null: the
 * sentence this feeds says a year saves something, and a function that can
 * hand it a zero or a negative is a function that can make it read "saves
 * about 0%". The caller draws nothing on null, so the claim holds by
 * construction rather than by the price list happening to agree with it.
 * @param prices - The tier's price over each period.
 * @returns The saving as a whole percent, or null where either price is
 *   missing or a year saves nothing.
 */
export function yearSavingPercent(
  prices: Readonly<Record<BillingPeriod, TierPrice | null>>,
): number | null {
  const { month, year } = prices;
  if (!month || !year) return null;
  const saving = Math.round((1 - year.priceCents / (month.priceCents * 12)) * 100);
  return saving > 0 ? saving : null;
}
