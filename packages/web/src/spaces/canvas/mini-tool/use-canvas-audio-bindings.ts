// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import * as React from 'react';

import type { MiniToolTimeline } from '@web/spaces/canvas/mini-tool/MiniToolPanel';
import type { MediaPlaybackState } from '@web/spaces/canvas/nodes/_shared/MediaPlayer';

/** Where an audio node's player stands, and its seek, as the node reports them; null when it unmounts. */
export interface CanvasAudioPlayback {
  state: MediaPlaybackState;
  seek: (seconds: number) => void;
}

export interface CanvasAudioBindings {
  /** The open panel's host, when it is an audio node whose player has reported: its time strip's clock and seek. */
  bindings: ReadonlyMap<string, MiniToolTimeline>;
  /** Called by every audio node's player; only the host's edges re-render the canvas. */
  onAudioPlayback: (nodeId: string, playback: CanvasAudioPlayback | null) => void;
}

/**
 * The audio players' clocks for the time strip of a tool open on an audio node (inner#2263 design §5.2), modelled on
 * `useCanvasVideoBindings`: the players report on every change, and only the host's edges publish (another element,
 * play or pause, a seek while paused); while it plays, the strip follows the element's live clock.
 * @param hostId - The node the open panel sits on, or null.
 * @returns The host's binding and the reporter the audio nodes call.
 * @throws {never} Never.
 */
export function useCanvasAudioBindings(hostId: string | null): CanvasAudioBindings {
  const records = React.useRef(new Map<string, CanvasAudioPlayback>());
  const host = React.useRef(hostId);
  host.current = hostId;
  const [revision, setRevision] = React.useState(0);
  /**
   * Keeps a node's report and publishes the host's edges.
   * @param nodeId - The audio node.
   * @param playback - Where its player stands, or null once it unmounts.
   * @throws {never} Never.
   */
  const onAudioPlayback = React.useCallback((nodeId: string, playback: CanvasAudioPlayback | null): void => {
    const held = records.current.get(nodeId);
    if (playback === null) records.current.delete(nodeId);
    else records.current.set(nodeId, playback);
    if (host.current !== nodeId) return;
    const before = held?.state;
    const after = playback?.state;
    const edge = before === undefined || after === undefined || before.clock.element !== after.clock.element
      || before.playing !== after.playing || (!after.playing && before.time !== after.time);
    if (edge) setRevision((value) => value + 1);
  }, []);
  const bindings = React.useMemo((): ReadonlyMap<string, MiniToolTimeline> => {
    void revision;
    const record = hostId === null ? undefined : records.current.get(hostId);
    if (hostId === null || record === undefined) return new Map();
    const { element, read } = record.state.clock;
    return new Map([[hostId, {
      presentedTime: record.state.time,
      ...(element === null ? {} : { liveClock: { element, read } }),
      onSeek: record.seek,
    }]]);
  }, [hostId, revision]);
  return React.useMemo(() => ({ bindings, onAudioPlayback }), [bindings, onAudioPlayback]);
}
