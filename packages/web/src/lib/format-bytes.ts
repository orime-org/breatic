// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * A byte count as the user reads it, in the interface language. Written once
 * in shared, because the server says the same ceilings when it refuses a run
 * (inner#1305).
 */

import { formatBytes as formatBytesIn, getLocale } from '@breatic/shared';

/**
 * A byte count in the interface language.
 * @param bytes - A non-negative byte count.
 * @returns The count with its unit.
 */
export function formatBytes(bytes: number): string {
  return formatBytesIn(bytes, getLocale());
}
