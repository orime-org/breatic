// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The one prompt a reached plan ceiling opens (inner#1040 §4.3). The request layer opens it for a refused write, an
 * entry opens it when it reads the ceiling first (`tier-room.ts`), and `TierLimitHost` draws it.
 */

import { newId, TIER_LIMIT_REASON, type TierLimitReached } from '@breatic/shared';
import { create } from 'zustand';

import { ApiException } from '@web/data/api/types';

/** A reached ceiling, and what a full storage stopped: the prompt words an upload and a generation apart. */
export interface TierLimitPrompt {
  reached: TierLimitReached;
  doing: 'upload' | 'generate';
  /** Every studio the user may create a project in is full, not one they can see. */
  everyStudio: boolean;
}

/** The prompt on screen, or null. */
export const useTierLimitPrompt = create<{ prompt: TierLimitPrompt | null }>(() => ({ prompt: null }));

/** The presses already told, which stay told after their prompt is closed. */
const told = new Set<string>();

/** The mark of the handler running now, until its synchronous code returns. */
let current: string | null = null;

/**
 * The mark of the press being handled, so a drop of ten files into a full storage is told once. It holds only until
 * the handler's synchronous code returns, so each upload takes it as it starts, before waiting for anything, and
 * carries it along: the requests leave seconds apart, each when its file is hashed, and the mark outlives the prompt.
 * @returns The mark.
 */
export function thisPress(): string {
  if (current === null) {
    current = newId();
    queueMicrotask(() => { current = null; });
  }
  return current;
}

/**
 * Open the prompt for a reached ceiling, unless this press was already told of one.
 * @param reached - The ceiling.
 * @param from - What reached it.
 * @param from.press - The press's mark (`thisPress`), when it may send several requests.
 * @param from.doing - Whether a generation was stopped; an upload otherwise.
 * @param from.everyStudio - Whether every studio open to the user is full, rather than the one in view.
 */
export function tellTierLimit(reached: TierLimitReached, { press, doing = 'upload', everyStudio = false }: { press?: string } & Partial<Omit<TierLimitPrompt, 'reached'>> = {}): void {
  if (press !== undefined) {
    if (told.has(press)) return;
    told.add(press);
  }
  const { limit, max, remedy } = reached;
  useTierLimitPrompt.setState({ prompt: { reached: { limit, max, remedy }, doing, everyStudio } });
}

/**
 * Whether a request was refused at a plan's ceiling, which the prompt has already told: its caller keeps the form
 * and says nothing more.
 * @param err - What the request rejected with.
 * @returns True for that refusal.
 */
export function isTierLimitRefusal(err: unknown): boolean {
  return err instanceof ApiException && err.reason === TIER_LIMIT_REASON;
}
