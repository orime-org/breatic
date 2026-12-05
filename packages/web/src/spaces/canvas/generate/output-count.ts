// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { OUTPUT_COUNTS, type OutputCount } from '@breatic/shared';

/**
 * The count a node's next run asks for (inner#2037): what it holds, or one for anything that is not a count on offer.
 * @param data - The node's view data.
 * @returns The count.
 */
export function outputCountOf(data: unknown): OutputCount {
  const held = typeof data === 'object' && data !== null ? (data as { outputCount?: unknown }).outputCount : undefined;
  return OUTPUT_COUNTS.find((count) => count === held) ?? 1;
}
