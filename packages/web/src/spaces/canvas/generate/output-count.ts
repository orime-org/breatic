// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { outputCountFor, type OutputCount } from '@breatic/shared';

/**
 * The count a node's next run asks for (inner#2037): what it holds when its model offers it, else the model's first
 * count, one request's worth (inner#2370).
 * @param data - The node's view data.
 * @param perRun - How many results one request of its model makes; absent for one.
 * @returns The count.
 */
export function outputCountOf(data: unknown, perRun?: number): OutputCount {
  const held = typeof data === 'object' && data !== null ? (data as { outputCount?: unknown }).outputCount : undefined;
  return outputCountFor(held, perRun);
}
