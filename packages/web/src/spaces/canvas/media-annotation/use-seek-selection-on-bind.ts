// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import * as React from 'react';

import type { MediaAnnotationAnchor } from '@breatic/shared';

import type { MediaPlayerState } from '@web/spaces/canvas/nodes/_shared/use-media-player';
import type { BrowserFrameGrid } from '@web/spaces/canvas/video-presentation/frame-grid-time';
import { selectionSeek } from '@web/spaces/canvas/media-annotation/media-annotation-list';

/**
 * Goes to the selected note once the presented picture is bound, and again once its grid is known: a note selected
 * before then was gone to without the grid, or not at all. Playing or moving the playhead lets go of the selection, so
 * a note still selected means the playhead belongs on it.
 * @param bound - Whether the presented picture is bound.
 * @param anchor - The selected note's anchor, null when none is selected.
 * @param grid - The frame grid, null before it is known.
 * @param seekTo - Moves the playhead; a new one comes with a new binding or grid.
 * @throws {never} Never.
 */
export function useSeekSelectionOnBind(bound: boolean, anchor: MediaAnnotationAnchor | null, grid: BrowserFrameGrid | null, seekTo: (seconds: number) => void): void {
  const latest = React.useRef({ anchor, grid });
  latest.current = { anchor, grid };
  React.useEffect(() => {
    const { anchor: selected, grid: frames } = latest.current;
    if (!bound || selected === null) return;
    const at = selectionSeek(selected, frames);
    if (at !== undefined) seekTo(at);
  }, [bound, seekTo]);
}

/**
 * How a dialog whose presented picture is not bound yet moves and stops its playhead: through the element there is, or
 * else through the player, which keeps the place and whether it plays for the element it binds next.
 * @param element - The element playing now, null while none is.
 * @param seek - Moves that element.
 * @param player - The presented player.
 * @param player.read - Where it stands.
 * @param player.apply - Moves it, or the place it hands over.
 * @param player.pause - Pauses it, or the place it hands over.
 * @returns The seek and the pause.
 * @throws {never} Never.
 */
export function routeBeforeBind(element: HTMLMediaElement | null, seek: (seconds: number) => void, player: { read: () => MediaPlayerState; apply: (state: MediaPlayerState) => void; pause: () => void } | null): { seek: (seconds: number) => void; pause: () => void } {
  return {
    seek: (seconds) => {
      if (element !== null) seek(seconds);
      else player?.apply({ ...player.read(), time: seconds });
    },
    pause: () => {
      if (element !== null) element.pause();
      else player?.pause();
    },
  };
}
