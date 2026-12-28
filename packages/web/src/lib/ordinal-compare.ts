// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Compares two ids by CODE UNIT (ordinal), not locale. A tiebreak must be
 * identical on every client, and `String.prototype.localeCompare` collates in
 * the runtime's default locale — under da/nb the 'aa' hex digraph sorts after
 * 'z', so a Danish client would order ties differently than an English one.
 * @param a - First id.
 * @param b - Second id.
 * @returns Negative, zero, or positive per ordinal order.
 */
export function ordinalCompare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
