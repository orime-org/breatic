// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { getLocale } from '@breatic/shared';

/**
 * A number as the interface language writes it, with no grouping, so that a
 * number box can open with it (`parseDecimal` reads it back).
 * @param value - The number.
 * @param maxDigits - The most decimals it shows; every one it has when left out.
 * @param minDigits - The fewest.
 * @returns The text.
 */
export function formatDecimal(value: number, maxDigits = 20, minDigits = 0): string {
  // Rounded as `toFixed` rounds, which takes 1.005 for the number it is stored as; `|| 0` drops the sign of a zero.
  const rounded = Number(value.toFixed(maxDigits)) || 0;
  return new Intl.NumberFormat(getLocale(), { useGrouping: false, minimumFractionDigits: minDigits, maximumFractionDigits: maxDigits }).format(rounded);
}

/**
 * A share as a whole percentage, its sign where the interface language puts it.
 * @param ratio - The share, 1 for all of it.
 * @returns The text.
 */
export function formatPercent(ratio: number): string {
  return new Intl.NumberFormat(getLocale(), { style: 'percent' }).format(ratio);
}
