// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * inner#1306 execution design §10.3 overlay paragraph: once tracked, the selection box follows the object on the frame the
 * node shows. The panel re-renders only on pause and seek, so while the source plays the box reads the live clock every
 * animation frame, as the playback strip does (`useShownTime`), and moves to the tracked box of the frame playing now.
 *
 * Fixture: a 10 s 160x240 source on a 25 fps grid of 250 frames; the erase range is frames [0, 50) and its completed
 * tracking's RLE is 3x2 per frame: frames 0–9 hold the object at column 1 (box x 1/3), later frames at column 2 (x 2/3).
 */

import * as React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ReactFlowProvider } from '@xyflow/react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('react-moveable', async () => (await import('@web/spaces/timeline/__tests__/helpers/moveable-mock')).moveableModule);
// The erase overlay lays its selection out in its own pixels (300 x 300 here, as the root is measured), which jsdom does not measure.
vi.mock('@web/lib/use-box-size', () => ({ useBoxSize: () => ({ width: 300, height: 300 }) }));
vi.mock('@web/spaces/canvas/_shared/NodePanelMount', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  NodePanelMount: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));
vi.mock('@web/spaces/canvas/mini-tool/video/use-video-frame-thumbnails', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useVideoFrameThumbnails: () => ({ status: 'loading', frames: [] }),
}));
/** The one export of the controls module the render counter wraps. */
type ControlsModule = { VideoToolControls: (props: object) => React.JSX.Element };
// Counts the panel's own renders: the controls re-render only when the panel does, their strip keeps its own clock state.
const panelRenders = vi.hoisted(() => ({ count: 0 }));
vi.mock('@web/spaces/canvas/mini-tool/video/VideoToolControls', async (importOriginal) => {
  const actual: ControlsModule = await importOriginal();
  return { ...actual, VideoToolControls: (props: object) => { panelRenders.count += 1; return actual.VideoToolControls(props); } };
});

import { fingerprintMiniToolAnalysisInput, projectMiniToolAnalysisInput, type MiniToolAnalysisRecord, type MiniToolPresentationRef, type VideoToolDraftById } from '@breatic/shared/mini-tools';
import { VideoToolPanelContainer, type VideoToolPresentation } from '../video/VideoToolPanelContainer';
import { createVideoToolDraft } from '../video/video-tool-edit';
import { CanvasContext } from '../../canvas-context';
import { addNode, type CanvasNodeView } from '@web/data/yjs/canvas-space';
import { commitVideoToolAnalysisRef, commitVideoToolDraft } from '@web/data/yjs/video-tool-drafts';
import { docName, getDoc, destroyDoc } from '@web/data/yjs/manager';
import { canvasSessions } from '@web/stores/canvas-session';
import { TooltipProvider } from '@web/components/ui/tooltip';
import { miniToolAnalysesApi } from '@web/data/api/mini-tool-analyses';
import type { MediaSurfaceBinding } from '@web/spaces/canvas/video-presentation/types';

const projectId = 'tracked-play-project'; const spaceId = 'tracked-play-space'; const nodeId = '10000000-0000-4000-8000-000000000001';
const sourceURL = 'https://assets.example.test/canonical.webm';
const rleURL = 'https://assets.example.test/tracked.json';
const mediaInfo = { width: 160, height: 240, duration: 10, mimeType: 'video/webm' };
const source = { nodeId, canonicalURL: sourceURL, mediaInfo };
const grid = { fps: { numerator: 25, denominator: 1 }, frameCount: 250 };
const selected: MiniToolPresentationRef = { source: { toolInputId: 'c'.repeat(64), planSha256: 'd'.repeat(64) } };
const PARAMS: VideoToolDraftById['video.erase']['params'] = { range: { start: 0, end: 50 }, anchor: { frameIndex: 0 }, region: { box: { x: 0.1, y: 0.1, width: 0.3, height: 0.3 }, points: [] }, trackingPrompt: '' };
// COCO counts on 2x3 (column-major, background first): "213" is the object at row 0, column 1; "411" at row 0, column 2.
const COUNTS = Array.from({ length: 50 }, (_, frame) => (frame < 10 ? '213' : '411'));

let target: HTMLElement | null = null;
let frames: Map<number, FrameRequestCallback>;
let nextFrame: number;

beforeEach(() => {
  frames = new Map(); nextFrame = 1;
  vi.stubGlobal('requestAnimationFrame', vi.fn((callback: FrameRequestCallback) => { const id = nextFrame++; frames.set(id, callback); return id; }));
  vi.stubGlobal('cancelAnimationFrame', vi.fn((id: number) => { frames.delete(id); }));
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL): Promise<Response> => {
    const url = input instanceof Request ? input.url : String(input);
    if (url !== rleURL) throw new Error(`Unexpected fetch ${url}`);
    return new Response(JSON.stringify(COUNTS), { headers: { 'Content-Type': 'application/json' } });
  }));
});
afterEach(() => { target?.remove(); target = null; destroyDoc(docName.canvasSpace(projectId, spaceId)); canvasSessions.of(spaceId).getState().closeActivePanel(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

/**
 * Runs the pending animation frames once.
 */
function tick(): void {
  const pending = [...frames.values()];
  frames.clear();
  act(() => { for (const callback of pending) callback(0); });
}

/**
 * Mounts the erase panel over a draft with its completed tracking, the node's player paused at `clock.mediaTime`.
 * @param clock - The player's presented time, which the test moves.
 * @param clock.mediaTime - The presented frame's media time.
 * @returns The player's element and a setter for its paused state.
 */
async function mount(clock: { mediaTime: number }): Promise<{ element: HTMLVideoElement; setPaused: (paused: boolean) => void }> {
  const doc = getDoc(docName.canvasSpace(projectId, spaceId));
  addNode(projectId, spaceId, { id: nodeId, type: 'video', position: { x: 0, y: 0 }, data: { content: sourceURL, name: 'Source', locked: false, createdAt: 0, createdBy: 'test', attachments: [] } });
  const draft = { ...createVideoToolDraft('video.erase', source, selected), params: PARAMS } as VideoToolDraftById['video.erase'];
  commitVideoToolDraft(doc, nodeId, 'video.erase', draft);
  const profile = { id: 'sam3-video-rle', version: '1', weightsHash: null, params: { default_prompt: 'object' } };
  const analysisInput = projectMiniToolAnalysisInput({ kind: 'tracked_mask', source: draft.source, params: draft.params, profile });
  const inputFingerprint = await fingerprintMiniToolAnalysisInput(analysisInput);
  const analysisRunId = '40000000-0000-4000-8000-000000000001';
  const identity = { schemaVersion: 1, draftId: draft.draftId, revision: draft.revision, analysisRunId, acceptedAt: '2026-11-07T00:00:00.000001Z',
    binding: { assetId: '50000000-0000-4000-8000-000000000001', contentHash: 'a'.repeat(64), canonicalURL: sourceURL, kind: 'video', mediaInfo },
    analysisInput, inputFingerprint, kind: 'tracked_mask' };
  const record = { ...identity, status: 'completed', error: null, usage: [], artifactUnavailable: false,
    result: { ...identity, width: 3, height: 2, frameCount: 50, fps: grid.fps, anchor: draft.params.anchor, regionFingerprint: 'e'.repeat(64),
      artifactRefs: [{ role: 'rle', assetId: '60000000-0000-4000-8000-000000000001', canonicalURL: rleURL, contentHash: 'b'.repeat(64), kind: 'document', mimeType: 'text/plain', size: 2048, frameMetadata: null }] } } as unknown as MiniToolAnalysisRecord;
  vi.spyOn(miniToolAnalysesApi, 'get').mockResolvedValue(record);
  commitVideoToolAnalysisRef(doc, nodeId, { version: 1, toolId: 'video.erase', kind: 'tracked_mask', draftId: draft.draftId, analysisRunId, inputFingerprint });
  canvasSessions.of(spaceId).getState().openMiniTool(nodeId, 'video.erase', { sourceContent: sourceURL, params: {} });
  target = document.createElement('div'); document.body.append(target);
  const element = document.createElement('video'); const surface = document.createElement('canvas');
  let paused = true;
  Object.defineProperty(element, 'paused', { configurable: true, get: () => paused });
  const presented = (): { sourceKey: string; sourceEpoch: number; seekEpoch: number; mediaTime: number; surface: HTMLCanvasElement } => ({ sourceKey: 'canonical-key', sourceEpoch: 1, seekEpoch: 3, mediaTime: clock.mediaTime, surface });
  const binding: MediaSurfaceBinding = { sourceKey: 'canonical-key', sourceEpoch: 1, element, surface, container: target, original: { width: 160, height: 240, duration: 10 },
    getSeekEpoch: () => 3, getPresentedFrame: presented, seek: vi.fn(), play: vi.fn().mockResolvedValue(undefined), pause: vi.fn(), onDrawn: () => () => undefined, repaint: () => false };
  const presentation = { grid, status: 'ready', sourceURL, sourceEpoch: 1, seekEpoch: 3, presentedTime: clock.mediaTime, getPresentedFrame: presented, presentationRef: selected } as VideoToolPresentation;
  const node: CanvasNodeView = { id: nodeId, type: 'video', position: { x: 0, y: 0 }, data: { handling: false, content: sourceURL, ...mediaInfo } };
  const proposed: object = { overlayTarget: target, nodes: [node] };
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><TooltipProvider><CanvasContext.Provider value={{ projectId, spaceId, readOnly: false, myRole: 'editor', caretProvider: null }}><ReactFlowProvider><VideoToolPanelContainer nodeId={nodeId} toolId='video.erase' node={node} presentation={presentation} binding={binding} onRunVideo={vi.fn()} maxOutputs={1} {...proposed} /></ReactFlowProvider></CanvasContext.Provider></TooltipProvider></QueryClientProvider>);
  return { element, setPaused: (value) => { paused = value; } };
}

/**
 * The left edge of the box the overlay shows.
 * @returns Its CSS left.
 */
function boxLeft(): string {
  return screen.getByTestId('video-tool-region-rect').style.left;
}

describe('the tracked box while the source plays (execution design §10.3)', () => {
  it('moves to the tracked box of the frame playing now, read from the live clock every animation frame', async () => {
    const clock = { mediaTime: 0.2 };
    const { element, setPaused } = await mount(clock);
    // Paused on frame 5: the object at column 1.
    await vi.waitFor(() => expect(boxLeft()).toBe(`${(1 / 3) * 300}px`));
    setPaused(false);
    fireEvent(element, new Event('play'));
    // Playing on to 1 s, frame 25: the object at column 2, with nothing else re-rendering the panel.
    clock.mediaTime = 1;
    tick();
    tick();
    expect(boxLeft()).toBe(`${(2 / 3) * 300}px`);
  });

  it('follows playback without re-rendering the panel every animation frame', async () => {
    const clock = { mediaTime: 0.2 };
    const { element, setPaused } = await mount(clock);
    await vi.waitFor(() => expect(boxLeft()).toBe(`${(1 / 3) * 300}px`));
    setPaused(false);
    fireEvent(element, new Event('play'));
    tick();
    const before = panelRenders.count;
    for (const mediaTime of [0.6, 1, 1.4]) { clock.mediaTime = mediaTime; tick(); }
    expect(boxLeft()).toBe(`${(2 / 3) * 300}px`);
    expect(panelRenders.count).toBe(before);
  });
});
