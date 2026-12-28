// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { useStore } from '@xyflow/react';
import * as React from 'react';

import type { AdjustValue } from '@breatic/shared';

import { cn } from '@web/lib/utils';
import { checkerboardStyle } from '@web/spaces/canvas/_shared/checkerboard';
import { loadAdjustRuntime, type AdjustRuntime } from '@web/spaces/canvas/mini-tool/adjust-export';
import { useComparing, useOpenAdjust } from '@web/spaces/canvas/mini-tool/use-open-adjust';
import { createVideoAdjustPreview, type VideoAdjustPreview } from '@web/spaces/canvas/mini-tool/video-adjust-preview';
import type { MediaSurfaceBinding, VideoPresentationSource } from '@web/spaces/canvas/video-presentation/types';

interface NodeVideoAdjustLayerProps {
  /** The node this layer belongs to. */
  nodeId: string;
  /** The version the node's player presents. */
  source: VideoPresentationSource;
  /** That player, null while it is not ready. */
  binding: MediaSurfaceBinding | null;
}

/**
 * The video adjust's result, painted over the node's player under its controls
 * while that tool's panel is open on it (inner#1615).
 * @param root0 - Component props.
 * @param root0.nodeId - The node.
 * @param root0.source - The version the player presents.
 * @param root0.binding - The player.
 * @returns The layer, or null when no video adjust is open on this node.
 */
export function NodeVideoAdjustLayer({ nodeId, source, binding }: NodeVideoAdjustLayerProps): React.JSX.Element | null {
  const value = useOpenAdjust(nodeId, 'video');
  const comparing = useComparing(nodeId);
  // Without frame callbacks nothing tells which frame is on screen, and the preview would stand still over the video.
  if (value === null || binding === null || typeof binding.element.requestVideoFrameCallback !== 'function') return null;
  return <OpenVideoAdjust source={source} binding={binding} value={value} comparing={comparing} />;
}

/**
 * The open adjust's canvas, shown once a frame is painted on it.
 * @param root0 - Component props.
 * @param root0.source - The version the player presents.
 * @param root0.binding - The player.
 * @param root0.value - The sliders.
 * @param root0.comparing - Compare is held, so the player's own picture shows.
 * @returns The canvas over the player's picture.
 */
function OpenVideoAdjust({ source, binding, value, comparing }: { source: VideoPresentationSource; binding: MediaSurfaceBinding; value: AdjustValue; comparing: boolean }): React.JSX.Element {
  const zoom = useStore((s) => s.transform[2]);
  const box = React.useRef<HTMLDivElement>(null);
  const canvas = React.useRef<HTMLCanvasElement>(null);
  const preview = React.useRef<VideoAdjustPreview | null>(null);
  const [runtime, setRuntime] = React.useState<AdjustRuntime | null>(null);
  // The source pixels the last painting spans, null while the video itself shows.
  const [frame, setFrame] = React.useState<{ width: number; height: number } | null>(null);
  React.useEffect(() => {
    let live = true;
    loadAdjustRuntime().then(
      (ready) => {
        if (live) setRuntime(ready);
      },
      () => {
        // The video keeps showing; the export runs on the server and needs none of this.
      },
    );
    return () => {
      live = false;
    };
  }, []);
  React.useEffect(() => {
    if (runtime === null || box.current === null || canvas.current === null) return undefined;
    const made = createVideoAdjustPreview({ runtime, source, binding, box: box.current, target: canvas.current, onShown: setFrame });
    preview.current = made;
    return () => {
      made.dispose();
      preview.current = null;
      setFrame(null);
    };
  }, [runtime, source, binding]);
  React.useEffect(() => {
    preview.current?.set(value, zoom);
  }, [runtime, source, binding, value, zoom]);

  const { display, playback } = source.presentation;
  // The canvas covers the player's picture; behind a transparent one it shows the checkerboard the player does.
  const style = React.useMemo(
    () => ({
      width: `${(100 * (frame?.width ?? display.width)) / display.width}%`,
      height: `${(100 * (frame?.height ?? display.height)) / display.height}%`,
      ...(playback.kind === 'alpha-packed' ? checkerboardStyle(1, { x: 0, y: 0 }) : {}),
    }),
    [frame, display, playback.kind],
  );
  return (
    <div ref={box} className='absolute inset-0 overflow-hidden'>
      <canvas ref={canvas} data-testid='video-adjust-preview' className={cn('absolute top-0 inset-s-0', (frame === null || comparing) && 'invisible')} style={style} />
    </div>
  );
}
