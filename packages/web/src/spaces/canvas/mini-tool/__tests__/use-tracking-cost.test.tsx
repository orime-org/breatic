// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Canvas design §4 erase row, restored for inner#2048: beside "Track selection" the estimate shows before tracking, and
 * once the current selection is tracked it gives way to what that tracking used, which arrives only when its charge
 * commits (`usage`). Execution design §12.6 payer-key price row: when the analysis quote says the SAM3 step runs on the
 * payer's key (`ownKey`), the estimate is the key's short name, the Processing sentence and the container credits behind
 * the credits star; whose key comes from `useKeyPlan(projectId).data.payer`.
 *
 * `estimateDetail` and `estimateAlso` are the result field names this test chose.
 */
import * as React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setLocale, t } from '@breatic/shared';
import type { MiniToolAnalysisRecord, VideoToolDraftById } from '@breatic/shared/mini-tools';
import type { KeyPlan } from '@web/data/api/byok';
import { miniToolAnalysesApi } from '@web/data/api/mini-tool-analyses';
import { formatCreditAmount } from '@web/lib/format-credit-amount';
import { useTrackingCost, type TrackingCostFacts } from '../video/use-tracking-cost';
import { createVideoToolDraft } from '../video/video-tool-edit';

const keyPlan = vi.fn<(projectId: string) => Promise<KeyPlan>>();
vi.mock('@web/data/api/byok', () => ({ byokApi: { keyPlan: (projectId: string) => keyPlan(projectId) } }));

const presentationRef = { source: { toolInputId: 'd'.repeat(64), planSha256: 'f'.repeat(64) } };
const source = { nodeId: '10000000-0000-4000-8000-000000000001', canonicalURL: 'https://assets.example.test/canonical.mp4', mediaInfo: { width: 960, height: 540, duration: 5, mimeType: 'video/mp4' } };
const initial = createVideoToolDraft('video.erase', source, presentationRef) as VideoToolDraftById['video.erase'];
const draft: VideoToolDraftById['video.erase'] = { ...initial, params: { ...initial.params, range: { start: 0, end: 3 }, region: { box: { x: 0.3, y: 0.2, width: 0.3, height: 0.6 }, points: [] } } };
const facts: TrackingCostFacts = { projectId: '01000000-0000-4000-8000-000000000011', spaceId: '02000000-0000-4000-8000-000000000011', nodeId: source.nodeId, draft,
  grid: { fps: { numerator: 25, denominator: 1 }, frameCount: 125 }, presentationRef, presentedTime: 0, tracking: undefined, debounceMs: 0 };
const tracked = (usage: MiniToolAnalysisRecord['usage']): MiniToolAnalysisRecord => ({ status: 'completed', usage } as MiniToolAnalysisRecord);

/**
 * A key plan whose payer is given.
 * @param payer - Whose keys pay.
 * @returns The plan.
 */
function plan(payer: 'self' | 'admin'): KeyPlan {
  return { payer, payerUserId: null, llm: { usesAccountKey: false }, relaxedModeration: false, inMainlandChina: false, models: {}, upstreamNames: { wavespeed: 'WaveSpeed Cloud' } };
}

/**
 * Renders the hook over a fresh query client.
 * @param initialProps - The press facts.
 * @returns The hook view.
 */
function mount(initialProps: TrackingCostFacts): ReturnType<typeof renderHook<ReturnType<typeof useTrackingCost>, TrackingCostFacts>> {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: React.ReactNode }): React.JSX.Element => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  return renderHook((props: TrackingCostFacts) => useTrackingCost(props), { wrapper, initialProps });
}

beforeEach(() => {
  setLocale('en');
  keyPlan.mockReset();
  keyPlan.mockResolvedValue(plan('self'));
});
afterEach(() => { vi.restoreAllMocks(); });

describe('useTrackingCost', () => {
  it('drops the estimate once the selection is tracked, and shows the use once it is billed', async () => {
    vi.spyOn(miniToolAnalysesApi, 'quote').mockResolvedValue({ credits: 8.5, ownKey: false });
    const view = mount(facts);
    await waitFor(() => expect(view.result.current).toEqual({ estimate: formatCreditAmount(8.5) }));
    view.rerender({ ...facts, tracking: tracked([]) });
    expect(view.result.current).toEqual({});
    view.rerender({ ...facts, tracking: tracked([{ credits: 6.25 }]) });
    expect(view.result.current).toEqual({ actual: formatCreditAmount(6.25) });
  });

  it('asks for no estimate while the draft is stale and the caller passes no draft', async () => {
    const quote = vi.spyOn(miniToolAnalysesApi, 'quote').mockResolvedValue({ credits: 8.5, ownKey: false });
    const view = mount({ ...facts, draft: null });
    await act(async () => { await Promise.resolve(); });
    expect(quote).not.toHaveBeenCalled();
    expect(view.result.current).toEqual({});
  });

  it.each([
    ['self', 'ownKeyLabel', 'usesOwnKeyProcessing'],
    ['admin', 'studioKeyLabel', 'usesStudioKeyProcessing'],
  ] as const)('on the %s payer\'s key shows %s, the %s sentence and the container credits', async (payer, label, sentence) => {
    keyPlan.mockResolvedValue(plan(payer));
    vi.spyOn(miniToolAnalysesApi, 'quote').mockResolvedValue({ credits: 2.5, ownKey: true });
    const view = mount(facts);
    await waitFor(() => expect(view.result.current).toEqual({
      estimate: t(`canvas.generatePanel.${label}`),
      estimateDetail: t(`canvas.generatePanel.${sentence}`),
      estimateAlso: formatCreditAmount(2.5),
    }));
    expect(keyPlan).toHaveBeenCalledWith(facts.projectId);
  });

  // The analysis quote route is rate limited: a prompt typed key by key is quoted once it holds still, the last price shown meanwhile.
  it('quotes the last tracking prompt once it holds still, and keeps the last estimate while the next settles', async () => {
    vi.useFakeTimers();
    try {
      const quote = vi.spyOn(miniToolAnalysesApi, 'quote').mockResolvedValueOnce({ credits: 3, ownKey: false }).mockResolvedValueOnce({ credits: 5, ownKey: false });
      const typed = (trackingPrompt: string): TrackingCostFacts => ({ ...facts, debounceMs: 300, draft: { ...draft, params: { ...draft.params, trackingPrompt } } });
      const view = mount(typed('c'));
      await act(async () => { await vi.advanceTimersByTimeAsync(300); });
      expect(quote).toHaveBeenCalledTimes(1);
      expect(view.result.current).toEqual({ estimate: formatCreditAmount(3) });
      for (const prompt of ['ca', 'car']) {
        view.rerender(typed(prompt));
        await act(async () => { await vi.advanceTimersByTimeAsync(100); });
      }
      expect(quote).toHaveBeenCalledTimes(1);
      expect(view.result.current).toEqual({ estimate: formatCreditAmount(3) });
      await act(async () => { await vi.advanceTimersByTimeAsync(300); });
      expect(quote).toHaveBeenCalledTimes(2);
      // The answer reaches the hook on React Query's next notify tick.
      await act(async () => { await vi.advanceTimersByTimeAsync(1); });
      expect(quote.mock.calls[1]![0]).toMatchObject({ kind: 'tracked_mask', params: { trackingPrompt: 'car' } });
      expect(view.result.current).toEqual({ estimate: formatCreditAmount(5) });
    } finally {
      vi.useRealTimers();
    }
  });
});
