// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * inner#2048 execution design §12.6 erase draft rebind row (frames-split §7.13 stale × Rebind; same handling as the split
 * cuts outside the grid, `VideoToolPanelContainer.tsx:368-377`): an erase draft set on another version of the source is
 * stale. Apply to this video binds it to the selected version, unless on the selected version's grid the range ends past
 * the frame count or the anchor is not below it; then the draft stays stale, `settingsOutOfRange` shows as a warning and
 * the Start and End fields are marked invalid. While stale, neither Track selection nor Run starts anything.
 *
 * Fixture: a 5 s 960x540 source; the selected version's grid is 25 fps, 125 frames.
 */

import * as React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ReactFlowProvider } from '@xyflow/react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@web/lib/toast', () => ({
  toast: { error: vi.fn(), warning: vi.fn(), success: vi.fn(), info: vi.fn() },
}));
vi.mock('@web/spaces/canvas/_shared/NodePanelMount', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  NodePanelMount: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));

import { t } from '@breatic/shared';
import type { MiniToolPresentationRef, VideoToolDraftById } from '@breatic/shared/mini-tools';
import { VideoToolPanelContainer, type VideoToolPresentation } from '../video/VideoToolPanelContainer';
import { createVideoToolDraft } from '../video/video-tool-edit';
import { CanvasContext } from '../../canvas-context';
import { addNode, type CanvasNodeView } from '@web/data/yjs/canvas-space';
import { commitVideoToolDraft, readVideoToolDraft } from '@web/data/yjs/video-tool-drafts';
import { docName, getDoc, destroyDoc } from '@web/data/yjs/manager';
import { canvasSessions } from '@web/stores/canvas-session';
import { TooltipProvider } from '@web/components/ui/tooltip';
import { toast } from '@web/lib/toast';

const projectId = 'erase-rebind-project'; const spaceId = 'erase-rebind-space'; const nodeId = '10000000-0000-4000-8000-000000000001';
const sourceURL = 'https://assets.example.test/canonical.mp4';
const mediaInfo = { width: 960, height: 540, duration: 5, mimeType: 'video/mp4' };
const source = { nodeId, canonicalURL: sourceURL, mediaInfo };
const grid = { fps: { numerator: 25, denominator: 1 }, frameCount: 125 };
const earlier: MiniToolPresentationRef = { source: { toolInputId: 'a'.repeat(64), planSha256: 'b'.repeat(64) } };
const selected: MiniToolPresentationRef = { source: { toolInputId: 'c'.repeat(64), planSha256: 'd'.repeat(64) } };
const REGION = { box: { x: 0.1, y: 0.1, width: 0.3, height: 0.3 }, points: [] };

/**
 * Mounts the erase panel over a saved draft set on the earlier version.
 * @param params - The saved parameters.
 * @param onRunVideo - The execution entry.
 * @returns The saved draft.
 */
function mount(params: VideoToolDraftById['video.erase']['params'], onRunVideo: () => Promise<unknown> = vi.fn()): VideoToolDraftById['video.erase'] {
  const doc = getDoc(docName.canvasSpace(projectId, spaceId));
  addNode(projectId, spaceId, { id: nodeId, type: 'video', position: { x: 0, y: 0 }, data: { content: sourceURL, name: 'Source', locked: false, createdAt: 0, createdBy: 'test', attachments: [] } });
  const draft = { ...createVideoToolDraft('video.erase', source, earlier), params } as VideoToolDraftById['video.erase'];
  commitVideoToolDraft(doc, nodeId, 'video.erase', draft);
  canvasSessions.of(spaceId).getState().openMiniTool(nodeId, 'video.erase', { sourceContent: sourceURL, params: {} });
  const presentation = { grid, status: 'ready', sourceURL, sourceEpoch: 1, seekEpoch: 1, presentedTime: 0, presentationRef: selected } as VideoToolPresentation;
  const node: CanvasNodeView = { id: nodeId, type: 'video', position: { x: 0, y: 0 }, data: { handling: false, content: sourceURL, ...mediaInfo } };
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><TooltipProvider><CanvasContext.Provider value={{ projectId, spaceId, readOnly: false, myRole: 'editor', caretProvider: null }}><ReactFlowProvider><VideoToolPanelContainer nodeId={nodeId} toolId='video.erase' node={node} presentation={presentation} onRunVideo={onRunVideo} costs={{ execution: '1', analysis: '1' }} maxOutputs={1} /></ReactFlowProvider></CanvasContext.Provider></TooltipProvider></QueryClientProvider>);
  return draft;
}

/**
 * The stored erase draft as the selected version reads it.
 * @returns The reading.
 */
function stored(): ReturnType<typeof readVideoToolDraft> {
  return readVideoToolDraft(getDoc(docName.canvasSpace(projectId, spaceId)), nodeId, 'video.erase', selected);
}

/**
 * Presses Apply to this video.
 */
function apply(): void {
  fireEvent.click(screen.getByRole('button', { name: t('canvas.miniTool.videoUI.applyToVideo') }));
}

beforeEach(() => { vi.clearAllMocks(); });
afterEach(() => { destroyDoc(docName.canvasSpace(projectId, spaceId)); canvasSessions.of(spaceId).getState().closeActivePanel(); vi.restoreAllMocks(); });

describe('a stale erase draft (frames-split §7.13; execution design §12.6)', () => {
  it('says the video was updated and neither tracks nor runs', () => {
    const onRunVideo = vi.fn();
    const draft = mount({ range: { start: 25, end: 75 }, anchor: { frameIndex: 25 }, region: REGION, trackingPrompt: '' }, onRunVideo);
    expect(screen.getByTestId('video-tool-stale')).toHaveTextContent(t('canvas.miniTool.videoUI.videoUpdated'));
    expect(screen.getByRole('button', { name: new RegExp(t('canvas.miniTool.videoUI.trackObject')) })).toBeDisabled();
    const run = screen.getByTestId('mini-tool-run');
    expect(run).toBeDisabled();
    act(() => run.click());
    expect(onRunVideo).not.toHaveBeenCalled();
    expect(stored()).toEqual({ state: 'stale', draft });
  });

  it('rebinds a range and anchor inside the selected grid as a new draft with the same values', () => {
    const draft = mount({ range: { start: 25, end: 75 }, anchor: { frameIndex: 25 }, region: REGION, trackingPrompt: 'car' });
    apply();
    expect(toast.warning).not.toHaveBeenCalled();
    const reading = stored();
    expect(reading).toMatchObject({ state: 'supported', draft: { params: draft.params, presentationRef: selected } });
    if (reading.state !== 'supported') throw new Error('Expected a current draft');
    expect(reading.draft.draftId).not.toBe(draft.draftId);
    expect(screen.queryByTestId('video-tool-stale')).toBeNull();
  });

  it('keeps a range ending past the selected grid stale, says so and marks Start and End', () => {
    const draft = mount({ range: { start: 100, end: 150 }, anchor: { frameIndex: 100 }, region: REGION, trackingPrompt: '' });
    apply();
    expect(toast.warning).toHaveBeenCalledExactlyOnceWith(t('canvas.miniTool.videoUI.settingsOutOfRange'));
    expect(stored()).toEqual({ state: 'stale', draft });
    expect(screen.getByTestId('video-tool-stale')).toBeInTheDocument();
    expect(screen.getByTestId('video-range-start')).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByTestId('video-range-end')).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByTestId('mini-tool-run')).toBeDisabled();
  });

  it('keeps an anchor at the selected grid\'s frame count stale, says so and marks Start and End', () => {
    const draft = mount({ range: { start: 100, end: 125 }, anchor: { frameIndex: 125 }, region: REGION, trackingPrompt: '' });
    // Nothing is marked until Apply finds the anchor outside the selected version (as split's cuts).
    expect(screen.getByTestId('video-range-start')).toHaveAttribute('aria-invalid', 'false');
    expect(screen.getByTestId('video-range-end')).toHaveAttribute('aria-invalid', 'false');
    apply();
    expect(toast.warning).toHaveBeenCalledExactlyOnceWith(t('canvas.miniTool.videoUI.settingsOutOfRange'));
    expect(stored()).toEqual({ state: 'stale', draft });
    expect(screen.getByTestId('video-range-start')).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByTestId('video-range-end')).toHaveAttribute('aria-invalid', 'true');
  });

  it('rebinds once the range is moved back inside the selected grid', () => {
    mount({ range: { start: 100, end: 150 }, anchor: { frameIndex: 100 }, region: REGION, trackingPrompt: '' });
    apply();
    fireEvent.change(screen.getByTestId('video-range-end'), { target: { value: '4.8' } });
    expect(stored()).toMatchObject({ state: 'stale', draft: { params: { range: { start: 100, end: 120 } } } });
    apply();
    expect(toast.warning).toHaveBeenCalledOnce();
    expect(stored()).toMatchObject({ state: 'supported', draft: { params: { range: { start: 100, end: 120 }, anchor: { frameIndex: 100 } }, presentationRef: selected } });
  });
});
