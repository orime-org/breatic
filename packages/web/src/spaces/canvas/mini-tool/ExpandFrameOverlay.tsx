// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { useQuery } from '@tanstack/react-query';
import { useInternalNode, useReactFlow, useStore, type Node } from '@xyflow/react';
import * as React from 'react';

import { catalogEntryOf, isModelTool, miniToolById } from '@breatic/shared/mini-tools';

import type { CropHandle, CropRect } from '@web/lib/crop-math';
import { useCanvasSession, useCanvasSessionStore } from '@web/spaces/canvas/canvas-context';
import { modelCatalogQuery } from '@web/data/model-catalog-query';
import { expandCapOf } from '@web/spaces/canvas/mini-tool/mini-tool-view';
import { miniToolOpenOn } from '@web/stores/canvas-session';
import { handleScale } from '@web/spaces/canvas/crop/crop-geometry';
import { checkerboardStyle } from '@web/spaces/canvas/_shared/checkerboard';
import { VIEWPORT_TOP_Z } from '@web/spaces/canvas/viewport-layers';
import {
  isExpanded,
  moveFrame,
  moveSource,
  ratioValue,
  resizeFrame,
  type ExpandFrame,
  type ExpandRatio,
} from '@web/spaces/canvas/mini-tool/expand-frame';
import { SelectionFrame, type BoxPoint } from '@web/spaces/canvas/selection/SelectionFrame';
import { useWrittenElsewhere } from '@web/spaces/canvas/selection/use-written-elsewhere';

/**
 * The frame, shift and ratio as they stood when a resize or a content move began, the draft revision it edits and the
 * count of writes made elsewhere then: what a cancel puts back and what a video commit is judged against.
 */
type Began = { frame: ExpandFrame; shift: { x: number; y: number }; ratio: ExpandRatio; revision?: string; writes: number };

/** The frame of an expansion that adds nothing: the source's own size. */
const ORIGINAL_FRAME: ExpandFrame = { x: 0, y: 0, width: 1, height: 1 };

export interface ExpandFrameOverlayProps {
  /** Keep the node's own canonical video and its controls visible and live inside the node (video expansion). */
  videoLiveSource?: boolean;
  /** The video's current persisted source, against which a view of another source is not drawn. */
  videoCanonicalURL?: string;
  /** The live video's resource lifetime, when attached; a gesture outlived by another one commits nothing. */
  videoSourceEpoch?: number;
  /** The live video's current seek lifetime. */
  videoSeekEpoch?: number;
  /** The `video.expand` draft revision a gesture starts from; a gesture outlived by another revision commits nothing. */
  videoRevision?: string;
  /** Whether the video frame takes no gesture now (read-only, locked, or a draft that cannot take an edit). */
  videoDisabled?: boolean;
  /** Commits one completed video frame gesture to the `video.expand` draft. */
  onVideoFrameCommit?: (nodeId: string, frame: ExpandFrame, ratio: ExpandRatio, revision: string) => void;
  /** The canvas's node menu, which a right-click on the frame opens for the host. */
  onNodeContextMenu: (event: React.MouseEvent, node: Node) => void;
}

/**
 * The expand tool's frame (inner#1303 §6.3), drawn in the canvas's viewport
 * rather than in the node: the frame reaches well past the node, and the
 * canvas unmounts a node whose own box is off screen, so a frame drawn in it
 * would vanish while its visible part is still on screen. It is placed from
 * the node's position and where the node last showed the picture.
 *
 * The frame stays put on the canvas: its handles grow it past the picture, and
 * once it is grown the picture can be dragged inside it, shown as a copy over
 * the frame's fill so the card's clip does not cut it. Every gesture is the
 * shared selection frame's (inner#2263): it ends on release, on Escape or
 * leaving the window, or when the frame is written by anyone else (a ratio
 * preset, a reset). Pointers are read in the frame's own space, canvas pixels
 * from the picture as it stood when the gesture began, without the grid nodes
 * snap to, so a pan or zoom mid-drag keeps the grabbed point under the pointer. A right-click opens the host's menu, as it
 * does on the node. Rendered inside a `ViewportPortal`.
 *
 * A video expansion keeps the node's own video and controls live (canvas design §4 expand row): the source and its place
 * stay fixed, the frame is moved around it by dragging the four background bands outside the source, and the frame is
 * committed to the `video.expand` draft when the pointer is released.
 * @param root0 - Component props.
 * @param root0.onNodeContextMenu - The canvas's node menu.
 * @param root0.videoLiveSource - Keep the actual canonical video and controls live in the node.
 * @param root0.videoCanonicalURL - Current persisted source for stale geometry rejection.
 * @param root0.videoSourceEpoch - Actual live resource lifetime, when attached.
 * @param root0.videoSeekEpoch - Actual current seek lifetime.
 * @param root0.videoRevision - The authoritative draft revision at gesture start.
 * @param root0.videoDisabled - Whether video geometry editing is currently unavailable.
 * @param root0.onVideoFrameCommit - Commits one completed video-frame gesture.
 * @returns The frame, or null when no expand tool is open.
 */
export function ExpandFrameOverlay({ onNodeContextMenu, videoLiveSource, videoCanonicalURL, videoSourceEpoch, videoSeekEpoch, videoRevision, videoDisabled, onVideoFrameCommit }: ExpandFrameOverlayProps): React.JSX.Element | null {
  const store = useCanvasSessionStore();
  const hostId = useCanvasSession((s) => s.panelHostId);
  const draft = useCanvasSession(miniToolOpenOn(hostId));
  const expand = draft?.expand ?? null;
  // Read only while the frame shows, so a zoom does not re-render it otherwise.
  const zoom = useStore((s) => (expand === null ? 1 : s.transform[2]));
  const node = useInternalNode(hostId ?? '');
  const { screenToFlowPosition } = useReactFlow();
  // Where a resize or a content move began; null outside one.
  const began = React.useRef<Began | null>(null);
  // Compared by value: the store copies each frame it is given.
  const writes = useWrittenElsewhere<string>(JSON.stringify(expand?.frame ?? null));
  const liveVideo = videoLiveSource === true && draft?.toolId === 'video.expand';
  const sourceSize = draft?.sourceSize ?? null;
  const view = expand?.view ?? null;
  // The handles stop at the pinned model's longest side, read off its catalog.
  const { data: catalog } = useQuery(modelCatalogQuery());
  const spec = draft === null ? undefined : miniToolById(draft.toolId);
  const entry =
    catalog !== undefined && spec !== undefined && isModelTool(spec) ? catalogEntryOf(catalog, spec.run.model) : undefined;
  // Video expansion takes no long-side cap from a model catalog; admission judges the target's side (§10.5).
  const cap = spec?.id === 'video.expand' ? Infinity : entry === undefined ? null : expandCapOf(entry);
  const drawn =
    expand !== null && view !== null && sourceSize !== null && cap !== null && draft !== null && node !== undefined && (!liveVideo || videoCanonicalURL === undefined || view.src === videoCanonicalURL);
  if (!drawn) return null;
  const { frame, ratio, shift } = expand;
  const { box } = view;
  // The picture's corner on the canvas: the node's place plus where it shows it.
  const origin = {
    x: node.internals.positionAbsolute.x + view.at.x,
    y: node.internals.positionAbsolute.y + view.at.y,
  };
  const exporting = draft.exporting;

  const scale = handleScale(zoom);
  const grown = isExpanded(frame, sourceSize);
  const isVideo = draft.toolId === 'video.expand';
  // The picture the frame is measured from: the node's picture for a video, the moved copy for an image.
  const at = { x: origin.x + shift.x * box.width, y: origin.y + shift.y * box.height };
  /**
   * A frame as the selection draws it, in the picture's pixels.
   * @param next - The frame in shares of the source.
   * @returns The rect.
   */
  const toRect = (next: ExpandFrame): CropRect => ({ x: next.x * box.width, y: next.y * box.height, width: next.width * box.width, height: next.height * box.height });
  /**
   * A selection back as a frame in shares of the source.
   * @param rect - The rect in the picture's pixels.
   * @returns The frame.
   */
  const toFrame = (rect: CropRect): ExpandFrame => ({ x: rect.x / box.width, y: rect.y / box.height, width: rect.width / box.width, height: rect.height / box.height });
  /**
   * The pointer in canvas pixels from the picture as it stood when the running gesture began, off the grid nodes snap to:
   * the frame's own space, held still while a content move shifts the picture's copy.
   * @param clientX - The pointer's x.
   * @param clientY - The pointer's y.
   * @returns The point.
   */
  const toBoxPoint = (clientX: number, clientY: number): BoxPoint => {
    const p = screenToFlowPosition({ x: clientX, y: clientY }, { snapToGrid: false });
    const held = began.current?.shift ?? shift;
    return { x: p.x - origin.x - held.x * box.width, y: p.y - origin.y - held.y * box.height };
  };
  /**
   * Writes a frame to the session as this frame's own write.
   * @param next - The frame.
   * @param nextRatio - Its preset.
   * @param nextShift - How far the picture has moved, as shares of it.
   * @param nextShift.x - Across.
   * @param nextShift.y - Down.
   */
  const write = (next: ExpandFrame, nextRatio: ExpandRatio, nextShift: { x: number; y: number }): void => {
    writes.wrote(JSON.stringify(next));
    store.getState().setExpand({ frame: next, ratio: nextRatio, shift: nextShift });
  };
  /**
   * Where the running resize or move began, taken at its first step.
   * @returns The start.
   */
  const start = (): Began => {
    began.current ??= { frame, shift, ratio, revision: videoRevision, writes: writes.count };
    return began.current;
  };
  /**
   * Commits a video's frame to its draft when it changed since the gesture or key began, on the revision it began on.
   * @param from - Where it began.
   * @param next - The frame now.
   * @param nextRatio - Its preset.
   */
  const commitVideo = (from: Began, next: ExpandFrame, nextRatio: ExpandRatio): void => {
    // A drag that ends on its start is no edit, though each move wrote a new frame object: committing it would add the
    // unchanged frame as one more undo step.
    if (!isVideo || from.revision === undefined || hostId === null || JSON.stringify(next) === JSON.stringify(from.frame)) return;
    if (store.getState().miniTool?.toolId !== 'video.expand') return;
    onVideoFrameCommit?.(hostId, next, nextRatio, from.revision);
  };
  /**
   * A handle pulled to the pointer, held to the expand's rules: the frame wraps the source, keeps the preset and stays
   * within the long-side cap (`resizeFrame`, as the handles always were).
   * @param from - The frame at the press, in the picture's pixels.
   * @param handle - The handle.
   * @param pointer - The pointer in the frame's space.
   * @returns The frame allowed, in the picture's pixels.
   */
  const resizeTo = (from: CropRect, handle: CropHandle, pointer: BoxPoint): CropRect =>
    toRect(resizeFrame(toFrame(from), handle, { x: pointer.x / box.width, y: pointer.y / box.height }, ratio, sourceSize, cap));
  /**
   * Shows a resize as it runs.
   * @param rect - The frame now; null never comes from a resize.
   */
  const onPreview = (rect: CropRect | null): void => {
    if (rect === null) return;
    start();
    write(toFrame(rect), ratio, shift);
  };
  /**
   * Keeps a finished resize or key resize; Delete takes the frame back to the source's own size.
   * @param rect - The frame, or null for the source's own size.
   */
  const onCommit = (rect: CropRect | null): void => {
    const from = start();
    began.current = null;
    const next = rect === null ? ORIGINAL_FRAME : toFrame(rect);
    const nextRatio: ExpandRatio = rect === null ? 'free' : ratio;
    write(next, nextRatio, rect === null ? { x: 0, y: 0 } : shift);
    commitVideo(from, next, nextRatio);
  };
  /**
   * Moves the content as it is dragged or stepped: the image's source inside its frame, or the frame around a live video,
   * by the distance from the press; done keeps it.
   * @param dx - Across, in canvas pixels.
   * @param dy - Down, in canvas pixels.
   * @param done - Whether the move ended.
   */
  const onMoveBy = (dx: number, dy: number, done: boolean): void => {
    if (!grown) return;
    const from = start();
    if (done) began.current = null;
    const delta = { x: dx / box.width, y: dy / box.height };
    // A video's source stays put, so its frame moves around it (canvas design §4 expand row).
    if (isVideo) {
      const next = moveFrame(from.frame, delta);
      write(next, from.ratio, from.shift);
      if (done) commitVideo(from, next, from.ratio);
      return;
    }
    const next = moveSource(from.frame, delta);
    write(next, from.ratio, { x: from.shift.x + (from.frame.x - next.x), y: from.shift.y + (from.frame.y - next.y) });
  };
  /**
   * Ends a resize or move that did not commit. Escape, leaving the window or being disabled puts the frame back; so does a
   * video's change of source or seek, whose frame was only previewed, while a frame or revision written elsewhere stays.
   * @param restore - Whether the selection frame asks for it back.
   */
  const onCancel = (restore: boolean): void => {
    const from = began.current;
    began.current = null;
    if (from === null) return;
    const untouched = writes.count === from.writes && from.revision === videoRevision;
    if (restore || (isVideo && untouched)) write(from.frame, from.ratio, from.shift);
  };
  // The four outside bands of a live video, from the frame's corner in canvas pixels, which leave the source an unpainted hole its controls show through.
  const frameWidth = frame.width * box.width; const frameHeight = frame.height * box.height;
  const sourceLeft = -frame.x * box.width; const sourceTop = -frame.y * box.height;
  const bands = [
    { side: 'top', left: 0, top: 0, width: frameWidth, height: sourceTop },
    { side: 'bottom', left: 0, top: sourceTop + box.height, width: frameWidth, height: frameHeight - sourceTop - box.height },
    { side: 'left', left: 0, top: sourceTop, width: sourceLeft, height: box.height },
    { side: 'right', left: sourceLeft + box.width, top: sourceTop, width: frameWidth - sourceLeft - box.width, height: box.height },
  ];
  return (
    <SelectionFrame
      testIdPrefix='mini-tool-expand'
      at={at}
      box={box}
      rect={toRect(frame)}
      ratio={ratio === 'free' ? null : ratioValue(ratio)}
      zoom={zoom}
      outside={liveVideo ? 'none' : 'checker'}
      tone='selected'
      drawable={false}
      toBoxPoint={toBoxPoint}
      resizeTo={resizeTo}
      onMoveBy={onMoveBy}
      onPreview={onPreview}
      onCommit={onCommit}
      onCancel={onCancel}
      writtenElsewhere={`${writes.count}|${videoRevision ?? ''}|${videoSourceEpoch ?? ''}|${videoSeekEpoch ?? ''}|${ratio}`}
      disabled={exporting || videoDisabled === true}
      passThrough={liveVideo}
      zIndex={liveVideo ? VIEWPORT_TOP_Z : undefined}
      onContextMenu={(event) => { event.stopPropagation(); onNodeContextMenu(event, node.internals.userNode); }}
      behind={liveVideo ? (startMove) => (
        // `pointer-events-auto` on the bands because the viewport hands pointer events back per node only.
        <div data-testid='video-expand-background' className='pointer-events-none absolute' style={{ left: frame.x * box.width, top: frame.y * box.height, width: frameWidth, height: frameHeight }}>
          {bands.filter((band) => band.width > 0 && band.height > 0).map(({ side, ...band }) => <div key={side} data-testid={`video-expand-background-${side}`} role='presentation' className={`pointer-events-auto absolute ${grown && !exporting ? 'cursor-move' : ''}`} style={{ ...band, zIndex: node.internals.z - 1, ...checkerboardStyle(scale, { x: sourceLeft - band.left, y: sourceTop - band.top }) }} onPointerDown={(event) => { if (grown) startMove(event); }} />)}
        </div>
      ) : undefined}
    >
      {isVideo || view.src === null ? undefined : (startMove) => (
        <img
          data-testid='mini-tool-expand-source'
          src={view.src ?? undefined}
          alt=''
          draggable={false}
          className={`absolute touch-none select-none ${grown && !exporting ? 'cursor-move' : ''}`}
          // Placed from inside the frame's border, so the border is taken off to keep the copy at the picture's own place.
          style={{ left: -frame.x * box.width - scale, top: -frame.y * box.height - scale, width: box.width, height: box.height }}
          onPointerDown={(e) => { if (grown) startMove(e); }}
        />
      )}
    </SelectionFrame>
  );
}
