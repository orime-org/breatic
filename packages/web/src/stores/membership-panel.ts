// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { create } from 'zustand';

/** Whether the membership panel is open: the account menu and a reached ceiling open it, `TierLimitHost` draws it over the page. */
export const useMembershipPanel = create<{ open: boolean }>(() => ({ open: false }));
