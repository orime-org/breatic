// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import * as React from 'react';
import { act } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AudioNode } from '@web/spaces/canvas/nodes/AudioNode';
import { VideoNode } from '@web/spaces/canvas/nodes/VideoNode';
import { renderWithTooltips } from '@web/test-utils/render-with-tooltips';
import { NodeIdContext } from '@web/spaces/canvas/nodes/_shared/node-id-context';
import { canvasSessions } from '@web/stores/canvas-session';

// inner#2222 design 4.1: the annotated node pauses its own player, whatever element plays under it.
describe('a media node whose annotations open', () => {
  afterEach(() => { act(() => canvasSessions.of('').getState().setMediaAnnotationNode(null)); vi.restoreAllMocks(); });

  it('pauses its own player, and leaves other nodes playing', () => {
    const view = renderWithTooltips(
      <>
        <NodeIdContext.Provider value='a1'><AudioNode data={{ handling: false, content: 'https://assets.example.test/a.mp3' }} /></NodeIdContext.Provider>
        <NodeIdContext.Provider value='a2'><AudioNode data={{ handling: false, content: 'https://assets.example.test/b.mp3' }} /></NodeIdContext.Provider>
      </>,
    );
    const [first, second] = view.container.querySelectorAll('audio');
    const firstPause = vi.fn(); const secondPause = vi.fn();
    first!.pause = firstPause; second!.pause = secondPause;
    act(() => canvasSessions.of('').getState().setMediaAnnotationNode('a1'));
    expect(firstPause).toHaveBeenCalledOnce();
    expect(secondPause).not.toHaveBeenCalled();
  });

  it('pauses a video node through its own player', () => {
    const view = renderWithTooltips(
      <NodeIdContext.Provider value='v1'><VideoNode data={{ handling: false, content: 'https://assets.example.test/v.mp4' }} /></NodeIdContext.Provider>,
    );
    const video = view.container.querySelector('video')!;
    const pause = vi.fn();
    video.pause = pause;
    act(() => canvasSessions.of('').getState().setMediaAnnotationNode('v1'));
    expect(pause).toHaveBeenCalledOnce();
  });
});
