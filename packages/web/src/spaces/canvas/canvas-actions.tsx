// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import * as React from 'react';

import type { Modality } from '@web/data/yjs/node-view';
import type { PresentedMediaFrame } from '@web/spaces/canvas/video-presentation/types';
import type { BuiltGroup } from '@web/spaces/canvas/mini-tool/start-mini-tool-run';
import type { FrameMode, MediaPlayerVideoSnapshot } from '@web/spaces/canvas/nodes/_shared/MediaPlayer';
import type { CanvasAudioPlayback } from '@web/spaces/canvas/mini-tool/use-canvas-audio-bindings';

/**
 * Canvas mutations a node body can trigger but cannot perform itself: the
 * node component knows *what* changed, only the canvas container holds the
 * `projectId` / `spaceId` needed to write it back to Yjs. Provided by
 * `CanvasSpaceInner` and consumed through the ReactFlow node wrapper, which
 * is the one layer that knows each node's id.
 */
export interface CanvasActions {
  /** Receives the actual effect-owned video attachment; never persisted. */
  onVideoBinding?: (nodeId: string, canonicalURL: string, snapshot: MediaPlayerVideoSnapshot) => void;
  /** Receives where an audio node's player stands and its seek, null once it unmounts; never persisted (inner#2263). */
  onAudioPlayback?: (nodeId: string, playback: CanvasAudioPlayback | null) => void;
  /** Consumes the just-presented canonical frame before its drawing buffer clears. */
  onVideoFrame?: (nodeId: string, canonicalURL: string, frame: PresentedMediaFrame) => void;
  /** Opens Extract frames on a video node in the chosen mode (tools design §4 camera menu); absent for viewers and commenters. */
  openFrameTool?: (nodeId: string, mode: FrameMode) => void;
  /**
   * Persist a node's new display name to the Yjs doc (frontend-owned write,
   * same pattern as node position / deletion).
   */
  renameNode: (nodeId: string, name: string) => void;
  /**
   * Delete an edge from the Yjs doc (frontend-owned write). Bound to the
   * scissors affordance on a selected edge; a no-op for read-only viewers and commenters.
   */
  deleteEdge: (edgeId: string) => void;
  /**
   * Remove one node, through the same guard the keyboard and the context menu
   * go through.
   *
   * A node that draws its own delete control cannot answer for itself: a lock
   * on the GROUP it belongs to freezes its members, and a member is handed
   * only its own `data.locked`. Writing straight to the document from the node
   * gave one sticky two controls with opposite answers — the Delete key
   * refused with a locked notice while the sticky's own menu removed it.
   */
  deleteNode: (nodeId: string) => void;
  /**
   * Open a file picker for an empty media node and fill THAT node with the
   * upload — the double-click / Upload-menu path. The canvas holds the file
   * input + project context; the wrapper binds each node's id + modality (the
   * accept filter). A no-op for read-only viewers and commenters / text nodes (text edits in
   * place instead).
   */
  activateNodeUpload: (nodeId: string, modality: Modality) => void;
  /**
   * Persist a Group's manual resize (group redesign): the Group's new
   * position + width/height, plus its members' positions which ReactFlow already
   * corrected during the resize so they stay put. Bound to the Group's
   * `NodeResizer` `onResizeEnd`; a no-op for read-only viewers and commenters.
   */
  commitGroupResize: (
    groupId: string,
    rect: { x: number; y: number; width: number; height: number },
  ) => void;
  /**
   * Say a Group is being resized right now, so collaborators see the frame move
   * (#2010). Bound to every resize control's `onResize`, which ReactFlow fires
   * only once a size change actually happened — the same condition it gates
   * `onResizeEnd` on, so the two are a pair.
   */
  reportGroupResize: () => void;
  /**
   * Open a Group resize (#2010). Bound to every resize control's
   * `onResizeStart`, which fires on the press — the frame ReactFlow reads its
   * own starting geometry in. This end decides here whether the resize may
   * write at all, and that decision then stands for the whole gesture.
   */
  beginGroupResize: (groupId: string) => void;
  /**
   * Select and frame the group a split of a node's results built (inner#2037), the way a mini-tool's results are
   * shown; absent outside a canvas.
   */
  showSplitGroup?: (sourceId: string, group: BuiltGroup) => void;
}

/**
 * Default no-op actions so a node / edge rendered outside a provider
 * (defensive / isolated tests) never crashes; the real implementation is
 * always injected by `CanvasSpaceInner` in production.
 */
const NOOP_ACTIONS: CanvasActions = {
  renameNode: () => undefined,
  deleteEdge: () => undefined,
  deleteNode: () => undefined,
  activateNodeUpload: () => undefined,
  commitGroupResize: () => undefined,
  reportGroupResize: () => undefined,
  beginGroupResize: () => undefined,
};

export const CanvasActionsContext =
  React.createContext<CanvasActions>(NOOP_ACTIONS);

/**
 * Read the canvas mutation handlers (rename, …) from context. The ReactFlow
 * node wrapper binds each handler to its own node id before handing it to
 * the body.
 * @returns The canvas actions provided by the surrounding canvas container.
 */
export function useCanvasActions(): CanvasActions {
  return React.useContext(CanvasActionsContext);
}
