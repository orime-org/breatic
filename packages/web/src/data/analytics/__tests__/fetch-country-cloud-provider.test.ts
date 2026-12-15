// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Where the visitor's country comes from on a Cloudflare build (inner#2181
 * design 4.11, `consent-decision.ts` row; test spec GE-01).
 *
 * The build constant `__CLOUD_PROVIDER__`, which `vite.config.mts` writes from
 * the deployment's `CLOUD_PROVIDER`, picks the lookup. Cloudflare, and a build
 * that does not set it, reads the same-origin `/cdn-cgi/trace` exactly as
 * today.
 *
 * The test runner injects no constant, so each case sets it as a global and
 * imports the module afresh, and a module that reads it once at load reads the
 * case's value.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import type * as ConsentDecision from '@web/data/analytics/consent-decision';

const ORIGIN = 'https://app.example.cn';

/**
 * This module, loaded for one build.
 * @param cloud - The build's `__CLOUD_PROVIDER__`, or undefined for a build that leaves it out.
 * @returns Its `fetchCountry`.
 */
async function lookupFor(cloud: string | undefined): Promise<typeof ConsentDecision.fetchCountry> {
  vi.resetModules();
  if (cloud !== undefined) vi.stubGlobal('__CLOUD_PROVIDER__', cloud);
  return (await import('@web/data/analytics/consent-decision')).fetchCountry;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('GE-01: a Cloudflare build reads the trace endpoint as today', () => {
  it.each([[undefined], ['cloudflare']])('__CLOUD_PROVIDER__ %s asks /cdn-cgi/trace without credentials, replay-safe, within 1000 ms', async (cloud) => {
    const fetchCountry = await lookupFor(cloud);
    const request = vi.fn(async () => new Response('fl=1\nloc=DE\n'));
    expect(await fetchCountry(ORIGIN, request as never)).toBe('DE');
    expect(request).toHaveBeenCalledTimes(1);
    expect(request).toHaveBeenCalledWith(
      `${ORIGIN}/cdn-cgi/trace`,
      { credentials: 'omit' },
      expect.objectContaining({ replaySafe: true, timeoutMs: 1000 }),
    );
  });
});
