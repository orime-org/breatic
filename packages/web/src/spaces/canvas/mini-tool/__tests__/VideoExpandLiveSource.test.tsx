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

beforeEach(() => { installLayout(); canvasSessions.clear(); vi.spyOn(modelsApi, 'list').mockReturnValue(new Promise(() => {})); });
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
    expect(screen.getByTestId('mini-tool-expand-frame')).toHaveClass('pointer-events-none');
    expect(screen.queryByTestId('mini-tool-expand-cover')).toBeNull();
    expect(screen.queryByTestId('mini-tool-expand-source')).toBeNull();
    expect(screen.queryByTestId('video-expand-surface')).toBeNull();
    expect(screen.getByTestId('mini-tool-expand-frame').querySelectorAll('[data-testid^="mini-tool-expand-handle-"]')).toHaveLength(8);
  });

  it('fills exactly four outside bands while the canonical source box remains an unpainted pointer hole', () => {
    openLiveVideo();
    const frame = screen.getByTestId('mini-tool-expand-frame');
    expect(frame.style.backgroundImage).toBe('');
    const expected = {
      top: ['0px', '0px', '798px', '149px'], bottom: ['0px', '449px', '798px', '149px'],
      left: ['0px', '149px', '199px', '300px'], right: ['599px', '149px', '199px', '300px'],
    };
    for (const [side, geometry] of Object.entries(expected)) {
      const band = screen.getByTestId(`video-expand-background-${side}`);
      expect([band.style.left, band.style.top, band.style.width, band.style.height]).toEqual(geometry);
      expect(band).toHaveClass('pointer-events-auto');
      expect(band.style.backgroundImage).not.toBe('');
    }
  });

  // Execution design §10.5 geometry row: a video expansion's size is shared videoExpandLayout's, each side rounded up to even.
  it('labels the frame with the even-sided size the video comes out at', () => {
    openLiveVideo();
    act(() => {
      const session = canvasSessions.of('').getState();
      session.setMiniToolSourceSize({ width: 480, height: 480 });
      session.setExpand({ frame: { x: -373 / 960, y: 0, width: 853 / 480, height: 1 }, ratio: 'free' });
    });
    // Visual adversary round 2 item 9: the size reads as the node's resolution badge does.
    expect(screen.getByText(/×\d+$/).textContent).toBe('Free · 854×480');
  });

  // Demo outpaint-controls.tsx: the label names the ratio in use, Free while none holds, before the size.
  it('names the ratio in use before the size', () => {
    openLiveVideo();
    act(() => {
      const session = canvasSessions.of('').getState();
      session.setMiniToolSourceSize({ width: 480, height: 480 });
      session.setExpand({ frame: { x: -1 / 6, y: 0, width: 4 / 3, height: 1 }, ratio: '4:3' });
    });
    expect(screen.getByText(/×\d+$/).textContent).toBe('4:3 · 640×480');
  });
});

// A press that moves nothing is not an edit: committing it would write the unchanged frame as one more canvas undo step.
describe('a video frame gesture commits only what it changed', () => {
  it('commits nothing for a handle pressed and released without moving', () => {
    const commit = vi.fn();
    openLiveVideo(commit);
    const handle = screen.getByTestId('mini-tool-expand-handle-e');
    fireEvent.pointerDown(handle, { clientX: 500, clientY: 200, button: 0, pointerId: 1 });
    fireEvent.pointerUp(handle, { clientX: 500, clientY: 200, pointerId: 1 });
    expect(commit).not.toHaveBeenCalled();
  });

  it('commits the moved frame once for a handle dragged and released', () => {
    const commit = vi.fn();
    openLiveVideo(commit);
    const handle = screen.getByTestId('mini-tool-expand-handle-e');
    fireEvent.pointerDown(handle, { clientX: 500, clientY: 200, button: 0, pointerId: 1 });
    fireEvent.pointerMove(handle, { clientX: 700, clientY: 200, pointerId: 1 });
    fireEvent.pointerUp(handle, { clientX: 700, clientY: 200, pointerId: 1 });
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
