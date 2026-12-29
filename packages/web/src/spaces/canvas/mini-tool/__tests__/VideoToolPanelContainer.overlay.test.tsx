// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * inner#2048 (restore DD rows MediaPlayerVideoSnapshot.overlayTarget and the web tests row; frames-split §7.13): the erase
 * panel portals its selection overlay into the node player's overlay host, and a region drawn there is one edit of the
 * stored draft. A draft set on another version of the source is stale: the region it draws stays on that draft and the
 * draft stays stale; after Apply to this video the region lands on the rebound draft.
 *
 * Restored from `614229d2a6^`; the extract-frames gating case of the old file lives on main as
 * `VideoToolPanelContainer.unknown-frame.test.tsx`. Fixture: a 10 s 160x240 source whose selected version's grid is 25 fps,
 * 250 frames; the overlay host measures 160x240.
 */

import * as React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ReactFlowProvider } from '@xyflow/react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('react-moveable', async () => (await import('@web/spaces/timeline/__tests__/helpers/moveable-mock')).moveableModule);
// The erase overlay lays its selection out in its own pixels (160 x 240 here, as the root is measured), which jsdom does not measure.
vi.mock('@web/lib/use-box-size', () => ({ useBoxSize: () => ({ width: 160, height: 240 }) }));
vi.mock('@web/spaces/canvas/_shared/NodePanelMount', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  NodePanelMount: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));
vi.mock('@web/spaces/canvas/mini-tool/video/use-video-frame-thumbnails', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useVideoFrameThumbnails: () => ({ status: 'loading', frames: [] }),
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
import type { MediaSurfaceBinding } from '@web/spaces/canvas/video-presentation/types';

const projectId = 'portal-project'; const spaceId = 'portal-space'; const nodeId = '10000000-0000-4000-8000-000000000001';
const sourceURL = 'https://assets.example.test/canonical.webm';
const mediaInfo = { width: 160, height: 240, duration: 10, mimeType: 'video/webm' };
const source = { nodeId, canonicalURL: sourceURL, mediaInfo };
const grid = { fps: { numerator: 25, denominator: 1 }, frameCount: 250 };
const earlier: MiniToolPresentationRef = { source: { toolInputId: 'a'.repeat(64), planSha256: 'b'.repeat(64) } };
const selected: MiniToolPresentationRef = { source: { toolInputId: 'c'.repeat(64), planSha256: 'd'.repeat(64) } };
const PARAMS: VideoToolDraftById['video.erase']['params'] = { range: { start: 0, end: 50 }, anchor: { frameIndex: 0 }, region: { box: null, points: [] }, trackingPrompt: '' };
// The box a drag from (16, 48) to (96, 192) draws on the 160x240 host.
const DRAWN = { x: 0.1, y: 0.2, width: 0.5, height: 0.6 };

let target: HTMLElement | null = null;
afterEach(() => { target?.remove(); target = null; destroyDoc(docName.canvasSpace(projectId, spaceId)); canvasSessions.of(spaceId).getState().closeActivePanel(); vi.restoreAllMocks(); });

/**
 * Mounts the erase panel with its overlay host, over a draft stored on the given version.
 * @param boundTo - The version the stored draft was set on.
 * @returns The stored draft.
 */
function mount(boundTo: MiniToolPresentationRef): VideoToolDraftById['video.erase'] {
  const doc = getDoc(docName.canvasSpace(projectId, spaceId));
  addNode(projectId, spaceId, { id: nodeId, type: 'video', position: { x: 0, y: 0 }, data: { content: sourceURL, name: 'Source', locked: false, createdAt: 0, createdBy: 'test', attachments: [] } });
  const draft = { ...createVideoToolDraft('video.erase', source, boundTo), params: PARAMS } as VideoToolDraftById['video.erase'];
  commitVideoToolDraft(doc, nodeId, 'video.erase', draft);
  canvasSessions.of(spaceId).getState().openMiniTool(nodeId, 'video.erase', { sourceContent: sourceURL, params: {} });
  target = document.createElement('div'); document.body.append(target);
  const element = document.createElement('video'); const surface = document.createElement('canvas');
  const frame = { sourceKey: 'canonical-key', sourceEpoch: 1, seekEpoch: 3, mediaTime: 0.4, surface };
  const binding: MediaSurfaceBinding = { sourceKey: frame.sourceKey, sourceEpoch: 1, element, surface, container: target, original: { width: 160, height: 240, duration: 10 },
    getSeekEpoch: () => 3, getPresentedFrame: () => frame, seek: vi.fn(), play: vi.fn().mockResolvedValue(undefined), pause: vi.fn(), onDrawn: () => () => undefined, repaint: () => false };
  const presentation = { grid, status: 'ready', sourceURL, sourceEpoch: 1, seekEpoch: 3, presentedTime: 0.4, presentationRef: selected } as VideoToolPresentation;
  const node: CanvasNodeView = { id: nodeId, type: 'video', position: { x: 0, y: 0 }, data: { handling: false, content: sourceURL, ...mediaInfo } };
  // `overlayTarget` is the node player's overlay host the restored panel portals its selection overlay into.
  const proposed: object = { overlayTarget: target, nodes: [node] };
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><TooltipProvider><CanvasContext.Provider value={{ projectId, spaceId, readOnly: false, myRole: 'editor', caretProvider: null }}><ReactFlowProvider><VideoToolPanelContainer nodeId={nodeId} toolId='video.erase' node={node} presentation={presentation} binding={binding} onRunVideo={vi.fn()} maxOutputs={1} {...proposed} /></ReactFlowProvider></CanvasContext.Provider></TooltipProvider></QueryClientProvider>);
  return draft;
}

/**
 * The overlay, checked to sit in the host and outside the panel, measured as the host lays it out.
 * @returns The overlay.
 */
function overlayInHost(): HTMLElement {
  const overlay = screen.getByTestId('video-tool-node-overlay');
  expect(target!.contains(overlay)).toBe(true);
  expect(screen.getByTestId('mini-tool-panel').contains(overlay)).toBe(false);
  vi.spyOn(overlay, 'getBoundingClientRect').mockReturnValue({ x: 0, y: 0, left: 0, top: 0, right: 160, bottom: 240, width: 160, height: 240, toJSON: () => ({}) } as DOMRect);
  return overlay;
}

/**
 * Draws a box on the overlay's region gesture, from (16, 48) to (96, 192).
 * @param before - Checked after the move and before the pointer is released.
 */
function drawBox(before?: () => void): void {
  const gesture = screen.getByTestId('video-tool-region-layer');
  fireEvent.pointerDown(gesture, { pointerId: 1, button: 0, clientX: 16, clientY: 48 });
  fireEvent.pointerMove(gesture, { pointerId: 1, clientX: 96, clientY: 192 });
  before?.();
  act(() => fireEvent.pointerUp(gesture, { pointerId: 1 }));
}

/**
 * The stored erase draft as the selected version reads it.
 * @returns The reading.
 */
function stored(): ReturnType<typeof readVideoToolDraft<'video.erase'>> {
  return readVideoToolDraft(getDoc(docName.canvasSpace(projectId, spaceId)), nodeId, 'video.erase', selected);
}

describe('the erase selection overlay in the node display', () => {
  it('portals the region gesture into the overlay host and commits the drawn box to the same draft once', () => {
    const draft = mount(selected);
    overlayInHost();
    drawBox(() => expect(stored()).toEqual({ state: 'supported', draft }));
    const reading = stored();
    if (reading.state !== 'supported') throw new Error('Expected a current erase draft');
    expect(reading.draft.draftId).toBe(draft.draftId);
    expect(reading.draft.revision).not.toBe(draft.revision);
    expect(reading.draft.params.region).toEqual({ box: DRAWN, points: [] });
    expect(reading.draft.params.range).toEqual(PARAMS.range);
  });
});

describe('the overlay on a stale erase draft (frames-split §7.13; restore DD web tests row)', () => {
  it('keeps the drawn box on the stale draft, which stays stale and cannot be tracked', () => {
    const draft = mount(earlier);
    expect(screen.getByTestId('video-tool-stale')).toHaveTextContent(t('canvas.miniTool.videoUI.videoUpdated'));
    overlayInHost();
    drawBox();
    const reading = stored();
    expect(reading.state).toBe('stale');
    if (reading.state !== 'stale') throw new Error('Expected a stale erase draft');
    expect(reading.draft.draftId).toBe(draft.draftId);
    expect(reading.draft.presentationRef).toEqual(earlier);
    expect(reading.draft.params.region).toEqual({ box: DRAWN, points: [] });
    expect(screen.getByRole('button', { name: new RegExp(t('canvas.miniTool.videoUI.trackObject')) })).toBeDisabled();
  });

  it('commits the drawn box to the rebound draft after Apply to this video', () => {
    const draft = mount(earlier);
    fireEvent.click(screen.getByRole('button', { name: t('canvas.miniTool.videoUI.applyToVideo') }));
    const rebound = stored();
    if (rebound.state !== 'supported') throw new Error('Expected the draft rebound to the selected version');
    expect(rebound.draft.draftId).not.toBe(draft.draftId);
    expect(screen.queryByTestId('video-tool-stale')).toBeNull();
    overlayInHost();
    drawBox();
    const reading = stored();
    if (reading.state !== 'supported') throw new Error('Expected a current erase draft');
    expect(reading.draft.draftId).toBe(rebound.draft.draftId);
    expect(reading.draft.presentationRef).toEqual(selected);
    expect(reading.draft.params.region).toEqual({ box: DRAWN, points: [] });
  });
});
