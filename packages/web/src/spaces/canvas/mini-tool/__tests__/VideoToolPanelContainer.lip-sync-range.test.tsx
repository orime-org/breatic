// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * inner#2047 lip-sync Run limits and the people identification price (execution design §13.3 duration row, §13.4 admission
 * and people payer rows; restore DD web rows 32, 75; tools design §2 item 3; packages/web/AGENTS.md#disabled-controls):
 * - Run is `aria-disabled` and a press explains the allowed range with a toast when the result duration (shared
 *   `lipsyncTimeline`) lies outside the selected model's seconds, or the source range the run uses (shared
 *   `lipsyncUsedSourceRange`) lies outside the tracking model's (`sam3-video-rle`) seconds; a model without a maximum
 *   reject is judged on its minimum only; an old draft naming another model runs on the configured one (inner#2403);
 * - people identification is platform funded (`PLATFORM_FUNDED` holds `people`), so its button says Free and asks for no
 *   analysis quote.
 *
 * Restored from `614229d2a6^` with the limits in the provider-sourced shape (`minSeconds`, `maxSeconds`, null where no
 * maximum reject exists) and the draft bound to the selected version (`presentationRef`).
 *
 * Fixture: a 5 s video at 25 fps and one dialogue of 3 s audio starting at 0 s in cut_off mode, so the result lasts 3 s and
 * the run uses the source range [0, 3].
 */

import * as React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ReactFlowProvider } from '@xyflow/react';
import { act, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@web/lib/toast', () => ({
  toast: { error: vi.fn(), warning: vi.fn(), success: vi.fn(), info: vi.fn() },
}));
vi.mock('@web/spaces/canvas/_shared/NodePanelMount', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  NodePanelMount: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));
vi.mock('@web/spaces/canvas/mini-tool/FilmStrip', () => ({ FilmStrip: () => null }));

import { setLocale, t } from '@breatic/shared';
import { fingerprintMiniToolAnalysisInput, miniToolChargeTo, projectMiniToolAnalysisInput, type MiniToolAnalysisRecord, type VideoToolDraftById } from '@breatic/shared/mini-tools';
import { VideoToolPanelContainer, type VideoToolPresentation } from '../video/VideoToolPanelContainer';
import { createVideoToolDraft } from '../video/video-tool-edit';
import { CanvasContext } from '../../canvas-context';
import { addNode, type CanvasNodeView } from '@web/data/yjs/canvas-space';
import { commitVideoToolAnalysisRef, commitVideoToolDraft } from '@web/data/yjs/video-tool-drafts';
import { docName, getDoc, destroyDoc } from '@web/data/yjs/manager';
import { miniToolAnalysesApi } from '@web/data/api/mini-tool-analyses';
import { canvasSessions } from '@web/stores/canvas-session';
import { TooltipProvider } from '@web/components/ui/tooltip';
import { toast } from '@web/lib/toast';
import type { CanvasLipSyncLimits } from '@web/data/api/canvas';

const projectId = 'lipsync-project'; const spaceId = 'lipsync-space'; const nodeId = '10000000-0000-4000-8000-000000000001';
const sourceURL = 'https://assets.example.test/canonical.mp4';
const mediaInfo = { width: 960, height: 540, duration: 5, mimeType: 'video/mp4' };
const source = { nodeId, canonicalURL: sourceURL, mediaInfo };
const runId = '80000000-0000-4000-8000-000000000001';
const audioId = '40000000-0000-4000-8000-000000000009';
// The selected version's grid at 25 fps.
const grid = { fps: { numerator: 25, denominator: 1 }, frameCount: 125 };
const presentationRef = { source: { toolInputId: 'd'.repeat(64), planSha256: 'f'.repeat(64) } };
const presentation: VideoToolPresentation = { grid, status: 'ready', sourceURL, sourceEpoch: 1, seekEpoch: 1, presentedTime: 0, presentationRef };
const profile = { id: 'people', version: '1', weightsHash: null, params: {} };

type Range = { minSeconds: number; maxSeconds: number | null };
/**
 * The lip-sync limits: one model and the tracking model, each with its seconds range.
 * @param model - The model's range.
 * @param tracking - The tracking model's range.
 * @returns The `lipSync` prop.
 */
function lipSyncConfig(model: Range, tracking: Range): CanvasLipSyncLimits {
  return { model, tracking, maxPeople: 2, maxDialogues: 8 };
}
const WIDE = lipSyncConfig({ minSeconds: 1, maxSeconds: 10 }, { minSeconds: 0.5, maxSeconds: 10 });

/**
 * Commits a lip-sync draft whose one dialogue is bound to an identified person and a 3 s audio, with its people analysis.
 * @param modelId - The model an old draft names, absent for a draft that names none.
 * @param over - The dialogue's start and the duration mode, when not 0 s cut off.
 * @param over.startTime - The start.
 * @param over.syncMode - The mode.
 * @param over.audioSeconds - How long the audio is, 3 s when left out.
 * @returns Nothing.
 */
async function seed(modelId?: string, over: { startTime?: number; syncMode?: 'cut_off' | 'loop'; audioSeconds?: number } = {}): Promise<void> {
  const doc = getDoc(docName.canvasSpace(projectId, spaceId));
  addNode(projectId, spaceId, { id: nodeId, type: 'video', position: { x: 0, y: 0 }, data: { content: sourceURL, name: 'Source', locked: false, createdAt: 0, createdBy: 'test', attachments: [] } });
  const initial = createVideoToolDraft('video.lip-sync', source, presentationRef);
  const draft: VideoToolDraftById['video.lip-sync'] = {
    ...initial,
    inputs: [{ inputId: audioId, url: 'https://assets.example.test/voice.m4a', mediaInfo: { duration: over.audioSeconds ?? 3, mimeType: 'audio/mp4' } }],
    params: { ...initial.params, ...(modelId === undefined ? {} : { modelId }), dialogues: [{ ...initial.params.dialogues[0]!, personId: 'person-a', analysisRunId: runId, audioInputId: audioId, startTime: over.startTime ?? 0 }], ...(over.syncMode === undefined ? {} : { syncMode: over.syncMode }) },
  };
  commitVideoToolDraft(doc, nodeId, 'video.lip-sync', draft);
  const analysisInput = projectMiniToolAnalysisInput({ kind: 'people', source, params: draft.params, profile });
  const inputFingerprint = await fingerprintMiniToolAnalysisInput(analysisInput);
  const identity = {
    schemaVersion: 1 as const, draftId: draft.draftId, revision: draft.revision, analysisRunId: runId, acceptedAt: '2026-11-06T00:00:00.000001Z',
    binding: { assetId: '70000000-0000-4000-8000-000000000001', contentHash: 'a'.repeat(64), canonicalURL: sourceURL, kind: 'video' as const, mediaInfo },
    analysisInput, inputFingerprint,
  };
  const record = {
    ...identity, kind: 'people', status: 'completed', artifactUnavailable: false, error: null, usage: [],
    result: { ...identity, kind: 'people', anchor: { frameIndex: 0 }, people: [{ personId: 'person-a', faceBox: { x: 0.1, y: 0.1, width: 0.2, height: 0.2 }, artifactRefs: [] }] },
  } as unknown as MiniToolAnalysisRecord;
  vi.spyOn(miniToolAnalysesApi, 'get').mockResolvedValue(record);
  commitVideoToolAnalysisRef(doc, nodeId, { version: 1, toolId: 'video.lip-sync', kind: 'people', draftId: draft.draftId, analysisRunId: runId, inputFingerprint } as Parameters<typeof commitVideoToolAnalysisRef>[2]);
  canvasSessions.of(spaceId).getState().openMiniTool(nodeId, 'video.lip-sync', { sourceContent: sourceURL, params: {} });
}

/**
 * Mounts the lip-sync panel and waits until the identified person is bound on its row.
 * @param lipSync - The limits prop.
 * @param onRunVideo - The execution entry.
 * @param modelId - The model an old draft names, absent for a draft that names none.
 * @param over - The dialogue's start and the duration mode.
 * @param shown - The selected version, on the 25 fps grid when left out.
 * @returns The Run button.
 */
async function mount(lipSync: CanvasLipSyncLimits, onRunVideo: () => Promise<unknown>, modelId?: string, over?: Parameters<typeof seed>[1], shown = presentation): Promise<HTMLElement> {
  await seed(modelId, over);
  const node: CanvasNodeView = { id: nodeId, type: 'video', position: { x: 0, y: 0 }, data: { handling: false, content: sourceURL, ...mediaInfo } };
  const proposed: object = { lipSync, nodes: [node] };
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><TooltipProvider><CanvasContext.Provider value={{ projectId, spaceId, readOnly: false, myRole: 'editor', caretProvider: null }}><ReactFlowProvider><VideoToolPanelContainer nodeId={nodeId} toolId='video.lip-sync' node={node} presentation={shown} onRunVideo={onRunVideo} {...proposed} /></ReactFlowProvider></CanvasContext.Provider></TooltipProvider></QueryClientProvider>);
  // The row shows its person once the accepted people analysis is selected for this draft.
  await screen.findByText(t('canvas.miniTool.videoUI.personNumber', { number: 1 }));
  return screen.getByTestId('mini-tool-run');
}

/**
 * Presses Run and checks the press was refused with exactly the given toast.
 * @param run - The Run button.
 * @param onRunVideo - The execution entry that must stay unused.
 * @param message - The toast the refusal shows, or a matcher for it.
 * @returns Nothing.
 */
function expectRefused(run: HTMLElement, onRunVideo: () => Promise<unknown>, message: string | ReturnType<typeof expect.stringContaining>): void {
  expect(run).toHaveAttribute('aria-disabled', 'true');
  expect(run).not.toBeDisabled();
  act(() => run.click());
  expect(onRunVideo).not.toHaveBeenCalled();
  expect(toast.warning).toHaveBeenCalledExactlyOnceWith(message);
}

beforeEach(() => {
  vi.clearAllMocks();
  // Nothing in this file starts or prices an analysis; a request would leave the page.
  vi.spyOn(miniToolAnalysesApi, 'start').mockReturnValue(new Promise(() => undefined));
  vi.spyOn(miniToolAnalysesApi, 'quote').mockReturnValue(new Promise(() => undefined));
});
afterEach(() => { destroyDoc(docName.canvasSpace(projectId, spaceId)); canvasSessions.of(spaceId).getState().closeActivePanel(); vi.restoreAllMocks(); });

describe('lip-sync Run follows the model and tracking seconds (§13.3, §13.4)', () => {
  it('runs when the 3 s result and the [0, 3] source range fit both ranges', async () => {
    const onRunVideo = vi.fn().mockResolvedValue({ kind: 'done', result: {} });
    const run = await mount(WIDE, onRunVideo);
    expect(run).not.toBeDisabled();
    expect(run).not.toHaveAttribute('aria-disabled', 'true');
    act(() => run.click());
    expect(onRunVideo).toHaveBeenCalledOnce();
  });

  it('refuses a 3 s result above the selected model maximum and names the model range', async () => {
    const onRunVideo = vi.fn().mockResolvedValue({ kind: 'done', result: {} });
    const run = await mount(lipSyncConfig({ minSeconds: 1.5, maxSeconds: 2.5 }, { minSeconds: 0.5, maxSeconds: 10 }), onRunVideo);
    expectRefused(run, onRunVideo, t('canvas.miniTool.videoUI.lipSyncDurationRange', { min: 1.5, max: 2.5, duration: 3 }));
  });

  it('refuses a 3 s result below the selected model minimum and names the model range', async () => {
    const onRunVideo = vi.fn().mockResolvedValue({ kind: 'done', result: {} });
    const run = await mount(lipSyncConfig({ minSeconds: 3.5, maxSeconds: 9.5 }, { minSeconds: 0.5, maxSeconds: 10 }), onRunVideo);
    expectRefused(run, onRunVideo, t('canvas.miniTool.videoUI.lipSyncDurationRange', { min: 3.5, max: 9.5, duration: 3 }));
  });

  it('refuses a [0, 3] source range longer than tracking accepts and names the tracking range', async () => {
    const onRunVideo = vi.fn().mockResolvedValue({ kind: 'done', result: {} });
    const run = await mount(lipSyncConfig({ minSeconds: 1, maxSeconds: 10 }, { minSeconds: 0.75, maxSeconds: 2.25 }), onRunVideo);
    expectRefused(run, onRunVideo, t('canvas.miniTool.videoUI.lipSyncTrackingRange', { min: 0.75, max: 2.25, length: 3 }));
  });

  // Restore DD web row 75: a provider binding without a maximum reject gives no maximum; only the minimum is judged.
  it('runs a 3 s result on a model without a maximum and refuses one below its minimum', async () => {
    const onRunVideo = vi.fn().mockResolvedValue({ kind: 'done', result: {} });
    const run = await mount(lipSyncConfig({ minSeconds: 1, maxSeconds: null }, { minSeconds: 0.5, maxSeconds: null }), onRunVideo);
    expect(run).not.toHaveAttribute('aria-disabled', 'true');
    act(() => run.click());
    expect(onRunVideo).toHaveBeenCalledOnce();
  });

  it('refuses a 3 s result below the minimum of a model without a maximum, naming the minimum', async () => {
    const onRunVideo = vi.fn().mockResolvedValue({ kind: 'done', result: {} });
    const run = await mount(lipSyncConfig({ minSeconds: 3.5, maxSeconds: null }, { minSeconds: 0.5, maxSeconds: null }), onRunVideo);
    expectRefused(run, onRunVideo, expect.stringContaining('3.5'));
  });

  // inner#2403: an old draft that named another model is judged on, and runs on, the configured model.
  it('runs an old draft naming another model on the configured model\'s range', async () => {
    const onRunVideo = vi.fn().mockResolvedValue({ kind: 'done', result: {} });
    const run = await mount(WIDE, onRunVideo, 'veed-lipsync');
    expect(run).not.toHaveAttribute('aria-disabled', 'true');
    act(() => run.click());
    expect(toast.warning).not.toHaveBeenCalled();
    expect(onRunVideo).toHaveBeenCalledOnce();
  });
});

// inner#2466: 41 frames at 24 fps last 1.7083333333333333 s, and a German reads 1.708 as thousands.
describe('the seconds a refusal names', () => {
  const FRAMES_41 = 41 / 24;
  const at24: VideoToolPresentation = { ...presentation, grid: { fps: { numerator: 24, denominator: 1 }, frameCount: 120 } };

  it.each([
    ['the result', 'de', lipSyncConfig({ minSeconds: 2.5, maxSeconds: 60 }, { minSeconds: 0.5, maxSeconds: 10 }), ['2,5', '60', '1,708']],
    ['the result', 'en', lipSyncConfig({ minSeconds: 2.5, maxSeconds: 60 }, { minSeconds: 0.5, maxSeconds: 10 }), ['2.5', '60', '1.708']],
    ['the tracked range', 'de', lipSyncConfig({ minSeconds: 1, maxSeconds: 10 }, { minSeconds: 2.5, maxSeconds: 60 }), ['2,5', '60', '1,708']],
    ['the tracked range', 'en', lipSyncConfig({ minSeconds: 1, maxSeconds: 10 }, { minSeconds: 2.5, maxSeconds: 60 }), ['2.5', '60', '1.708']],
  ])('of %s have at most three decimals, as %s writes them', async (_of, locale, limits, numbers) => {
    act(() => { setLocale(locale); });
    const onRunVideo = vi.fn().mockResolvedValue({ kind: 'done', result: {} });
    const run = await mount(limits, onRunVideo, undefined, { audioSeconds: FRAMES_41 }, at24);
    act(() => run.click());
    expect(onRunVideo).not.toHaveBeenCalled();
    expect(toast.warning).toHaveBeenCalledOnce();
    expect(String(vi.mocked(toast.warning).mock.calls[0]![0]).match(/\d+(?:[.,]\d+)*/g)).toEqual(numbers);
  });
});

// The video lasts 5 s. Cut off drops what lies past its end, so a dialogue starting there would be paid for and never heard.
describe('a dialogue starting past the video\'s end', () => {
  it.each([5, 99])('at %s s is said under its row and does not run while the result is cut off there', async (startTime) => {
    const onRunVideo = vi.fn().mockResolvedValue({ kind: 'done', result: {} });
    const run = await mount(WIDE, onRunVideo, undefined, { startTime });
    expect(screen.getByText('Enter a time of 4.99 s or earlier, before the video ends.')).toBeInTheDocument();
    act(() => run.click());
    expect(onRunVideo).not.toHaveBeenCalled();
  });

  it.each([{ startTime: 4.9 }, { startTime: 5, syncMode: 'loop' as const }])('runs where it is heard: %o', async (over) => {
    const onRunVideo = vi.fn().mockResolvedValue({ kind: 'done', result: {} });
    const run = await mount(WIDE, onRunVideo, undefined, over);
    expect(screen.queryByText(/before the video ends/)).toBeNull();
    act(() => run.click());
    expect(onRunVideo).toHaveBeenCalledOnce();
  });
});

describe('people identification is platform funded (§13.4 people payer row; frames-split §5.5)', () => {
  it('charges people identification to the platform', () => {
    expect(miniToolChargeTo('people')).toBe('platform');
  });

  it('says Free beside the identify button and asks for no analysis quote', async () => {
    await mount(WIDE, vi.fn().mockResolvedValue({ kind: 'done', result: {} }));
    expect(screen.getByTestId('video-identify-people')).toHaveTextContent(t('canvas.miniTool.panel.free'));
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
    expect(miniToolAnalysesApi.quote).not.toHaveBeenCalled();
  });
});
