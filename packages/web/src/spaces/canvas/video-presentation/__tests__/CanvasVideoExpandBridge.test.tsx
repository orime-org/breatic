// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * inner#2048 restore DD row CanvasVideoExpandBridge (canvas design §4 expand row; frames-split §7.13): on the canvas, video
 * expansion keeps the node's video live and the source fixed; dragging the outside background moves the target frame
 * around it (`moveFrame`), and the pointer's release commits the frame to the `video.expand` draft read for the selected
 * version. A draft set on another version is stale: the frame takes no gesture and commits nothing until the user applies
 * it to this video; the rebound draft then takes the gesture.
 *
 * `presentationRef` (the selected version's ref, as the panel reads it) is the prop name this test chose; the bridge sits in
 * the canvas's ViewportPortal as `CanvasSpace` mounts it. Fixture: a
 * 1600x1000 video shown at 400x300 at zoom 1; the frame is twice the source each way, centred.
 */

import * as React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { ViewportPortal } from '@xyflow/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { MiniToolPresentationRef, VideoToolDraftById } from '@breatic/shared/mini-tools';
import { modelsApi } from '@web/data/api';
import { addNode } from '@web/data/yjs/canvas-space';
import { docName, getDoc, destroyDoc } from '@web/data/yjs/manager';
import { commitVideoToolDraft, readVideoToolDraft, rebindVideoToolDraft } from '@web/data/yjs/video-tool-drafts';
import { CanvasContext } from '@web/spaces/canvas/canvas-context';
import { cropCanvas, installLayout } from '@web/spaces/canvas/crop/__tests__/crop-harness';
import { createVideoToolDraft } from '@web/spaces/canvas/mini-tool/video/video-tool-edit';
import { CanvasVideoExpandBridge } from '@web/spaces/canvas/video-presentation/CanvasVideoExpandBridge';
import { canvasSessions } from '@web/stores/canvas-session';

const projectId = 'expand-bridge-project'; const spaceId = 'expand-bridge-space'; const nodeId = '10000000-0000-4000-8000-000000000001';
const SRC = 'https://assets.example.test/canonical.webm';
const mediaInfo = { width: 1600, height: 1000, duration: 5, mimeType: 'video/webm' };
const earlier: MiniToolPresentationRef = { source: { toolInputId: 'a'.repeat(64), planSha256: 'b'.repeat(64) } };
const selected: MiniToolPresentationRef = { source: { toolInputId: 'c'.repeat(64), planSha256: 'd'.repeat(64) } };
const FRAME = { x: -0.5, y: -0.5, width: 2, height: 2 };

beforeEach(() => { installLayout(); canvasSessions.clear(); vi.spyOn(modelsApi, 'list').mockReturnValue(new Promise(() => {})); });
afterEach(() => { destroyDoc(docName.canvasSpace(projectId, spaceId)); vi.restoreAllMocks(); canvasSessions.clear(); });

/**
 * Stores a `video.expand` draft on the given version and renders the node with the bridge and the open expansion.
 * @param boundTo - The version the stored draft was set on.
 * @returns The stored draft.
 */
function mount(boundTo: MiniToolPresentationRef): VideoToolDraftById['video.expand'] {
  const doc = getDoc(docName.canvasSpace(projectId, spaceId));
  addNode(projectId, spaceId, { id: nodeId, type: 'video', position: { x: 0, y: 0 }, data: { content: SRC, name: 'Source', locked: false, createdAt: 0, createdBy: 'test', attachments: [] } });
  const initial = createVideoToolDraft('video.expand', { nodeId, canonicalURL: SRC, mediaInfo }, boundTo);
  const draft = { ...initial, params: { ...initial.params, frame: FRAME, ratio: 'free' } } as VideoToolDraftById['video.expand'];
  commitVideoToolDraft(doc, nodeId, 'video.expand', draft);
  const proposed: object = { presentationRef: selected };
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <CanvasContext.Provider value={{ projectId, spaceId, readOnly: false, myRole: 'editor', caretProvider: null }}>
      {cropCanvas([{ id: nodeId, kind: 'video', src: SRC }], <ViewportPortal><CanvasVideoExpandBridge nodeId={nodeId} canonicalURL={SRC} locked={false} snapshot={undefined} onNodeContextMenu={vi.fn()} {...proposed} /></ViewportPortal>)}
    </CanvasContext.Provider>
  </QueryClientProvider>);
  screen.getByTestId('media-element').setAttribute('data-canonical-video-display', SRC);
  act(() => {
    const session = canvasSessions.of(spaceId).getState();
    session.openMiniTool(nodeId, 'video.expand', { sourceContent: SRC, params: {} });
    session.setMiniToolSourceSize({ width: 1600, height: 1000 });
    session.setExpand({ frame: FRAME, ratio: 'free' });
  });
  return draft;
}

/**
 * Drags the background band above the source 40 px right and 30 px down: a tenth of the source each way.
 */
async function dragTopBand(): Promise<void> {
  const band = await screen.findByTestId('video-expand-background-top');
  fireEvent.pointerDown(band, { clientX: 150, clientY: 60, button: 0, pointerId: 1 });
  fireEvent.pointerMove(band, { clientX: 190, clientY: 90, pointerId: 1 });
  act(() => { fireEvent.pointerUp(band, { clientX: 190, clientY: 90, pointerId: 1 }); });
}

/**
 * The stored draft as the selected version reads it.
 * @returns The reading.
 */
function stored(): ReturnType<typeof readVideoToolDraft<'video.expand'>> {
  return readVideoToolDraft(getDoc(docName.canvasSpace(projectId, spaceId)), nodeId, 'video.expand', selected);
}

/**
 * Checks a frame equals the expected one within float rounding.
 * @param frame - The frame.
 * @param expected - The expected frame.
 */
function expectFrame(frame: { x: number; y: number; width: number; height: number }, expected: typeof FRAME): void {
  expect(frame.x).toBeCloseTo(expected.x, 9);
  expect(frame.y).toBeCloseTo(expected.y, 9);
  expect(frame.width).toBe(expected.width);
  expect(frame.height).toBe(expected.height);
}

describe('video expansion on the canvas (canvas design §4 expand row)', () => {
  it('keeps the node video live and commits the frame moved around the fixed source on release', async () => {
    const draft = mount(selected);
    await dragTopBand();
    expect(screen.getByTestId('media-element').tagName).toBe('VIDEO');
    const reading = stored();
    if (reading.state !== 'supported') throw new Error('Expected a current expand draft');
    expect(reading.draft.draftId).toBe(draft.draftId);
    expect(reading.draft.revision).not.toBe(draft.revision);
    expectFrame(reading.draft.params.frame, { x: -0.4, y: -0.4, width: 2, height: 2 });
    expect(reading.draft.params.ratio).toBe('free');
  });
});

describe('video expansion on a stale draft (frames-split §7.13; restore DD row CanvasVideoExpandBridge)', () => {
  it('takes no gesture and commits nothing while the draft belongs to another version', async () => {
    const draft = mount(earlier);
    await dragTopBand();
    expect(stored()).toEqual({ state: 'stale', draft });
    expectFrame(canvasSessions.of(spaceId).getState().miniTool!.expand!.frame, FRAME);
  });

  it('commits the moved frame to the rebound draft once it is applied to this video', async () => {
    const draft = mount(earlier);
    act(() => { rebindVideoToolDraft(getDoc(docName.canvasSpace(projectId, spaceId)), nodeId, 'video.expand', selected, draft.revision); });
    const rebound = stored();
    if (rebound.state !== 'supported') throw new Error('Expected the draft rebound to the selected version');
    await dragTopBand();
    const reading = stored();
    if (reading.state !== 'supported') throw new Error('Expected a current expand draft');
    expect(reading.draft.draftId).toBe(rebound.draft.draftId);
    expect(reading.draft.presentationRef).toEqual(selected);
    expectFrame(reading.draft.params.frame, { x: -0.4, y: -0.4, width: 2, height: 2 });
  });
});
