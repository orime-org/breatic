// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { create } from 'zustand';

import { useTierLimitPrompt } from '@web/data/tier-limit/tier-limit-prompt';

/** Whether the membership panel is open: the account menu and a reached ceiling open it, `TierLimitHost` draws it over the page. */
export const useMembershipPanel = create<{ open: boolean }>(() => ({ open: false }));

/**
 * Whether the plan prompt or the membership panel is over the page.
 * @returns True while either is open.
 */
export function planDialogOpen(): boolean {
  return useTierLimitPrompt.getState().prompt !== null || useMembershipPanel.getState().open;
}

/**
 * Keep a popover, and what is in it, while the plan prompt or the membership panel is over it.
 * @param event - Radix's outside press or focus.
 */
export function stayUnderPlanDialogs(event: Event): void {
  if (planDialogOpen()) event.preventDefault();
}
