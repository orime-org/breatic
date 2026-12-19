// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * inner#2048 execution design §12.4 quote return row and §12.6 payer-key price row: the planned-run quote answers
 * `{credits, ownKey}`, `credits` being only what we charge (the container work and any model step on the deployment's
 * key). `usePlannedVideoQuote` returns text, detail and also: without `ownKey` the credit figure alone, as before; with
 * it the key's short name, the Processing sentence (`ownKeyCredit(payer, t, 'processing', ...)`) and the credits as
 * `also`, the payer read from `useKeyPlan(projectId).data.payer`.
 */
import * as React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setLocale, t } from '@breatic/shared';
import type { VideoToolDraftById } from '@breatic/shared/mini-tools';
import type { KeyPlan } from '@web/data/api/byok';
import { miniToolsApi } from '@web/data/api/mini-tools';
import { formatCreditAmount } from '@web/lib/format-credit-amount';
import { usePlannedVideoQuote } from '../video/use-planned-video-quote';
import { createVideoToolDraft } from '../video/video-tool-edit';
import type { PlannedVideoFacts } from '../start-planned-video-run';

const keyPlan = vi.fn<(projectId: string) => Promise<KeyPlan>>();
vi.mock('@web/data/api/byok', () => ({ byokApi: { keyPlan: (projectId: string) => keyPlan(projectId) } }));

const presentationRef = { source: { toolInputId: 'd'.repeat(64), planSha256: 'f'.repeat(64) } };
const source = { nodeId: '10000000-0000-4000-8000-000000000001', canonicalURL: 'https://assets.example.test/canonical.mp4', mediaInfo: { width: 960, height: 540, duration: 5, mimeType: 'video/mp4' } };
const draft = createVideoToolDraft('video.remove-bg', source, presentationRef) as VideoToolDraftById['video.remove-bg'];
const facts: PlannedVideoFacts = { projectId: '01000000-0000-4000-8000-000000000011', spaceId: '02000000-0000-4000-8000-000000000011',
  presentationRef, analysisRefs: [], grid: { fps: { numerator: 25, denominator: 1 }, frameCount: 125 } };

/**
 * A key plan whose payer is given.
 * @param payer - Whose keys pay.
 * @returns The plan.
 */
function plan(payer: 'self' | 'admin'): KeyPlan {
  return { payer, payerUserId: null, llm: { usesAccountKey: false }, relaxedModeration: false, inMainlandChina: false, models: {}, upstreamNames: {} };
}

/**
 * The hook's shown fields, without the output node ids.
 * @returns The hook view.
 */
function mount(): { shown: () => Record<string, unknown> } {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: React.ReactNode }): React.JSX.Element => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  const view = renderHook(() => usePlannedVideoQuote('video.remove-bg', draft, facts, 0), { wrapper });
  return {
    shown: () => {
      const rest: Record<string, unknown> = { ...view.result.current };
      delete rest.outputNodeIds;
      return rest;
    },
  };
}

beforeEach(() => {
  setLocale('en');
  keyPlan.mockReset();
});
afterEach(() => { vi.restoreAllMocks(); });

describe('usePlannedVideoQuote on the payer\'s key (execution design §12.6)', () => {
  it('shows the credit figure alone when the model step is ours to pay', async () => {
    keyPlan.mockResolvedValue(plan('self'));
    vi.spyOn(miniToolsApi, 'quotePlannedVideoRun').mockResolvedValue({ credits: 3, ownKey: false });
    const view = mount();
    await waitFor(() => expect(view.shown()).toEqual({ text: formatCreditAmount(3) }));
  });

  it.each([
    ['self', 'ownKeyLabel', 'usesOwnKeyProcessing'],
    ['admin', 'studioKeyLabel', 'usesStudioKeyProcessing'],
  ] as const)('on the %s payer\'s key shows %s, the %s sentence and the container credits as also', async (payer, label, sentence) => {
    keyPlan.mockResolvedValue(plan(payer));
    const quote = vi.spyOn(miniToolsApi, 'quotePlannedVideoRun').mockResolvedValue({ credits: 3, ownKey: true });
    const view = mount();
    await waitFor(() => expect(view.shown()).toEqual({
      text: t(`canvas.generatePanel.${label}`),
      detail: t(`canvas.generatePanel.${sentence}`),
      also: formatCreditAmount(3),
    }));
    expect(keyPlan).toHaveBeenCalledWith(facts.projectId);
    expect(quote.mock.calls[0]![0]).toMatchObject({ tool: 'video.remove-bg', project_id: facts.projectId, outputs: [{ outputIndex: 0, recipe: { kind: 'remove-bg' } }] });
  });
});
