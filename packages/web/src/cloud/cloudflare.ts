// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Cloudflare's part of web (inner#1442, inner#2181): the visitor's country is
 * the `loc=` line of the same-origin trace endpoint.
 */

import type { WebCloud } from '@web/cloud/types';

/**
 * The country Cloudflare reports for this visitor.
 * @param trace - The body of `/cdn-cgi/trace`.
 * @returns The two-letter code, or null when the body has none.
 */
export function countryFromTrace(trace: string): string | null {
  return /^loc=([A-Z0-9]{2})$/m.exec(trace)?.[1] ?? null;
}

/** Cloudflare. */
export const cloudflare: WebCloud = {
  countryPath: '/cdn-cgi/trace',
  /**
   * The `loc=` line of the trace body.
   * @param response - The trace answer.
   * @returns The country, or null.
   */
  async countryFrom(response: Response): Promise<string | null> {
    return countryFromTrace(await response.text());
  },
};
