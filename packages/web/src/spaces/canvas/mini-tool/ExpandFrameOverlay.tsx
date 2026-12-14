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
import { TOOL_LAYER_CLASS } from '@web/spaces/canvas/mini-tool/tool-layer-input';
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
import { SelectionFrame, type BoxPoint, type ResizeDirection } from '@web/spaces/canvas/selection/SelectionFrame';
import { useWrittenElsewhere } from '@web/spaces/canvas/selection/use-written-elsewhere';

/**
 * An in-progress move of the content inside the frame (the image's source, or the frame around a live video), with the
 * frame, shift and ratio as they stood when it began and the frame it last wrote: a frame written by anyone else ends it.
 * The frame's own resizes are the shared selection frame's gestures.
 */
type Gesture = { pointerId: number; frame: ExpandFrame; shift: { x: number; y: number }; ratio: ExpandRatio; last: ExpandFrame; start: { x: number; y: number }; revision?: string; sourceEpoch?: number; seekEpoch?: number };

/** A handle's name by its direction across and down. */
const HANDLE_OF: Record<string, CropHandle> = { '-1,-1': 'nw', '0,-1': 'n', '1,-1': 'ne', '1,0': 'e', '1,1': 'se', '0,1': 's', '-1,1': 'sw', '-1,0': 'w' };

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
 * the frame's fill so the card's clip does not cut it. A drag ends on release,
 * on cancel, or when the frame is written by anyone else (a ratio preset, a
 * reset). Pointers are read in canvas pixels, without the grid nodes snap to,
 * so a zoom mid-drag keeps the grabbed point under the pointer. A right-click
 * opens the host's menu, as it does on the node. Rendered inside a
 * `ViewportPortal`.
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
  const gesture = React.useRef<Gesture | null>(null);
  // A video gesture ended by a change it did not make puts the frame back where it began, after the render that ended it.
  const cancelledVideoGesture = React.useRef<Gesture | null>(null);
  React.useEffect(() => {
    const cancelled = cancelledVideoGesture.current;
    cancelledVideoGesture.current = null;
    if (cancelled !== null && store.getState().miniTool?.toolId === 'video.expand') store.getState().setExpand({ frame: cancelled.frame, ratio: cancelled.ratio });
  });
  React.useEffect(() => {
    /**
     * Puts a move back where it began and ends it.
     * @throws {never} Never.
     */
    function cancel(): void {
      const held = gesture.current;
      if (held === null) return;
      gesture.current = null;
      if (held.revision === undefined || held.revision === videoRevision) store.getState().setExpand({ frame: held.frame, ratio: held.ratio, shift: held.shift });
    }
    /**
     * While a move runs only Escape counts, and it cancels; no other key reaches the canvas (design §5.4.1).
     * @param event - The key.
     * @throws {never} Never.
     */
    function onKey(event: KeyboardEvent): void {
      if (gesture.current === null) return;
      event.stopPropagation();
      event.preventDefault();
      if (event.key === 'Escape') cancel();
    }
    window.addEventListener('blur', cancel);
    window.addEventListener('keydown', onKey, true);
    return () => {
      window.removeEventListener('blur', cancel);
      window.removeEventListener('keydown', onKey, true);
    };
  }, [store, videoRevision]);
  // A resize started from this frame, for the video's commit and its put-back when cancelled.
  const resizeStart = React.useRef<{ frame: ExpandFrame; ratio: ExpandRatio; revision?: string } | null>(null);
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
  // A frame not drawn holds no handle to release a drag on: a panel closed
  // under it, a host gone, a source reset. A new opening starts with no view
  // and no source size, so it ends a drag begun in the one before. Nor is it
  // drawn before the model's catalog gives the long-side cap the handles stop at.
  if (
    gesture.current !== null &&
    (!drawn ||
      videoDisabled === true ||
      (draft.toolId === 'video.expand' && (gesture.current.revision !== videoRevision || gesture.current.sourceEpoch !== videoSourceEpoch || gesture.current.seekEpoch !== videoSeekEpoch)) ||
      expand.ratio !== gesture.current.ratio ||
      JSON.stringify(expand.frame) !== JSON.stringify(gesture.current.last))
  ) {
    if (gesture.current.revision !== undefined && gesture.current.revision === videoRevision) cancelledVideoGesture.current = gesture.current;
    gesture.current = null;
  }
  if (!drawn) return null;
  const { frame, ratio, shift } = expand;
  const { box } = view;
  // The picture's corner on the canvas: the node's place plus where it shows it.
  const origin = {
    x: node.internals.positionAbsolute.x + view.at.x,
    y: node.internals.positionAbsolute.y + view.at.y,
  };
  const exporting = draft.exporting;

  /**
   * A screen point on the canvas, off the grid nodes snap to.
   * @param e - The pointer event.
   * @returns The point in canvas pixels.
   */
  const onCanvas = (e: React.PointerEvent): { x: number; y: number } =>
    screenToFlowPosition({ x: e.clientX, y: e.clientY }, { snapToGrid: false });

  /**
   * Write the frame and remember it as this drag's own.
   * @param next - The frame.
   * @param nextShift - How far the picture has moved.
   * @param nextShift.x - Across, as a share of it.
   * @param nextShift.y - Down, as a share of it.
   */
  const write = (next: ExpandFrame, nextShift: { x: number; y: number }): void => {
    if (gesture.current !== null) gesture.current.last = next;
    writes.wrote(JSON.stringify(next));
    store.getState().setExpand({ frame: next, ratio, shift: nextShift });
  };

  /**
   * Begin a move of the content inside the frame.
   * @param e - The pointer-down event.
   */
  const begin = (e: React.PointerEvent): void => {
    if (e.button !== 0 || gesture.current !== null || exporting || videoDisabled === true) return;
    e.stopPropagation();
    e.currentTarget.setPointerCapture?.(e.pointerId);
    gesture.current = { pointerId: e.pointerId, frame, shift, ratio, last: frame, start: onCanvas(e), revision: videoRevision, sourceEpoch: videoSourceEpoch, seekEpoch: videoSeekEpoch };
  };

  /**
   * Follow the pointer with the move it began.
   * @param e - The pointer-move event.
   */
  const onMove = (e: React.PointerEvent): void => {
    const held = gesture.current;
    if (held === null || e.pointerId !== held.pointerId) return;
    const at = onCanvas(e);
    const delta = { x: (at.x - held.start.x) / box.width, y: (at.y - held.start.y) / box.height };
    // A video's source stays put, so its frame moves around it (canvas design §4 expand row).
    if (draft.toolId === 'video.expand') { write(moveFrame(held.frame, delta), shift); return; }
    const next = moveSource(held.frame, delta);
    write(next, { x: shift.x + (frame.x - next.x), y: shift.y + (frame.y - next.y) });
  };

  /**
   * End the drag its own pointer began.
   * @param e - The pointer-up or cancel event.
   */
  const onUp = (e: React.PointerEvent): void => {
    const held = gesture.current;
    if (held === null || e.pointerId !== held.pointerId) return;
    gesture.current = null;
    if (draft.toolId !== 'video.expand') return;
    if (e.type === 'pointercancel') store.getState().setExpand({ frame: held.frame, ratio: held.ratio });
    // A drag that ends on a frame equal to its start is no edit, though each move wrote a new frame object: committing
    // it would add the unchanged frame as one more undo step.
    else if (JSON.stringify(held.last) !== JSON.stringify(held.frame) && held.revision !== undefined && hostId !== null) onVideoFrameCommit?.(hostId, held.last, held.ratio, held.revision);
  };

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
   * A resize held to the expand's rules: the frame wraps the source, keeps the preset and stays within the long-side cap,
   * pulled from the handle the gesture holds (design §5.1, the handle rules of `resizeFrame`).
   * @param proposed - Where the handle would take the frame.
   * @param direction - The handle's direction.
   * @param from - The frame when the gesture began.
   * @returns The frame allowed.
   */
  const constrainResize = (proposed: CropRect, direction: ResizeDirection, from: CropRect): CropRect => {
    const handle = HANDLE_OF[`${direction[0]},${direction[1]}`];
    if (handle === undefined) return from;
    const pointer = {
      x: (direction[0] > 0 ? proposed.x + proposed.width : proposed.x) / box.width,
      y: (direction[1] > 0 ? proposed.y + proposed.height : proposed.y) / box.height,
    };
    return toRect(resizeFrame(toFrame(from), handle, pointer, ratio, sourceSize, cap));
  };
  /**
   * Shows a resize as it runs; the first one of a gesture remembers where it began.
   * @param rect - The frame now, null never.
   */
  const onPreview = (rect: CropRect | null): void => {
    if (rect === null) return;
    resizeStart.current ??= { frame, ratio, revision: videoRevision };
    write(toFrame(rect), shift);
  };
  /**
   * Keeps a finished resize or key; a video's frame is committed to its draft when it changed. Delete takes the frame back
   * to the source's own size.
   * @param rect - The frame, or null for the source's own size.
   */
  const onCommit = (rect: CropRect | null): void => {
    const began = resizeStart.current ?? { frame, ratio, revision: videoRevision };
    resizeStart.current = null;
    const next = rect === null ? ORIGINAL_FRAME : toFrame(rect);
    const nextRatio: ExpandRatio = rect === null ? 'free' : ratio;
    writes.wrote(JSON.stringify(next));
    store.getState().setExpand({ frame: next, ratio: nextRatio, shift: rect === null ? { x: 0, y: 0 } : shift });
    if (isVideo && began.revision !== undefined && hostId !== null && JSON.stringify(next) !== JSON.stringify(began.frame)) onVideoFrameCommit?.(hostId, next, nextRatio, began.revision);
  };
  /**
   * Puts a cancelled resize of a video back where it began, unless another revision has replaced it.
   */
  const onCancel = (): void => {
    const began = resizeStart.current;
    resizeStart.current = null;
    if (isVideo && began !== null && began.revision === videoRevision) store.getState().setExpand({ frame: began.frame, ratio: began.ratio });
  };
  /**
   * An arrow moves the content as a drag does: the image's source inside its frame, or the frame around a live video.
   * @param dx - Across, in the picture's pixels.
   * @param dy - Down, in the picture's pixels.
   */
  const onMoveBy = (dx: number, dy: number): void => {
    if (!grown || exporting || videoDisabled === true) return;
    if (isVideo) {
      const next = moveFrame(frame, { x: dx / box.width, y: dy / box.height });
      writes.wrote(JSON.stringify(next));
      store.getState().setExpand({ frame: next, ratio, shift });
      if (videoRevision !== undefined && hostId !== null && JSON.stringify(next) !== JSON.stringify(frame)) onVideoFrameCommit?.(hostId, next, ratio, videoRevision);
      return;
    }
    const next = moveSource(frame, { x: -dx / box.width, y: -dy / box.height });
    write(next, { x: shift.x + (frame.x - next.x), y: shift.y + (frame.y - next.y) });
  };
  // The four outside bands of a live video, in canvas pixels, which leave the source an unpainted hole its controls show through.
  const frameLeft = at.x + frame.x * box.width; const frameTop = at.y + frame.y * box.height;
  const frameWidth = frame.width * box.width; const frameHeight = frame.height * box.height;
  const sourceLeft = at.x - frameLeft; const sourceTop = at.y - frameTop;
  const bands = [
    { side: 'top', left: 0, top: 0, width: frameWidth, height: sourceTop },
    { side: 'bottom', left: 0, top: sourceTop + box.height, width: frameWidth, height: frameHeight - sourceTop - box.height },
    { side: 'left', left: 0, top: sourceTop, width: sourceLeft, height: box.height },
    { side: 'right', left: sourceLeft + box.width, top: sourceTop, width: frameWidth - sourceLeft - box.width, height: box.height },
  ];
  return (
    <>
      {liveVideo ? (
        // `pointer-events-auto` on the bands because the viewport hands pointer events back per node only.
        <div data-testid='video-expand-background' className={`${TOOL_LAYER_CLASS} pointer-events-none absolute touch-none`} style={{ left: frameLeft, top: frameTop, width: frameWidth, height: frameHeight }}
          onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={onUp}>
          {bands.filter((band) => band.width > 0 && band.height > 0).map(({ side, ...band }) => <div key={side} data-testid={`video-expand-background-${side}`} className={`pointer-events-auto absolute ${grown && !exporting ? 'cursor-move' : ''}`} style={{ ...band, zIndex: node.internals.z - 1, ...checkerboardStyle(scale, { x: sourceLeft - band.left, y: sourceTop - band.top }) }} onPointerDown={(event) => { if (grown) begin(event); }} onContextMenu={(event) => { event.stopPropagation(); onNodeContextMenu(event, node.internals.userNode); }} />)}
        </div>
      ) : null}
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
        toBoxPoint={TO_ORIGIN}
        bounds={null}
        constrainResize={constrainResize}
        onMoveBy={onMoveBy}
        onPreview={onPreview}
        onCommit={onCommit}
        onCancel={onCancel}
        writtenElsewhere={`${writes.count}|${videoRevision ?? ''}|${videoSourceEpoch ?? ''}|${videoSeekEpoch ?? ''}|${ratio}|${String(exporting)}`}
        disabled={exporting || videoDisabled === true}
        passThrough={liveVideo}
        zIndex={liveVideo ? VIEWPORT_TOP_Z : undefined}
        onContextMenu={(event) => { event.stopPropagation(); onNodeContextMenu(event, node.internals.userNode); }}
      >
        {isVideo || view.src === null ? null : (
          <img
            data-testid='mini-tool-expand-source'
            src={view.src}
            alt=''
            draggable={false}
            className={`${TOOL_LAYER_CLASS} absolute touch-none select-none ${grown && !exporting ? 'cursor-move' : ''}`}
            // Placed from inside the frame's border, so the border is taken off to keep the copy at the picture's own place.
            style={{ left: -frame.x * box.width - scale, top: -frame.y * box.height - scale, width: box.width, height: box.height }}
            onPointerDown={(e) => { if (grown) begin(e); }}
            onPointerMove={onMove}
            onPointerUp={onUp}
            onPointerCancel={onUp}
          />
        )}
      </SelectionFrame>
    </>
  );
}

/**
 * The expand frame draws nothing from a press, so it maps no pointer.
 * @returns The picture's corner.
 * @throws {never} Never.
 */
const TO_ORIGIN = (): BoxPoint => ({ x: 0, y: 0 });
