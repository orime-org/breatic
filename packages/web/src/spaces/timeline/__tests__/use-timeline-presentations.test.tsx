// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The Timeline preview's presentation reads (inner#1306 frames-split §7.8, §7.14; inner#2047 transitions Dialog preview,
 * which reads two clips through this hook): only a selected alpha-packed version has a manifest to read, so the hook builds
 * one manifest query per alpha-packed version and none for a native or unanswered read. Building one per URL gives every
 * native or pending URL the same placeholder key, and TanStack Query warns "Duplicate Queries found" on every render.
 */

import * as React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { alphaManifestQuery } from '@web/spaces/canvas/video-presentation/use-resolved-video-presentation';
import { videoPresentationQueryKey } from '@web/spaces/canvas/video-presentation/video-presentation-query';
import { useTimelinePresentations } from '@web/spaces/timeline/use-timeline-presentations';
import { presentedBinding, presentedBundle, presentedPreparation, presentedResponse } from '@web/test-utils/video-presentation';

const PROJECT = '01000000-0000-4000-8000-000000000016';
const NATIVE_A = 'https://cdn.example/native-a.mp4';
const NATIVE_B = 'https://cdn.example/native-b.mp4';
const NATIVE_C = 'https://cdn.example/native-c.mp4';
const ALPHA = 'https://cdn.example/alpha.webm';
const packed = { storageKey: 'alpha-packed.mp4', url: 'https://cdn.example/alpha-packed.mp4', etag: '"k"', size: 8192, sha256: '9'.repeat(64), contentType: 'video/mp4' };
const manifest = { schemaVersion: 1 as const, packed, packedWidth: 196, packedHeight: 64, colorRect: { x: 0, y: 0, width: 96, height: 64 }, alphaRect: { x: 100, y: 0, width: 96, height: 64 } };

afterEach(() => { vi.restoreAllMocks(); });

/**
 * A cache holding a native read for each of these URLs and an alpha-packed read with its manifest for `ALPHA`.
 * @param natives - The native URLs.
 * @returns The cache.
 */
function seeded(natives: readonly string[]): QueryClient {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  for (const url of natives) client.setQueryData(videoPresentationQueryKey(PROJECT, url), presentedResponse(presentedBinding(url), { presentation: presentedBundle(url) }));
  const alpha = presentedBundle(ALPHA, { versionId: 'c'.repeat(64), playback: { kind: 'alpha-packed', carrier: packed, manifest: { ...packed, storageKey: 'alpha.json', url: 'https://cdn.example/alpha.json', contentType: 'application/json' } } });
  client.setQueryData(videoPresentationQueryKey(PROJECT, ALPHA), presentedResponse(presentedBinding(ALPHA), { presentation: alpha }));
  client.setQueryData(alphaManifestQuery(alpha, true).queryKey, manifest);
  return client;
}

/**
 * Whether TanStack Query warned about duplicate queries.
 * @param warn - The console.warn spy.
 * @returns True when it did.
 */
const warnedDuplicates = (warn: { mock: { calls: unknown[][] } }): boolean => warn.mock.calls.some((call) => String(call[0]).includes('Duplicate Queries'));

describe('useTimelinePresentations reads a manifest only for an alpha-packed version', () => {
  it('builds no duplicate queries for several native versions and still gives the alpha-packed one its manifest', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const client = seeded([NATIVE_A, NATIVE_B, NATIVE_C]);
    const urls = [NATIVE_A, ALPHA, NATIVE_B, NATIVE_C];
    const { result, rerender } = renderHook(() => useTimelinePresentations(PROJECT, urls), {
      wrapper: ({ children }: { children: React.ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>,
    });
    await waitFor(() => expect(result.current.presentations.get(ALPHA)?.source?.manifest).toEqual(manifest));
    rerender();
    for (const url of [NATIVE_A, NATIVE_B, NATIVE_C]) {
      expect(result.current.presentations.get(url)).toMatchObject({ selected: true, failure: null, source: { canonicalURL: url, manifest: null } });
    }
    expect(warnedDuplicates(warn)).toBe(false);
  });

  it('builds no duplicate queries for several reads with no selected version', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
    for (const url of [NATIVE_A, NATIVE_B]) client.setQueryData(videoPresentationQueryKey(PROJECT, url), presentedResponse(presentedBinding(url), { preparation: presentedPreparation(null) }));
    const { result } = renderHook(() => useTimelinePresentations(PROJECT, [NATIVE_A, NATIVE_B]), {
      wrapper: ({ children }: { children: React.ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>,
    });
    await waitFor(() => expect(result.current.presentations.get(NATIVE_B)).toEqual({ source: null, selected: false, failure: null }));
    expect(warnedDuplicates(warn)).toBe(false);
  });
});
