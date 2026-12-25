// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { getLocale, isolate } from '@breatic/shared';

/**
 * Values on one line, as a settings button, its tooltip or a list row writes them.
 * @param parts - The values; one that is missing or empty is left out.
 * @returns The line, each value in one piece, or an empty string.
 */
export function valuesLine(parts: readonly (string | null | undefined)[]): string {
  const shown = parts.filter((part): part is string => Boolean(part));
  return shown.map((part) => isolate(part, getLocale(), shown.join(' '))).join(' · ');
}
