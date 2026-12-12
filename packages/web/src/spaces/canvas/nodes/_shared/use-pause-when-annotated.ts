// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import * as React from 'react';
import { useCanvasSession } from '@web/spaces/canvas/canvas-context';
import { NodeIdContext } from '@web/spaces/canvas/nodes/_shared/node-id-context';
import type { MediaPlayerHandle } from '@web/spaces/canvas/nodes/_shared/MediaPlayer';

/**
 * Pauses this node's own player when its annotations open, so one player sounds at a time; the node pauses itself
 * through its player, as it does for full screen (`use-media-fullscreen.tsx`), whatever element plays under it.
 * @param player - The node's player.
 * @throws {never} Never.
 */
export function usePauseWhenAnnotated(player: React.RefObject<MediaPlayerHandle | null>): void {
  const nodeId = React.useContext(NodeIdContext);
  const annotated = useCanvasSession((s) => nodeId !== null && s.mediaAnnotationNodeId === nodeId);
  React.useEffect(() => {
    if (annotated) player.current?.pause();
  }, [annotated, player]);
}
