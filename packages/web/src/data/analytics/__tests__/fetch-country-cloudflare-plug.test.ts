// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The visitor-country lookup through the public build's cloud plug, which
 * installs Cloudflare only (inner#2181 design 4.11 and 4.15.1 web row; test
 * spec PS-19). It must behave as main's `consent-decision.ts:129,139-158`:
 * one same-origin `/cdn-cgi/trace` request without credentials, replay-safe,
 * within 1000 ms, answering the `loc=` line; never another address, never a
 * response header.
 *
 * The build injects `__CLOUD_PROVIDER__`; the test runner does not, so the
 * case sets it as a global and imports the module afresh.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import type * as ConsentDecision from '@web/data/analytics/consent-decision';

const ORIGIN = 'https://app.example';
const TRACE_URL = 'https://app.example/cdn-cgi/trace';

/**
 * The module as the public build loads it.
 * @returns Its `fetchCountry`.
 */
async function publicLookup(): Promise<typeof ConsentDecision.fetchCountry> {
  vi.resetModules();
  vi.stubGlobal('__CLOUD_PROVIDER__', 'cloudflare');
  return (await import('@web/data/analytics/consent-decision')).fetchCountry;
}

/**
 * A response that records whether anything read its headers.
 * @param body - The body.
 * @param status - The status.
 * @param touched - Set when the headers are read.
 * @param touched.headers - Whether the headers were read.
 * @returns The response.
 */
function watched(body: string, status: number, touched: { headers: boolean }): Response {
  const response = new Response(body, { status });
  const headers = response.headers;
  Object.defineProperty(response, 'headers', {
    get() {
      touched.headers = true;
      return headers;
    },
  });
  return response;
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('PS-19 the public web plug reads the country from /cdn-cgi/trace as main does', () => {
  it('PS-19 answers SG, null, null, null, null for a loc line, no loc line, 503, a failure and a lookup past 1000 ms', async () => {
    const fetchCountry = await publicLookup();
    const touched = { headers: false };
    const answers: (() => Promise<Response>)[] = [
      async () => watched('fl=1\nloc=SG\nip=1.2.3.4', 200, touched),
      async () => watched('fl=1\nip=1.2.3.4', 200, touched),
      async () => watched('', 503, touched),
      async () => Promise.reject(new Error('down')),
    ];
    const results: (string | null)[] = [];
    const calls: unknown[][] = [];
    for (const answer of answers) {
      const request = vi.fn(async (...args: unknown[]) => {
        calls.push(args);
        return answer();
      });
      results.push(await fetchCountry(ORIGIN, request as never));
    }

    vi.useFakeTimers();
    const silent = vi.fn((...args: unknown[]): Promise<Response> => {
      calls.push(args);
      const options = args[2] as { signal: AbortSignal };
      return new Promise((_resolve, reject) => {
        options.signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
      });
    });
    const slow = fetchCountry(ORIGIN, silent as never);
    await vi.advanceTimersByTimeAsync(1000);
    results.push(await slow);

    expect(results).toEqual(['SG', null, null, null, null]);
    expect(calls).toHaveLength(5);
    for (const call of calls) {
      expect(call[0]).toBe(TRACE_URL);
      expect(call[1]).toEqual({ credentials: 'omit' });
      expect(call[2]).toEqual(expect.objectContaining({
        replaySafe: true,
        timeoutMs: 1000,
        signal: expect.any(AbortSignal),
      }));
    }
    expect(touched.headers).toBe(false);
  });
});
