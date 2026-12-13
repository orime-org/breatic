// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * inner#2047 execution design §13.5 panel row (frames-split §7.12 last paragraph, line 672; restore DD transitions web row
 * `useInputPresentations` / `worstVideoToolPanelState`): the transitions panel derives each input's state on its own with
 * `deriveVideoToolPanelState` and shows the worst of the current video and the picked input through
 * `worstVideoToolPanelState`, in the order unsupported, retryable, waiting-presentation, usable. A picked input that is not
 * usable keeps Run unavailable and shows its state the way the current video's does, and a retryable input's Retry
 * (`canvas.task.action.retry`) repairs that input.
 *
 * Restored from `614229d2a6^` onto main's panel: the draft is bound to the selected version, the clips' in/out are grid
 * frames of each clip's own grid, and the Retry label is the task row's.
 */

import * as React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ReactFlowProvider } from '@xyflow/react';
import { act, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@web/lib/toast', () => ({
  toast: { error: vi.fn(), warning: vi.fn(), success: vi.fn(), info: vi.fn() },
}));
vi.mock('@web/spaces/canvas/_shared/NodePanelMount', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  NodePanelMount: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));
vi.mock('@web/spaces/canvas/video-presentation/video-presentation-query', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  repairVideoPresentation: vi.fn().mockReturnValue(new Promise(() => undefined)),
}));
vi.mock('@web/spaces/canvas/video-presentation/use-canvas-video-bindings', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown> & { worstVideoToolPanelState:(inputs: readonly { state: string }[]) => { state: string } }>();
  return { ...actual, worstVideoToolPanelState: vi.fn(actual.worstVideoToolPanelState) };
});
// The GL preview is not under test; jsdom cannot draw it.
vi.mock('@web/spaces/canvas/mini-tool/video/VideoTimelinePreview', async (importOriginal) => ({ ...(await importOriginal<Record<string, unknown>>()), VideoTimelinePreview: () => null }));

import { t, type VideoPresentationResponse } from '@breatic/shared';
import type { VideoToolDraftById } from '@breatic/shared/mini-tools';
import { VideoToolPanelContainer, type VideoToolPresentation } from '../video/VideoToolPanelContainer';
import { createVideoToolDraft } from '../video/video-tool-edit';
import { CanvasContext } from '../../canvas-context';
import { addNode, getCanvasUndoManager, nodeDataMap, type CanvasNodeView } from '@web/data/yjs/canvas-space';
import { commitVideoToolDraft } from '@web/data/yjs/video-tool-drafts';
import { docName, getDoc, destroyDoc } from '@web/data/yjs/manager';
import { miniToolsApi } from '@web/data/api/mini-tools';
import { canvasSessions } from '@web/stores/canvas-session';
import { TooltipProvider } from '@web/components/ui/tooltip';
import { repairVideoPresentation, videoPresentationQuery } from '@web/spaces/canvas/video-presentation/video-presentation-query';
import { worstVideoToolPanelState } from '@web/spaces/canvas/video-presentation/use-canvas-video-bindings';
import { presentedBinding, presentedPreparation, presentedResponse, seedUsablePresentation } from '@web/test-utils/video-presentation';

const projectId = '70000000-0000-4000-8000-000000000001'; const spaceId = '80000000-0000-4000-8000-000000000001'; const nodeId = '10000000-0000-4000-8000-000000000001';
const sourceURL = 'https://assets.example.test/canonical.webm';
const inputURL = 'https://assets.example.test/second.webm';
const COVER = 'https://assets.example.test/cover.jpg';
const mediaInfo = { width: 160, height: 240, duration: 4, mimeType: 'video/webm' };
// The selected version's grid at 25 fps.
const grid = { fps: { numerator: 25, denominator: 1 }, frameCount: 100 };
const presentationRef = { source: { toolInputId: 'd'.repeat(64), planSha256: 'f'.repeat(64) } };
const ready: VideoToolPresentation = { grid, status: 'ready', sourceURL, sourceEpoch: 1, seekEpoch: 1, presentedTime: 0, panelState: 'usable', presentationRef };

/**
 * Mounts the transitions panel with a picked input whose presentation read is the one given.
 * @param input - The picked input's presentation read, or 'usable' for a usable one.
 * @returns Nothing.
 */
function mount(input: VideoPresentationResponse | 'usable'): void {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  if (input === 'usable') seedUsablePresentation(client, projectId, inputURL);
  else client.setQueryData(videoPresentationQuery({ projectId, canonicalURL: inputURL, active: true }).queryKey, input);
  const doc = getDoc(docName.canvasSpace(projectId, spaceId));
  addNode(projectId, spaceId, { id: nodeId, type: 'video', position: { x: 0, y: 0 }, data: { content: sourceURL, name: 'Source', locked: false, createdAt: 0, createdBy: 'test', attachments: [] } });
  const initial = createVideoToolDraft('video.transitions', { nodeId, canonicalURL: sourceURL, mediaInfo }, presentationRef, grid.frameCount);
  const second = { inputId: '60000000-0000-4000-8000-000000000002', url: inputURL, mediaInfo: { ...mediaInfo, duration: 3 } };
  // The picked clip's in and out are frames of its own 25 fps grid (75 frames, 3 s).
  const draft: VideoToolDraftById['video.transitions'] = { ...initial, inputs: [...initial.inputs, second],
    params: { clips: [...initial.params.clips, { clipId: '50000000-0000-4000-8000-000000000002', inputId: second.inputId, in: 0, out: 75, transition: { kind: 'cut', duration: 0 } }] } };
  commitVideoToolDraft(doc, nodeId, 'video.transitions', draft);
  canvasSessions.of(spaceId).getState().openMiniTool(nodeId, 'video.transitions', { sourceContent: sourceURL, params: {} });
  const node: CanvasNodeView = { id: nodeId, type: 'video', position: { x: 0, y: 0 }, data: { handling: false, content: sourceURL, coverUrl: COVER, ...mediaInfo } };
  const proposed: object = { nodes: [node] };
  render(<QueryClientProvider client={client}><TooltipProvider><CanvasContext.Provider value={{ projectId, spaceId, readOnly: false, myRole: 'editor', caretProvider: null }}><ReactFlowProvider><VideoToolPanelContainer nodeId={nodeId} toolId='video.transitions' node={node} presentation={ready} onRunVideo={vi.fn().mockResolvedValue({ kind: 'done', result: {} })} {...proposed} /></ReactFlowProvider></CanvasContext.Provider></TooltipProvider></QueryClientProvider>);
}

const binding = presentedBinding(inputURL);

/**
 * Every state the panel ranked through `worstVideoToolPanelState`, flattened.
 * @returns The states.
 */
function rankedStates(): string[] {
  return vi.mocked(worstVideoToolPanelState).mock.calls.flatMap(([inputs]) => inputs.map((input) => input.state));
}

beforeEach(() => { vi.clearAllMocks(); });
afterEach(() => { destroyDoc(docName.canvasSpace(projectId, spaceId)); canvasSessions.of(spaceId).getState().closeActivePanel(); vi.restoreAllMocks(); });

describe('the transitions panel shows its worst input (§13.5 panel row; frames-split §7.12)', () => {
  it('ranks the current video and the picked input together through worstVideoToolPanelState', () => {
    mount(presentedResponse(binding, { preparation: presentedPreparation('too_long') }));
    expect(worstVideoToolPanelState).toHaveBeenCalled();
    expect(rankedStates()).toEqual(expect.arrayContaining(['usable', 'unsupported']));
  });

  it('shows an unsupported input as unsupported and keeps Run unavailable', () => {
    mount(presentedResponse(binding, { preparation: presentedPreparation('probe_invalid') }));
    expect(screen.getByText(t('canvas.miniTool.videoUI.ledgerUnsupported'))).toBeInTheDocument();
    expect(screen.getByTestId('mini-tool-run')).toBeDisabled();
  });

  it('shows a retryable input with a Retry that repairs that input', async () => {
    mount(presentedResponse(binding, { preparation: presentedPreparation('expired') }));
    expect(screen.getByText(t('canvas.miniTool.videoUI.preparationFailed'))).toBeInTheDocument();
    expect(screen.getByTestId('mini-tool-run')).toBeDisabled();
    act(() => screen.getByRole('button', { name: t('canvas.task.action.retry') }).click());
    await waitFor(() => expect(repairVideoPresentation).toHaveBeenCalledOnce());
    expect(vi.mocked(repairVideoPresentation).mock.calls[0]![0]).toMatchObject({ projectId, canonicalURL: inputURL });
  });

  it('shows an input still being prepared as waiting', () => {
    mount(presentedResponse(binding, { preparation: presentedPreparation(null) }));
    expect(screen.getByText(t('canvas.miniTool.videoUI.preparingVideo'))).toBeInTheDocument();
    expect(screen.getByTestId('mini-tool-run')).toBeDisabled();
  });

  it('runs once every input is usable', () => {
    mount('usable');
    expect(screen.queryByText(t('canvas.miniTool.videoUI.preparingVideo'))).toBeNull();
    expect(screen.getByTestId('mini-tool-run')).not.toBeDisabled();
  });
});

// The panel's and the Dialog's own tests hand these in; here they come from the node and the server's quote.
describe('what the panel reads for its rows and the Dialog', () => {
  it('a picked video whose node is gone goes by its kind, not its stored file', () => {
    mount('usable');
    const row = screen.getAllByTestId('video-timeline-clip-summary')[1]!;
    expect(row).toHaveTextContent(t('canvas.connection.kindVideo'));
    expect(row).not.toHaveTextContent('second.webm');
  });

  it('shows the current video by its node\'s cover, and the quote beside Export', async () => {
    vi.spyOn(miniToolsApi, 'quotePlannedVideoRun').mockResolvedValue({ credits: 7, ownKey: false });
    mount('usable');
    expect(screen.getAllByTestId('video-timeline-clip-summary')[0]!.querySelector('img')).toHaveAttribute('src', COVER);
    await waitFor(() => expect(screen.getByTestId('mini-tool-credit')).toHaveTextContent('7'), { timeout: 4000 });
    act(() => screen.getByRole('button', { name: t('canvas.miniTool.videoUI.editTimeline') }).click());
    expect(await screen.findByTestId('video-timeline-credit')).toHaveTextContent('7');
  });
});

// Round 8 finding 1 (frames-split §5.4; pick path in VideoToolPanelContainer): a draft applied to new versions keeps a
// junction only while it fits the new grids, the way a pick does, so the draft shown is the one admission takes.
describe('applying a transitions draft to updated videos', () => {
  const old = { toolInputId: '0'.repeat(64), planSha256: '1'.repeat(64) };
  const SECOND = '60000000-0000-4000-8000-000000000002';

  /**
   * Mounts the panel over a draft set on earlier versions of both videos, with a 0.5 s fade before a 10-frame second clip.
   */
  function mountStale(): void {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
    seedUsablePresentation(client, projectId, inputURL);
    const doc = getDoc(docName.canvasSpace(projectId, spaceId));
    addNode(projectId, spaceId, { id: nodeId, type: 'video', position: { x: 0, y: 0 }, data: { content: sourceURL, name: 'Source', locked: false, createdAt: 0, createdBy: 'test', attachments: [] } });
    const initial = createVideoToolDraft('video.transitions', { nodeId, canonicalURL: sourceURL, mediaInfo }, presentationRef, grid.frameCount);
    const host = initial.inputs[0]!.inputId;
    const second = { inputId: SECOND, url: inputURL, mediaInfo: { ...mediaInfo, duration: 3 } };
    // Half of ten frames at 25 fps is 0.2 s, so a 0.5 s fade does not fit the selected grids.
    const draft: VideoToolDraftById['video.transitions'] = { ...initial, inputs: [...initial.inputs, second], presentationRef: { [host]: old, [SECOND]: old },
      params: { clips: [{ ...initial.params.clips[0]!, transition: { kind: 'fade', duration: 0.5 } }, { clipId: '50000000-0000-4000-8000-000000000002', inputId: SECOND, in: 0, out: 10, transition: { kind: 'cut', duration: 0 } }] } };
    commitVideoToolDraft(doc, nodeId, 'video.transitions', draft);
    canvasSessions.of(spaceId).getState().openMiniTool(nodeId, 'video.transitions', { sourceContent: sourceURL, params: {} });
    const node: CanvasNodeView = { id: nodeId, type: 'video', position: { x: 0, y: 0 }, data: { handling: false, content: sourceURL, coverUrl: COVER, ...mediaInfo } };
    const proposed: object = { nodes: [node] };
    render(<QueryClientProvider client={client}><TooltipProvider><CanvasContext.Provider value={{ projectId, spaceId, readOnly: false, myRole: 'editor', caretProvider: null }}><ReactFlowProvider><VideoToolPanelContainer nodeId={nodeId} toolId='video.transitions' node={node} presentation={ready} onRunVideo={vi.fn().mockResolvedValue({ kind: 'done', result: {} })} {...proposed} /></ReactFlowProvider></CanvasContext.Provider></TooltipProvider></QueryClientProvider>);
  }

  /**
   * The transitions draft stored on the node.
   * @returns The draft.
   */
  function storedDraft(): VideoToolDraftById['video.transitions'] {
    return nodeDataMap(getDoc(docName.canvasSpace(projectId, spaceId)), nodeId)!.get('miniToolDraft:video.transitions') as VideoToolDraftById['video.transitions'];
  }

  it('makes a fade that no longer fits a Cut, in the same write that binds the new versions, undone in one step', async () => {
    mountStale();
    const name = docName.canvasSpace(projectId, spaceId);
    const undo = getCanvasUndoManager(getDoc(name), name);
    undo.stopCapturing();
    expect(screen.getByTestId('video-tool-stale')).toBeInTheDocument();
    act(() => screen.getByRole('button', { name: t('canvas.miniTool.videoUI.applyToVideo') }).click());
    await waitFor(() => expect(screen.queryByTestId('video-tool-stale')).toBeNull());
    const applied = storedDraft();
    expect(applied.params.clips[0]!.transition).toEqual({ kind: 'cut', duration: 0 });
    expect(applied.presentationRef?.[SECOND]).toEqual({ toolInputId: 'd'.repeat(64), planSha256: 'f'.repeat(64) });
    act(() => { undo.undo(); });
    const undone = storedDraft();
    expect(undone.params.clips[0]!.transition).toEqual({ kind: 'fade', duration: 0.5 });
    expect(undone.presentationRef?.[SECOND]).toEqual(old);
  });
});
