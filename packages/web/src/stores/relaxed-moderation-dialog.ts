// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { create } from 'zustand';

/** Whether the relaxed moderation application is open (inner#2376): a panel's switch opens it, the project page draws it. */
export const useRelaxedModerationDialog = create<{ open: boolean }>(() => ({ open: false }));
