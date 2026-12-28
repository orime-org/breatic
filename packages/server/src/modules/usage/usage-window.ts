// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/** The days a usage view covers on the user's own calendar, and the bars its chart draws over them (inner#1045). */

import { isKnownTimeZone } from "@breatic/core";
import type { creditLotRepo } from "@breatic/domain";
import { parseCreditDecimal, serializeCreditMicro, type UsageBar, type UsageRange } from "@breatic/shared";

/** How many days each bounded range covers, today included. */
const RANGE_DAYS = { "30d": 30, "90d": 90 } as const;

/** How many days one bar covers in each. */
const BAR_DAYS = { "30d": 1, "90d": 7 } as const;

/**
 * The zone to read days in. An offset reads as UTC: PostgreSQL takes `+08:00` for eight hours behind.
 * @param timeZone - What the browser said, if anything.
 * @returns A zone `Intl` and PostgreSQL agree on, under its canonical name.
 */
function zoneOf(timeZone: string | undefined): string {
  if (!timeZone || /^[+-]/.test(timeZone) || !isKnownTimeZone(timeZone)) return "UTC";
  return new Intl.DateTimeFormat("en", { timeZone }).resolvedOptions().timeZone;
}

/**
 * A calendar day some days from another.
 * @param day - The day, as `YYYY-MM-DD`.
 * @param days - How many days on; negative goes back.
 * @returns That day.
 */
function addDays(day: string, days: number): string {
  const at = new Date(`${day}T00:00:00Z`);
  at.setUTCDate(at.getUTCDate() + days);
  return at.toISOString().slice(0, 10);
}

/**
 * The first day of the month after a day's.
 * @param day - The day.
 * @returns That first day.
 */
function nextMonth(day: string): string {
  return `${addDays(`${day.slice(0, 7)}-01`, 31).slice(0, 7)}-01`;
}

/**
 * The days a range covers for a user, ending today.
 * @param range - The range.
 * @param timeZone - The zone the browser reported, if any.
 * @param now - The moment it is asked.
 * @returns The window.
 */
export function windowOf(range: UsageRange, timeZone: string | undefined, now = new Date()): creditLotRepo.UsageWindow {
  const zone = zoneOf(timeZone);
  // Swedish writes a date as YYYY-MM-DD.
  const until = new Intl.DateTimeFormat("sv-SE", { timeZone: zone }).format(now);
  return { from: range === "all" ? null : addDays(until, 1 - RANGE_DAYS[range]), until, timeZone: zone };
}

/**
 * The chart's bars: every day of 30, spans of up to 7 days over 90 counted back from today, every month over all.
 * A span nothing ran in is there at zero; before the first month anything ran in, there is none.
 * @param range - The range.
 * @param window - Its days.
 * @param parts - What was consumed per day, or per month over all, in date order.
 * @returns The bars, oldest first.
 */
export function barsOf(range: UsageRange, window: creditLotRepo.UsageWindow, parts: readonly { key: string | null; consumed: string }[]): UsageBar[] {
  const spans: { start: string; end: string }[] = [];
  const first = parts[0]?.key;
  if (range !== "all") {
    for (let end = window.until; end >= window.from!; end = addDays(end, -BAR_DAYS[range])) {
      const start = addDays(end, 1 - BAR_DAYS[range]);
      spans.unshift({ start: start < window.from! ? window.from! : start, end });
    }
  } else if (first) {
    for (let start = first; start <= window.until; start = nextMonth(start)) {
      const end = addDays(nextMonth(start), -1);
      spans.push({ start, end: end > window.until ? window.until : end });
    }
  }
  return spans.map(({ start, end }) => ({
    start, end,
    consumed: serializeCreditMicro(parts.reduce((sum, part) => (part.key! >= start && part.key! <= end ? sum + parseCreditDecimal(part.consumed) : sum), 0n)),
  }));
}
