// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * inner#2047 opening lip-sync identifies the people once per draft (tools design §2 item 3; frames-split §4.3): the
 * identification anchors on the frame the player shows, so a panel opened before the player reports one sends nothing yet
 * and sends exactly one identification once the frame is known.
 */

import * as React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ReactFlowProvider } from '@xyflow/react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { t } from '@breatic/shared';
import type { VideoToolDraft } from '@breatic/shared/mini-tools';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@web/spaces/canvas/_shared/NodePanelMount', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  NodePanelMount: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));
vi.mock('@web/spaces/canvas/mini-tool/FilmStrip', () => ({ FilmStrip: () => null }));
vi.mock('@web/lib/toast', () => ({ toast: { error: vi.fn(), warning: vi.fn(), success: vi.fn(), info: vi.fn() } }));

import { toast } from '@web/lib/toast';
import { VideoToolPanelContainer } from '../video/VideoToolPanelContainer';
import { createVideoToolDraft, isOpeningDraft } from '../video/video-tool-edit';
import { CanvasContext } from '../../canvas-context';
import { addNode, nodeDataMap, type CanvasNodeView } from '@web/data/yjs/canvas-space';
import { commitVideoToolDraft } from '@web/data/yjs/video-tool-drafts';
import { docName, getDoc, destroyDoc } from '@web/data/yjs/manager';
import { miniToolAnalysesApi } from '@web/data/api/mini-tool-analyses';
import { canvasSessions } from '@web/stores/canvas-session';
import { resetRunOnceForTests } from '@web/stores/task-actions-in-flight';
import { TooltipProvider } from '@web/components/ui/tooltip';

const projectId = '01000000-0000-4000-8000-000000000012'; const spaceId = '02000000-0000-4000-8000-000000000012';
const nodeId = '10000000-0000-4000-8000-000000000013';
const sourceURL = 'https://assets.example.test/canonical.mp4';
const mediaInfo = { width: 960, height: 540, duration: 5, mimeType: 'video/mp4' };
const source = { nodeId, canonicalURL: sourceURL, mediaInfo };
const grid = { fps: { numerator: 25, denominator: 1 }, frameCount: 125 };
const presentationRef = { source: { toolInputId: 'd'.repeat(64), planSha256: 'f'.repeat(64) } };
const node: CanvasNodeView = { id: nodeId, type: 'video', position: { x: 0, y: 0 }, data: { handling: false, content: sourceURL, ...mediaInfo } };
const lipSync = { model: { minSeconds: 1, maxSeconds: null }, tracking: { minSeconds: 0.5, maxSeconds: null }, maxPeople: 2, maxDialogues: 8 };
const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });

afterEach(() => { destroyDoc(docName.canvasSpace(projectId, spaceId)); canvasSessions.of(spaceId).getState().closeActivePanel(); resetRunOnceForTests(); client.clear(); vi.restoreAllMocks(); vi.clearAllMocks(); });

/**
 * The panel over a presented source whose shown frame is the given media time, or not reported yet.
 * @param presentedTime - The shown frame's media time, or null before the player reports one.
 * @returns The element tree.
 */
function panel(presentedTime: number | null): React.JSX.Element {
  const proposed: object = { nodes: [node], lipSync };
  return <QueryClientProvider client={client}><TooltipProvider><CanvasContext.Provider value={{ projectId, spaceId, readOnly: false, myRole: 'editor', caretProvider: null }}><ReactFlowProvider>
    <VideoToolPanelContainer nodeId={nodeId} toolId='video.lip-sync' node={node} presentation={{ grid, status: 'ready', sourceURL, sourceEpoch: 1, seekEpoch: 1, presentedTime, presentationRef }} {...proposed} />
  </ReactFlowProvider></CanvasContext.Provider></TooltipProvider></QueryClientProvider>;
}

describe('opening lip-sync before the player reports a frame', () => {
  it('sends no identification while the frame is unknown, then exactly one once it is known', async () => {
    const start = vi.spyOn(miniToolAnalysesApi, 'start').mockReturnValue(new Promise(() => undefined));
    vi.spyOn(miniToolAnalysesApi, 'quote').mockReturnValue(new Promise(() => undefined));
    addNode(projectId, spaceId, { id: nodeId, type: 'video', position: { x: 0, y: 0 }, data: { content: sourceURL, name: 'Source', locked: false, createdAt: 0, createdBy: 'test', attachments: [] } });
    commitVideoToolDraft(getDoc(docName.canvasSpace(projectId, spaceId)), nodeId, 'video.lip-sync', createVideoToolDraft('video.lip-sync', source, presentationRef));
    canvasSessions.of(spaceId).getState().openMiniTool(nodeId, 'video.lip-sync', { sourceContent: sourceURL, params: {} });

    const view = render(panel(null));
    await waitFor(() => expect(screen.getByTestId('video-identify-people')).toBeInTheDocument());
    expect(start).not.toHaveBeenCalled();

    view.rerender(panel(0));
    await waitFor(() => expect(start).toHaveBeenCalledTimes(1));
    expect(start.mock.calls[0][0]).toMatchObject({ kind: 'people', params: { anchor: { frameIndex: 0 } } });

    view.rerender(panel(0.4));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(start).toHaveBeenCalledTimes(1);
  });
});

// Undoing a local Agent's step keeps a node whose tool somebody worked in, so a draft says whether anybody did.
describe('a draft nobody has changed', () => {
  it('is still as it opened once the panel identified the people by itself, and no more once the user presses Re-detect', async () => {
    const start = vi.spyOn(miniToolAnalysesApi, 'start').mockReturnValue(new Promise(() => undefined));
    vi.spyOn(miniToolAnalysesApi, 'quote').mockReturnValue(new Promise(() => undefined));
    addNode(projectId, spaceId, { id: nodeId, type: 'video', position: { x: 0, y: 0 }, data: { content: sourceURL, name: 'Source', locked: false, createdAt: 0, createdBy: 'test', attachments: [] } });
    canvasSessions.of(spaceId).getState().openMiniTool(nodeId, 'video.lip-sync', { sourceContent: sourceURL, params: {} });
    const held = (): VideoToolDraft => nodeDataMap(getDoc(docName.canvasSpace(projectId, spaceId)), nodeId)!.get('miniToolDraft:video.lip-sync') as VideoToolDraft;

    render(panel(0.4));
    await waitFor(() => expect(start).toHaveBeenCalledTimes(1));
    expect(held().params).toMatchObject({ anchor: { frameIndex: 10 } });
    expect(isOpeningDraft(held())).toBe(true);

    resetRunOnceForTests();
    fireEvent.click(await screen.findByTestId('video-identify-people'));
    await waitFor(() => expect(isOpeningDraft(held())).toBe(false));
  });
});

// packages/web/AGENTS.md#disabled-controls: Re-detect exists while the player has not reported a frame, but the identification
// anchors on that frame, so a press sends nothing; it says why, as Track selection does, instead of doing nothing silently.
describe('pressing Re-detect before the player reports a frame', () => {
  it('sends nothing and warns that the video is not ready', async () => {
    const start = vi.spyOn(miniToolAnalysesApi, 'start').mockReturnValue(new Promise(() => undefined));
    vi.spyOn(miniToolAnalysesApi, 'quote').mockReturnValue(new Promise(() => undefined));
    addNode(projectId, spaceId, { id: nodeId, type: 'video', position: { x: 0, y: 0 }, data: { content: sourceURL, name: 'Source', locked: false, createdAt: 0, createdBy: 'test', attachments: [] } });
    commitVideoToolDraft(getDoc(docName.canvasSpace(projectId, spaceId)), nodeId, 'video.lip-sync', createVideoToolDraft('video.lip-sync', source, presentationRef));
    canvasSessions.of(spaceId).getState().openMiniTool(nodeId, 'video.lip-sync', { sourceContent: sourceURL, params: {} });

    render(panel(null));
    const redetect = await screen.findByTestId('video-identify-people');
    expect(redetect).toBeEnabled();
    fireEvent.click(redetect);
    expect(start).not.toHaveBeenCalled();
    expect(toast.warning).toHaveBeenCalledExactlyOnceWith(t('canvas.miniTool.videoUI.preparingVideo'));
  });
});
