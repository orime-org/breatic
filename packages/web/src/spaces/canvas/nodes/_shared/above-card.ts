// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The two corners over a card, by the direction the interface runs in: where
 * a name starts and where a size or a control ends. The canvas runs left to
 * right in every language, so the corners are written for it (inner#2466).
 */
export const ABOVE_CARD = {
  ltr: { start: 'inset-s-0 origin-bottom-left', end: 'inset-e-0 origin-bottom-right' },
  rtl: { start: 'inset-e-0 origin-bottom-right', end: 'inset-s-0 origin-bottom-left' },
} as const;
