// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/** Asking whether a plan's ceiling is reached before an entry opens its form or file picker (inner#1040 §4.2). */

import type { TierLimitsAnswer } from '@breatic/shared';

import { apiGet } from '@web/data/api/request';
import { tellTierLimit } from '@web/data/tier-limit/tier-limit-prompt';

/** Which ceiling is asked about, and where; `projects` asks about every studio the user may create in. */
export type TierLimitQuestion =
  | { limit: 'team_studios' }
  | { limit: 'projects' }
  | { limit: 'studio_members'; studioId: string }
  | { limit: 'project_members'; projectId: string }
  | { limit: 'storage'; projectId: string }
  | { limit: 'storage'; studioId: string };

/**
 * How long an entry waits for the answer. A browser opens a file picker only within a few seconds of the click
 * (Chromium refuses between 3 and 6 s), so this is a fact about browsers and not a setting.
 */
const WAIT_MS = 2_000;

/**
 * The ceilings already reached, read afresh so an upgrade counts at once. A read that fails or takes too long
 * answers none: the write itself still decides.
 * @param question - Which ceiling, and where.
 * @returns The reached ones.
 */
export async function readTierLimits(question: TierLimitQuestion): Promise<TierLimitsAnswer['full']> {
  const read = apiGet<TierLimitsAnswer>('/tier-limits', { params: question }).then(({ full }) => full, () => []);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<TierLimitsAnswer['full']>((resolve) => { timer = setTimeout(() => resolve([]), WAIT_MS); });
  const full = await Promise.race([read, late]);
  clearTimeout(timer);
  return full;
}

/** Counts presses, so an entry pressed again while its read is out opens once. */
let latest = 0;

/**
 * Run an entry's press: read the ceilings, then hand them on unless another entry was pressed meanwhile or the user
 * went to another page, which the answer is not about.
 * @param question - Which ceiling, and where.
 * @param next - Told the reached ones.
 * @returns When the press is over.
 */
export async function withTierLimits(question: TierLimitQuestion, next: (full: TierLimitsAnswer['full']) => void): Promise<void> {
  latest += 1;
  const press = latest;
  const pressedOn = window.location.pathname;
  const full = await readTierLimits(question);
  if (press === latest && window.location.pathname === pressedOn) next(full);
}

/**
 * Open a form or a file picker while there is room, or the prompt when the ceiling is reached.
 * @param question - Which ceiling, and where.
 * @param open - Opens what the entry is for.
 * @returns When one of them is open.
 */
export function withTierRoom(question: TierLimitQuestion, open: () => void): Promise<void> {
  return withTierLimits(question, ([reached]) => {
    if (reached === undefined) open();
    else tellTierLimit(reached);
  });
}
