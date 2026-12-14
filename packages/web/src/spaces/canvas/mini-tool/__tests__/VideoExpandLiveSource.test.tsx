// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import * as React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ViewportPortal } from '@xyflow/react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cropCanvas, installLayout } from '../../crop/__tests__/crop-harness';
import { ExpandFrameOverlay } from '../ExpandFrameOverlay';
import { canvasSessions } from '@web/stores/canvas-session';
import { modelsApi } from '@web/data/api';
import { gesture, handleProps, pointerGesture, resetMoveableMock } from '@web/spaces/timeline/__tests__/helpers/moveable-mock';

vi.mock('react-moveable', async () => (await import('@web/spaces/timeline/__tests__/helpers/moveable-mock')).moveableModule);

beforeEach(() => { installLayout(); canvasSessions.clear(); resetMoveableMock(); vi.spyOn(modelsApi, 'list').mockReturnValue(new Promise(() => {})); });
afterEach(() => { vi.restoreAllMocks(); canvasSessions.clear(); });

function openLiveVideo(onVideoFrameCommit?: React.ComponentProps<typeof ExpandFrameOverlay>['onVideoFrameCommit']): void {
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{cropCanvas([{ id: 'video', kind: 'video', src: 'https://assets.example.test/canonical.webm' }], <ViewportPortal><ExpandFrameOverlay videoLiveSource videoRevision='revision' onVideoFrameCommit={onVideoFrameCommit} onNodeContextMenu={vi.fn()} /></ViewportPortal>)}</QueryClientProvider>);
  const video = screen.getByTestId('media-element');
  video.setAttribute('data-canonical-video-display', 'https://assets.example.test/canonical.webm');
  act(() => {
    const session = canvasSessions.of('').getState();
    session.openMiniTool('video', 'video.expand', { sourceContent: 'https://assets.example.test/canonical.webm', params: {} });
    session.setMiniToolSourceSize({ width: 1600, height: 1000 });
    session.setExpand({ frame: { x: -0.5, y: -0.5, width: 2, height: 2 }, ratio: 'free' });
  });
}

describe('approved live-source video expansion structure', () => {
  it('keeps the original node video exposed and never paints a cover or source-copy over its controls', () => {
    openLiveVideo();
    expect(screen.getByTestId('media-element').tagName).toBe('VIDEO');
    expect(screen.getByTestId('mini-tool-expand-rect')).toHaveClass('pointer-events-none');
    expect(screen.getByTestId('mini-tool-expand-layer')).toHaveClass('pointer-events-none');
    expect(screen.queryByTestId('mini-tool-expand-cover')).toBeNull();
    expect(screen.queryByTestId('mini-tool-expand-source')).toBeNull();
    expect(screen.queryByTestId('video-expand-surface')).toBeNull();
    expect(handleProps().renderDirections).toHaveLength(8);
  });

  it('fills exactly four outside bands while the canonical source box remains an unpainted pointer hole', () => {
    openLiveVideo();
    expect(screen.getByTestId('mini-tool-expand-rect').style.backgroundImage).toBe('');
    expect(screen.queryByTestId('mini-tool-expand-checker')).toBeNull();
    // The bands fill the frame, 800 x 600 around the 400 x 300 source, under its line.
    const expected = {
      top: ['0px', '0px', '800px', '150px'], bottom: ['0px', '450px', '800px', '150px'],
      left: ['0px', '150px', '200px', '300px'], right: ['600px', '150px', '200px', '300px'],
    };
    for (const [side, geometry] of Object.entries(expected)) {
      const band = screen.getByTestId(`video-expand-background-${side}`);
      expect([band.style.left, band.style.top, band.style.width, band.style.height]).toEqual(geometry);
      expect(band).toHaveClass('pointer-events-auto');
      expect(band.style.backgroundImage).not.toBe('');
    }
  });

  // The size is read in the panel (inner#2263); the frame carries no label (unified-selection-panels.test.tsx).
  it('labels nothing on the frame', () => {
    openLiveVideo();
    expect(screen.queryByTestId('mini-tool-expand-size')).toBeNull();
  });
});

// A press that moves nothing is not an edit: committing it would write the unchanged frame as one more canvas undo step.
describe('a video frame gesture commits only what it changed', () => {
  it('commits nothing for a handle pressed and released without moving', () => {
    const commit = vi.fn();
    openLiveVideo(commit);
    gesture.resizeStart([1, 0]);
    gesture.resizeEnd();
    expect(commit).not.toHaveBeenCalled();
  });

  it('commits the moved frame once for a handle dragged and released', () => {
    const commit = vi.fn();
    openLiveVideo(commit);
    // The east edge pulled far out to the right.
    pointerGesture.resizeStart([1, 0], [0, 0]);
    pointerGesture.resize([1, 0], [2000, 0]);
    pointerGesture.resizeEnd();
    expect(commit).toHaveBeenCalledTimes(1);
    expect(commit.mock.calls[0][1]).not.toEqual({ x: -0.5, y: -0.5, width: 2, height: 2 });
  });

  // The frame is compared by value: a drag that ends where it began wrote a new frame object equal to the old one.
  it('commits nothing for a frame at its left limit dragged further left and released', () => {
    const commit = vi.fn();
    openLiveVideo(commit);
    // x = 1 - width: the frame's right edge on the source's right edge, as far left as it goes.
    act(() => { canvasSessions.of('').getState().setExpand({ frame: { x: -1, y: -0.5, width: 2, height: 2 }, ratio: 'free' }); });
    const band = screen.getByTestId('video-expand-background-left');
    fireEvent.pointerDown(band, { clientX: 300, clientY: 200, button: 0, pointerId: 1 });
    fireEvent.pointerMove(band, { clientX: 100, clientY: 200, pointerId: 1 });
    fireEvent.pointerUp(band, { clientX: 100, clientY: 200, pointerId: 1 });
    expect(canvasSessions.of('').getState().miniTool?.expand?.frame).toEqual({ x: -1, y: -0.5, width: 2, height: 2 });
    expect(commit).not.toHaveBeenCalled();
  });

  it('commits nothing for a frame dragged away and back to its exact start', () => {
    const commit = vi.fn();
    openLiveVideo(commit);
    const band = screen.getByTestId('video-expand-background-left');
    fireEvent.pointerDown(band, { clientX: 300, clientY: 200, button: 0, pointerId: 1 });
    fireEvent.pointerMove(band, { clientX: 400, clientY: 250, pointerId: 1 });
    expect(canvasSessions.of('').getState().miniTool?.expand?.frame).not.toEqual({ x: -0.5, y: -0.5, width: 2, height: 2 });
    fireEvent.pointerMove(band, { clientX: 300, clientY: 200, pointerId: 1 });
    fireEvent.pointerUp(band, { clientX: 300, clientY: 200, pointerId: 1 });
    expect(canvasSessions.of('').getState().miniTool?.expand?.frame).toEqual({ x: -0.5, y: -0.5, width: 2, height: 2 });
    expect(commit).not.toHaveBeenCalled();
  });
});

// A gesture outlived by a change of source or seek puts the frame back; one outlived by a new draft revision keeps what
// that revision wrote (inner#2263 implementation adversary round 2).
describe('a live video frame cancelled by the source', () => {
  /**
   * Render the live video's frame with the given lifetimes, keeping the same client across renders.
   * @returns A rerender with new lifetimes.
   */
  function openWithLifetimes(): (next: { videoRevision?: string; videoSeekEpoch?: number }) => void {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const tree = (p: { videoRevision?: string; videoSeekEpoch?: number }): React.JSX.Element => (
      <QueryClientProvider client={client}>{cropCanvas([{ id: 'video', kind: 'video', src: 'https://assets.example.test/canonical.webm' }], <ViewportPortal><ExpandFrameOverlay videoLiveSource videoRevision={p.videoRevision ?? 'revision'} videoSeekEpoch={p.videoSeekEpoch ?? 0} onNodeContextMenu={vi.fn()} /></ViewportPortal>)}</QueryClientProvider>
    );
    const { rerender } = render(tree({}));
    screen.getByTestId('media-element').setAttribute('data-canonical-video-display', 'https://assets.example.test/canonical.webm');
    act(() => {
      const session = canvasSessions.of('').getState();
      session.openMiniTool('video', 'video.expand', { sourceContent: 'https://assets.example.test/canonical.webm', params: {} });
      session.setMiniToolSourceSize({ width: 1600, height: 1000 });
      session.setExpand({ frame: { x: -0.5, y: -0.5, width: 2, height: 2 }, ratio: 'free' });
    });
    return (next) => rerender(tree(next));
  }

  it('puts the frame back when the video seeks mid-resize', () => {
    const update = openWithLifetimes();
    pointerGesture.resizeStart([1, 0], [0, 0]);
    pointerGesture.resize([1, 0], [2000, 0]);
    expect(canvasSessions.of('').getState().miniTool?.expand?.frame.width).not.toBe(2);
    act(() => update({ videoSeekEpoch: 1 }));
    expect(canvasSessions.of('').getState().miniTool?.expand?.frame).toEqual({ x: -0.5, y: -0.5, width: 2, height: 2 });
  });

  it('keeps the frame a new draft revision brings', () => {
    const update = openWithLifetimes();
    pointerGesture.resizeStart([1, 0], [0, 0]);
    pointerGesture.resize([1, 0], [2000, 0]);
    act(() => {
      canvasSessions.of('').getState().setExpand({ frame: { x: -0.25, y: 0, width: 1.5, height: 1 }, ratio: 'free' });
      update({ videoRevision: 'next' });
    });
    expect(canvasSessions.of('').getState().miniTool?.expand?.frame).toEqual({ x: -0.25, y: 0, width: 1.5, height: 1 });
  });
});
