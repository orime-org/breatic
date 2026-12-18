// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * inner#2048 execution design §12.3 (tracked analysis failure) and §12.7 web row: a failed tracking analysis is said in
 * two places with one sentence, the host video node's task row and the erase panel's failure line. The panel line is
 * the sentence the shared `settledNote` (pulled out of `TaskRow`) gives for the host task row: it is given
 * `error.message ?? trackedMaskTaskRowCode(error.code)`, the medium `video` and the page's key failure words, and
 * `error.code === "expired"` takes the expired branch (`canvas.task.expired`). Retry (`canvas.task.action.retry`) shows
 * only for the codes the table marks retryable, records holding only a code (`internal`, `analysis_start_failed`)
 * included, and starts a new tracking from the failed record. There is no panel-only tracking failure copy any more
 * (`canvas.miniTool.videoUI.trackingFailure.*` and `retryTracking` are gone).
 *
 * `settledNote` in `@web/spaces/canvas/tasks/settled-note` is the name this test chose for the shared sentence function.
 */

import * as React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { encodeTaskFailure, setLocale, t, type NodeTaskEntry } from '@breatic/shared';
import type { MiniToolAnalysisRecord, VideoToolDraftById } from '@breatic/shared/mini-tools';

import type { KeyPlan } from '@web/data/api/byok';
import { TooltipProvider } from '@web/components/ui/tooltip';
import { KeyFailureWordsProvider, useKeyFailureWords } from '@web/features/byok/key-failure-words';
import { TaskRow } from '@web/spaces/canvas/tasks/TaskRow';
import { settledNote } from '@web/spaces/canvas/tasks/settled-note';
import { useCurrentUserStore } from '@web/stores/current-user';
import { VideoToolControls } from '../video/VideoToolControls';

const keyPlan = vi.fn<(projectId: string) => Promise<KeyPlan>>();
vi.mock('@web/data/api/byok', () => ({ byokApi: { keyPlan: (projectId: string) => keyPlan(projectId) } }));

const SELF = 'a0000000-0000-4000-8000-000000000001';
const ADMIN = 'a0000000-0000-4000-8000-000000000002';
const UPSTREAMS = { wavespeed: 'WaveSpeed Cloud' };

const source = { nodeId: '10000000-0000-4000-8000-000000000001', canonicalURL: 'https://media.example.test/source.mp4', mediaInfo: { width: 960, height: 540, duration: 5, mimeType: 'video/mp4' } };
const draft: VideoToolDraftById['video.erase'] = {
  version: 1, draftId: '20000000-0000-4000-8000-000000000001', revision: '30000000-0000-4000-8000-000000000001', source, inputs: [],
  presentationRef: { source: { toolInputId: 'd'.repeat(64), planSha256: 'f'.repeat(64) } },
  params: { range: { start: 0, end: 75 }, anchor: { frameIndex: 0 }, region: { box: { x: 0.1, y: 0.1, width: 0.3, height: 0.3 }, points: [] }, trackingPrompt: '' },
};
const grid = { fps: { numerator: 25, denominator: 1 }, frameCount: 125 };

/**
 * A key plan whose payer is given.
 * @param payer - Whose keys pay.
 * @returns The plan.
 */
function plan(payer: 'self' | 'admin'): KeyPlan {
  return { payer, payerUserId: payer === 'self' ? SELF : ADMIN, llm: { usesAccountKey: false }, relaxedModeration: false, inMainlandChina: false, models: {}, upstreamNames: UPSTREAMS };
}

/**
 * A failed tracking analysis of the draft, with the error the server stored.
 * @param error - The stored error: `code` for the panel, `message` (the task row code) when the writer gave one.
 * @returns The record.
 */
function failed(error: { code: string; message?: string; step?: string }): MiniToolAnalysisRecord {
  const analysisInput = { schemaVersion: 1 as const, kind: 'tracked_mask' as const, sourceURL: source.canonicalURL, profile: { id: 'sam3-video-rle', version: '1', weightsHash: null, params: {} },
    range: draft.params.range, anchor: draft.params.anchor, region: draft.params.region, trackingPrompt: 'object' };
  return {
    schemaVersion: 1, draftId: draft.draftId, revision: draft.revision, analysisRunId: '40000000-0000-4000-8000-000000000001', acceptedAt: '2026-11-27T00:00:00.000001Z',
    binding: { assetId: '50000000-0000-4000-8000-000000000001', contentHash: 'a'.repeat(64), canonicalURL: source.canonicalURL, kind: 'video', mediaInfo: source.mediaInfo },
    analysisInput, inputFingerprint: 'b'.repeat(64), kind: 'tracked_mask', status: 'failed', result: null, error, usage: [], artifactUnavailable: false,
  } as MiniToolAnalysisRecord;
}

/**
 * The host video node's task row of the analysis, as the worker settled it.
 * @param status - Failed, or expired when the whole run ran out of time.
 * @param errorMessage - The task row code (`error.message`) the row holds.
 * @returns The entry.
 */
function hostRow(status: 'failed' | 'expired', errorMessage: string | null): NodeTaskEntry {
  return {
    id: 't-1', taskId: '40000000-0000-4000-8000-000000000001', projectId: 'p-1', spaceId: 's-1', nodeId: source.nodeId, kind: 'mini_tool', action: 'mini_tool', status,
    startedByUserId: SELF, startedAt: '2026-11-27T00:00:00.000Z', settledAt: '2026-11-27T00:01:00.000Z', budgetMs: 7_200_000,
    label: 'video.erase', errorMessage, nodeHistoryId: null, content: null, coverUrl: null, mediaWidth: null,
    mediaHeight: null, duration: null, mimeType: null, size: null,
  } as NodeTaskEntry;
}

/**
 * The shared sentence for the host row, drawn with the page's key failure words; says when those words have arrived.
 * @param props - The host row.
 * @param props.entry - The host task row.
 * @returns The sentence.
 */
function Expected({ entry }: { entry: NodeTaskEntry }): React.JSX.Element {
  const keys = useKeyFailureWords();
  return <span data-testid='expected-sentence' data-ready={keys === undefined ? 'no' : 'yes'}>{settledNote(entry, t, 'video', keys)}</span>;
}

/**
 * Renders the erase panel over one failed tracking, the host node's task row of that analysis, and the shared sentence,
 * all inside the Project page's key plan, then waits for the plan.
 * @param record - The failed tracking.
 * @param host - The host task row.
 * @param payer - Whose keys pay.
 * @param onRetryTracking - The retry entry.
 * @returns Once the key plan reached every sentence.
 */
async function mount(record: MiniToolAnalysisRecord, host: NodeTaskEntry, payer: 'self' | 'admin' = 'self', onRetryTracking = vi.fn()): Promise<void> {
  keyPlan.mockResolvedValue(plan(payer));
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <TooltipProvider>
        <KeyFailureWordsProvider projectId='p-1'>
          <VideoToolControls toolId='video.erase' draft={draft} analyses={[record]} grid={grid} presentedTime={0} disabled={false}
            onAnalyse={vi.fn()} onRetryTracking={onRetryTracking} analysing={false} onChange={vi.fn()} />
          <TaskRow entry={host} now={Date.parse('2026-11-27T00:02:00.000Z')} canRetry={false} readOnly={false} retrying={false} dismissing={false}
            medium='video' onView={vi.fn()} onRetry={vi.fn()} onDismiss={vi.fn()} />
          <Expected entry={host} />
        </KeyFailureWordsProvider>
      </TooltipProvider>
    </QueryClientProvider>,
  );
  await waitFor(() => expect(screen.getByTestId('expected-sentence')).toHaveAttribute('data-ready', 'yes'));
}

/**
 * The panel's failure line, which holds the sentence and, when retryable, Retry.
 * @returns The line.
 */
function panelLine(): HTMLElement {
  return screen.getByTestId('video-tracking-failure');
}

/**
 * The shared sentence for the host row.
 * @returns Its text.
 */
function expectedSentence(): string {
  return screen.getByTestId('expected-sentence').textContent ?? '';
}

/**
 * The panel's Retry, if it shows.
 * @returns The button, or null.
 */
function retryButton(): HTMLElement | null {
  const line = panelLine();
  return [...line.querySelectorAll('button')].find((button) => button.textContent === t('canvas.task.action.retry')) ?? null;
}

beforeEach(() => {
  setLocale('en');
  keyPlan.mockReset();
  act(() => useCurrentUserStore.setState({ user: { id: SELF } as never }));
});
afterEach(() => {
  cleanup();
  act(() => useCurrentUserStore.setState({ user: null }));
});

// §12.3 code table: the analysis code, the task row code the worker writes as `message`, and whether it is retryable.
const CODE_TABLE = [
  ['empty_foreground', 'tracking_empty', false],
  ['model_rejected', 'tracking_rejected', false],
  ['tracking_output_mismatch', 'tool_failed', true],
  ['timeout', 'tool_failed', true],
  ['failed', 'tool_failed', true],
  ['analysis_failed', 'tool_failed', true],
  ['internal', 'internal', true],
  ['analysis_start_failed', 'internal', true],
] as const;

describe('the erase tracking failure line says what the host task row says (execution design §12.3)', () => {
  it.each(CODE_TABLE)('%s written with message %s: the panel and the task row show one sentence, Retry only when retryable (%s)', async (code, message, retryable) => {
    // The SAM3 step's own failures name their step; entry and fallback writers name none (§12.3).
    const record = failed({ code, message, ...(code === 'internal' || code === 'analysis_start_failed' || code === 'analysis_failed' ? {} : { step: 'track' }) });
    const onRetryTracking = vi.fn();
    await mount(record, hostRow('failed', message), 'self', onRetryTracking);
    const sentence = expectedSentence();
    // A translated sentence of our own, never the stored code and never an untranslated key.
    expect(sentence).not.toBe(message);
    expect(sentence).not.toContain('canvas.task.failure');
    expect(sentence).not.toBe('');
    expect(panelLine().textContent).toBe(retryable ? sentence + t('canvas.task.action.retry') : sentence);
    expect(screen.getByTestId('node-task-row').textContent).toContain(sentence);
    const retry = retryButton();
    if (!retryable) {
      expect(retry).toBeNull();
      return;
    }
    act(() => retry!.click());
    expect(onRetryTracking).toHaveBeenCalledExactlyOnceWith(record);
  });

  // `recordFromTask` reads a row that failed before the analysis wrote an error as a bare code (analysis.service.ts:258,
  // :367): the panel maps it with trackedMaskTaskRowCode and offers Retry.
  it.each(['internal', 'analysis_start_failed'] as const)('a record holding only the code %s says the internal sentence and offers Retry', async (code) => {
    const record = failed({ code });
    const onRetryTracking = vi.fn();
    await mount(record, hostRow('failed', 'internal'), 'self', onRetryTracking);
    expect(expectedSentence()).toBe(t('canvas.task.failure.internal'));
    expect(panelLine().textContent).toBe(t('canvas.task.failure.internal') + t('canvas.task.action.retry'));
    act(() => retryButton()!.click());
    expect(onRetryTracking).toHaveBeenCalledExactlyOnceWith(record);
  });

  it('says canvas.task.expired in both places for an analysis that ran out of time, and offers Retry', async () => {
    const record = failed({ code: 'expired', message: 'expired' });
    const onRetryTracking = vi.fn();
    await mount(record, hostRow('expired', null), 'self', onRetryTracking);
    expect(expectedSentence()).toBe(t('canvas.task.expired'));
    expect(panelLine().textContent).toBe(t('canvas.task.expired') + t('canvas.task.action.retry'));
    expect(screen.getByTestId('node-task-row').textContent).toContain(t('canvas.task.expired'));
    act(() => retryButton()!.click());
    expect(onRetryTracking).toHaveBeenCalledExactlyOnceWith(record);
  });

  it.each([
    ['account_key_failed', encodeTaskFailure('account_key_failed', { upstream: 'wavespeed', keyReason: 'no_balance', keyOwner: SELF, model: 'SAM3' }), 'self',
      'Your WaveSpeed Cloud key is out of balance. Top up at WaveSpeed Cloud.'],
    ['account_key_failed on the Studio Admin\'s key', encodeTaskFailure('account_key_failed', { upstream: 'wavespeed', keyReason: 'no_balance', keyOwner: ADMIN, model: 'SAM3' }), 'admin',
      'The Studio Admin\'s WaveSpeed Cloud key is out of balance. Ask the Studio Admin to top up at WaveSpeed Cloud.'],
    ['account_key_missing', encodeTaskFailure('account_key_missing', { upstream: 'wavespeed', keyOwner: SELF }), 'self',
      'Your WaveSpeed Cloud key for this run was replaced or deleted. Run it again.'],
    ['account_key_missing on the Studio Admin\'s key', encodeTaskFailure('account_key_missing', { upstream: 'wavespeed', keyOwner: ADMIN }), 'admin',
      'The Studio Admin\'s WaveSpeed Cloud key for this run was replaced or deleted. Run it again.'],
    ['upstream_unavailable', encodeTaskFailure('upstream_unavailable', { upstream: 'wavespeed', keyOwner: SELF }), 'self',
      'Couldn\'t reach WaveSpeed Cloud. Try again later.'],
  ] as const)('%s names the upstream by its display name and whose key it was, in both places, without Retry', async (label, message, payer, sentence) => {
    const code = label.split(' ')[0]!;
    await mount(failed({ code, message, step: 'track' }), hostRow('failed', message), payer);
    expect(expectedSentence()).toBe(sentence);
    expect(panelLine().textContent).toBe(sentence);
    expect(screen.getByTestId('node-task-row').textContent).toContain(sentence);
    expect(retryButton()).toBeNull();
  });

  it('draws the line as a bordered error block, as the split detection failure row is', async () => {
    await mount(failed({ code: 'timeout', message: 'tool_failed', step: 'track' }), hostRow('failed', 'tool_failed'));
    expect(panelLine().className).toContain('border-status-error-border');
    expect(panelLine().className).toContain('bg-status-error-bg');
  });

  it('has no panel-only tracking failure copy and no Retry tracking button', async () => {
    await mount(failed({ code: 'timeout', message: 'tool_failed', step: 'track' }), hostRow('failed', 'tool_failed'));
    expect(panelLine().textContent).not.toContain('canvas.miniTool.videoUI.trackingFailure');
    expect(screen.queryByRole('button', { name: 'canvas.miniTool.videoUI.retryTracking' })).toBeNull();
  });

  it('keeps Retry unavailable while a new analysis cannot start (stale draft)', async () => {
    keyPlan.mockResolvedValue(plan('self'));
    const onRetryTracking = vi.fn();
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <TooltipProvider>
          <KeyFailureWordsProvider projectId='p-1'>
            <VideoToolControls toolId='video.erase' draft={draft} analyses={[failed({ code: 'timeout', message: 'tool_failed', step: 'track' })]} grid={grid} presentedTime={0}
              disabled={false} onAnalyse={vi.fn()} onRetryTracking={onRetryTracking} analysing={false} analysisDisabled onChange={vi.fn()} />
          </KeyFailureWordsProvider>
        </TooltipProvider>
      </QueryClientProvider>,
    );
    expect(retryButton()).toBeDisabled();
    expect(screen.getByRole('button', { name: new RegExp(t('canvas.miniTool.videoUI.trackObject')) })).toBeDisabled();
  });

  it('has no erase description box, only the tracking prompt', async () => {
    await mount(failed({ code: 'timeout', message: 'tool_failed', step: 'track' }), hostRow('failed', 'tool_failed'));
    // The range's Start and End are numeric fields; the one text box besides them is the tracking prompt.
    const textBoxes = screen.getAllByRole('textbox').filter((box) => box.getAttribute('inputmode') !== 'decimal');
    expect(textBoxes).toEqual([screen.getByPlaceholderText(t('canvas.miniTool.videoUI.trackingPrompt'))]);
  });
});
