// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import * as React from 'react';
import { Check } from 'lucide-react';
import { Button } from '@web/components/ui/button';
import { useTranslation } from '@web/i18n/use-translation';
import type { MiniToolAnalysisResult, VideoToolDraftById } from '@breatic/shared/mini-tools';
import type { TrackedBoxAt } from '@web/spaces/canvas/mini-tool/video/use-tracked-box';
import { useShownTime, type VideoPlaybackLiveClock } from '@web/spaces/canvas/mini-tool/video/VideoPlaybackStrip';
import { HANDLE_HIT_AREA } from '@web/spaces/canvas/crop/crop-source';
import { useBoxSize } from '@web/lib/use-box-size';

// A person label's height (a text-xs line, py-1 and its borders: 26px) plus the 4px gap to its box.
const PERSON_LABEL_PX = 30;
// What the node player's control row covers at the frame's foot while it is shown over the video (MediaPlayer's
// `controls`: a --btn-inline button of 28px over pb-1.5); its gradient above stays see-through.
const PLAYER_CONTROLS_PX = 34;

export type VideoEraseRegion = VideoToolDraftById['video.erase']['params']['region'];
export interface VideoToolNodeOverlayProps {
  region?: VideoEraseRegion;
  onRegion?: (region: VideoEraseRegion) => void;
  selection?: 'rectangle' | 'point';
  /** The box following the tracked object per presented time; the selection box is drawn there while present (§10.3). */
  trackedBoxAt?: TrackedBoxAt | null;
  /** The presented time the panel last rendered with. */
  presentedTime?: number | null;
  /** The source player's live clock, read every animation frame while it plays and a tracked box is shown, so only this layer re-renders. */
  liveClock?: VideoPlaybackLiveClock;
  /** Whether the tracking applies to the current selection, which the chip on the video says. */
  tracked?: boolean;
  /** The newest identification's people, each drawn at its face box on the anchor frame (execution design §9.1). */
  people?: Extract<MiniToolAnalysisResult, { kind: 'people' }>;
  /** The person bound to the active dialogue row, the one box drawn selected. */
  activePersonId?: string | null;
  /** Reports a pressed person box. */
  onPerson?: (personId: string) => void;
  /** The people a press would take past the people limit: dimmed and aria-disabled, their press still reported to say so. */
  cappedPersonIds?: ReadonlySet<string>;
  disabled: boolean;
  revision: string;
  sourceEpoch: number;
  seekEpoch: number;
}

/**
 * Keeps a point inside the original source's normalized bounds.
 * @throws {never} Never.
 * @param value - The current value value.
 * @returns The current value derived from these inputs.
 */
function unit(value: number): number { return Math.min(1, Math.max(0, value)); }

/**
 * Where a person label goes so it leaves its face visible: above the box when the room above holds it, else below the
 * box when that stays clear of the player controls, else beside the box. Above while the frame is not laid out.
 * @param faceBox - The face box, normalized to the frame.
 * @param faceBox.y - Its top.
 * @param faceBox.height - Its height.
 * @param frame - The frame in px.
 * @param frame.height - Its height.
 * @param frame.reservedBottom - What the player controls cover at its foot.
 * @param label - The label's height plus its gap, in px.
 * @returns The placement.
 * @throws {never} Never.
 */
export function personLabelPlacement(faceBox: { y: number; height: number }, frame: { height: number; reservedBottom: number }, label: number): 'above' | 'below' | 'side' {
  const H = frame.height;
  if (H <= 0 || faceBox.y * H >= label) return 'above';
  return (faceBox.y + faceBox.height) * H + label <= H - frame.reservedBottom ? 'below' : 'side';
}

/**
 * Draws the erase selection (execution design §10.3 overlay paragraph) or the lip-sync person boxes (§9.1) over the existing
 * source player.
 * @param props - The current draft geometry and source presentation epochs.
 * @returns The controlled source selection layer.
 * @throws {never} Never.
 */
export function VideoToolNodeOverlay(props: VideoToolNodeOverlayProps): React.JSX.Element {
  const t = useTranslation();
  const [root, setRoot] = React.useState<HTMLDivElement | null>(null);
  const rootSize = useBoxSize(root);
  // The overlay is portaled into MediaPlayer's `video-tool-overlay-host`, whose data-controls says whether the control row covers the frame's foot.
  const labelFrame = { height: rootSize?.height ?? 0, reservedBottom: root?.parentElement?.dataset.controls === 'shown' ? PLAYER_CONTROLS_PX : 0 };
  const [preview, setPreview] = React.useState<VideoEraseRegion | null>(null);
  const gesture = React.useRef<{ pointerId: number; x: number; y: number; region: VideoEraseRegion; mode: string; latest: VideoEraseRegion | null; revision: string; sourceEpoch: number; seekEpoch: number } | null>(null);
  const latest = React.useRef(props);
  latest.current = props;
  const region = preview ?? props.region;
  // Only a tracked box moves with playback, so the layer reads the clock only while there is one.
  const shownTime = useShownTime(props.trackedBoxAt ? props.liveClock : undefined, props.presentedTime ?? null);
  const trackedBox = props.trackedBoxAt?.(shownTime) ?? null;
  // After tracking the selection box is drawn where the object is on the presented frame, in the success colour, and an
  // edit starts from there (execution design §10.3; demo SelectionOverlay); a preview is the user's edit in progress.
  const following = preview === null && trackedBox !== null;
  const shownBox = following ? trackedBox : region?.box ?? null;
  React.useEffect(() => { gesture.current = null; setPreview(null); }, [props.revision, props.sourceEpoch, props.seekEpoch, props.disabled]);
  React.useEffect(() => {
    /**
     * Cancels local uncommitted geometry when the document loses focus.
     * @throws {never} Never.
     */
    function cancel(): void { gesture.current = null; setPreview(null); }
    window.addEventListener('blur', cancel);
    return () => window.removeEventListener('blur', cancel);
  }, []);
  /**
   * Converts screen-space pointers using the transformed source's actual box.
   * @param event - The current pointer event.
   * @returns A normalized point on the original source.
   * @throws {never} Never.
   */
  function point(event: React.PointerEvent): { x: number; y: number } {
    const box = root?.getBoundingClientRect();
    return box === undefined ? { x: 0, y: 0 } : { x: unit((event.clientX - box.left) / box.width), y: unit((event.clientY - box.top) / box.height) };
  }
  /**
   * Starts one attachment-scoped region edit from the authoritative revision.
   * @param event - The pointer that owns the gesture.
   * @param mode - Draw, move or one named source-box handle.
   * @throws {never} Never.
   */
  function begin(event: React.PointerEvent, mode: string): void {
    if (props.disabled || props.region === undefined || props.onRegion === undefined || event.button !== 0) return;
    event.preventDefault(); event.stopPropagation();
    root?.focus();
    const at = point(event);
    if (mode === 'draw' && props.selection === 'point') { props.onRegion({ ...props.region, points: [...props.region.points, { ...at, label: event.altKey ? 'negative' : 'positive' }] }); return; }
    gesture.current = { pointerId: event.pointerId, ...at, region: mode === 'draw' || shownBox === null ? props.region : { ...props.region, box: shownBox }, mode, latest: null, revision: props.revision, sourceEpoch: props.sourceEpoch, seekEpoch: props.seekEpoch };
    root?.setPointerCapture(event.pointerId);
  }
  /**
   * Updates only the transient geometry owned by this pointer.
   * @param event - The pointer's new source position.
   * @throws {never} Never.
   */
  function move(event: React.PointerEvent): void {
    const held = gesture.current;
    if (held === null || held.pointerId !== event.pointerId) return;
    event.stopPropagation();
    const at = point(event);
    const initial = held.region.box;
    let box: VideoEraseRegion['box'];
    if (held.mode === 'draw') box = { x: Math.min(held.x, at.x), y: Math.min(held.y, at.y), width: Math.abs(at.x - held.x), height: Math.abs(at.y - held.y) };
    else if (initial === null) return;
    else if (held.mode === 'move') box = { ...initial, x: Math.max(0, Math.min(1 - initial.width, initial.x + at.x - held.x)), y: Math.max(0, Math.min(1 - initial.height, initial.y + at.y - held.y)) };
    else {
      const left = held.mode.includes('w') ? Math.min(at.x, initial.x + initial.width) : initial.x;
      const top = held.mode.includes('n') ? Math.min(at.y, initial.y + initial.height) : initial.y;
      const right = held.mode.includes('e') ? Math.max(at.x, initial.x) : initial.x + initial.width;
      const bottom = held.mode.includes('s') ? Math.max(at.y, initial.y) : initial.y + initial.height;
      box = { x: left, y: top, width: right - left, height: bottom - top };
    }
    if (box.width > 0 && box.height > 0) { held.latest = { ...held.region, box }; setPreview(held.latest); }
  }
  /**
   * Commits only if no remote, source, seek or permission change superseded it.
   * @param event - The completing or cancelling pointer.
   * @throws {never} Never.
   */
  function finish(event: React.PointerEvent): void {
    const held = gesture.current;
    gesture.current = null;
    if (held !== null && held.pointerId === event.pointerId && event.type !== 'pointercancel' && !latest.current.disabled && latest.current.revision === held.revision && latest.current.sourceEpoch === held.sourceEpoch && latest.current.seekEpoch === held.seekEpoch && held.latest !== null) latest.current.onRegion?.(held.latest);
    setPreview(null);
  }
  // eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- The source selection group owns geometry keyboard commands; its handles remain native focusable buttons.
  return <div ref={setRoot} onPointerMove={move} onPointerUp={finish} onPointerCancel={finish} role='group' tabIndex={props.disabled ? undefined : 0} onKeyDown={(event) => {
    if (props.disabled || props.region === undefined || props.onRegion === undefined) return;
    if (event.key === 'Delete' || event.key === 'Backspace') { event.preventDefault(); event.stopPropagation(); props.onRegion({ box: null, points: [] }); return; }
    const box = shownBox;
    if (box === null || !['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) return;
    event.preventDefault(); event.stopPropagation();
    const delta = event.shiftKey ? 0.02 : 0.005;
    const dx = event.key === 'ArrowLeft' ? -delta : event.key === 'ArrowRight' ? delta : 0;
    const dy = event.key === 'ArrowUp' ? -delta : event.key === 'ArrowDown' ? delta : 0;
    const handle = event.target instanceof HTMLElement ? event.target.dataset.regionHandle : undefined;
    if (handle === undefined) props.onRegion({ ...props.region, box: { ...box, x: Math.min(1 - box.width, Math.max(0, box.x + dx)), y: Math.min(1 - box.height, Math.max(0, box.y + dy)) } });
    else {
      const left = handle.includes('w') ? unit(box.x + dx) : box.x;
      const top = handle.includes('n') ? unit(box.y + dy) : box.y;
      const right = handle.includes('e') ? unit(box.x + box.width + dx) : box.x + box.width;
      const bottom = handle.includes('s') ? unit(box.y + box.height + dy) : box.y + box.height;
      if (right > left && bottom > top) props.onRegion({ ...props.region, box: { x: left, y: top, width: right - left, height: bottom - top } });
    }
  }} className='nodrag nopan nokey nowheel pointer-events-none absolute inset-0 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring' data-testid='video-tool-node-overlay'>
    {props.region === undefined ? null : <div data-testid='video-tool-region-gesture' role='presentation' className='pointer-events-auto absolute inset-0 cursor-crosshair' onPointerDown={(event) => begin(event, 'draw')} onPointerMove={move} onPointerUp={finish} onPointerCancel={finish} />}
    {shownBox === null ? null : <div data-testid='video-tool-region-box' className={`pointer-events-auto absolute cursor-move border ${following ? 'border-status-success bg-status-success/10' : 'border-status-selected bg-status-selected/10'}`} style={{ left: `${shownBox.x * 100}%`, top: `${shownBox.y * 100}%`, width: `${shownBox.width * 100}%`, height: `${shownBox.height * 100}%` }} onPointerDown={(event) => begin(event, 'move')} onPointerMove={move} onPointerUp={finish} onPointerCancel={finish}>{['nw', 'ne', 'sw', 'se'].map((handle) => <Button key={handle} data-region-handle={handle} variant={null} size={null} disabled={props.disabled} className={`absolute size-2 rounded-none border bg-popover ${HANDLE_HIT_AREA} ${following ? 'border-status-success' : 'border-status-selected'}`} style={{ left: handle.includes('w') ? 0 : '100%', top: handle.includes('n') ? 0 : '100%', transform: 'translate(-50%,-50%)', cursor: `${handle}-resize` }} onPointerDown={(event) => begin(event, handle)} onPointerMove={move} onPointerUp={finish} onPointerCancel={finish} />)}</div>}
    {region?.points.map((at, index) => <Button key={index} variant={null} size={null} disabled={props.disabled} className={`pointer-events-auto absolute size-3 -translate-x-1/2 -translate-y-1/2 rounded-full border border-status-selected bg-popover ${HANDLE_HIT_AREA}`} style={{ left: `${at.x * 100}%`, top: `${at.y * 100}%` }} onClick={() => props.onRegion?.({ ...region, points: region.points.filter((_, position) => position !== index) })}>{at.label === 'positive' ? '+' : '−'}</Button>)}
    {/* Demo FaceOverlay: only the active row's person is drawn selected; the others carry the crop frame's two-tone line. A label
        hangs its own height (a line, padding and borders) and a gap above its box, never above the frame's top edge; where that
        would cover the face it goes the same gap below the box, or beside the box toward the frame's centre (personLabelPlacement). */}
    {props.people?.people.map((person, index) => {
      const active = props.activePersonId === person.personId; const capped = props.cappedPersonIds?.has(person.personId) === true; const onRight = person.faceBox.x + person.faceBox.width / 2 > 0.5;
      const placement = personLabelPlacement(person.faceBox, labelFrame, PERSON_LABEL_PX);
      const labelStyle = placement === 'above' ? { top: `max(-1lh - 0.75rem - 2px, ${-person.faceBox.y / person.faceBox.height * 100}%)` }
        : placement === 'below' ? { top: 'calc(100% + 0.25rem)' } : { top: 0, [onRight ? 'right' : 'left']: 'calc(100% + 0.25rem)' };
      return <Button key={person.personId} variant={null} size={null} disabled={props.disabled} aria-pressed={active} aria-disabled={capped ? true : undefined} className={`pointer-events-auto absolute rounded-none border focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring aria-disabled:opacity-50 ${active ? 'border-dashed border-status-selected bg-status-selected/10' : 'border-background outline outline-foreground'}`} style={{ left: `${person.faceBox.x * 100}%`, top: `${person.faceBox.y * 100}%`, width: `${person.faceBox.width * 100}%`, height: `${person.faceBox.height * 100}%` }} onClick={(event) => { event.stopPropagation(); props.onPerson?.(person.personId); }}><span data-placement={placement} className={`absolute whitespace-nowrap rounded-chrome border border-border bg-popover px-1.5 py-1 text-xs ${placement === 'side' ? '' : onRight ? 'right-0' : 'left-0'} ${active ? 'ring-1 ring-status-selected' : ''}`} style={labelStyle}>{t('canvas.miniTool.videoUI.personNumber', { number: index + 1 })}</span></Button>;
    })}
    {/* The chip says what the panel cannot show where the user acts: how to start, and that the selection is tracked. */}
    {props.region === undefined || props.tracked !== true && (props.region.box !== null || props.region.points.length > 0) ? null : <span data-testid='video-tool-selection-status' className='pointer-events-none absolute left-1 top-1 flex items-center gap-1 rounded-chrome border border-border bg-popover px-1.5 py-0.5 text-xs'>{props.tracked === true ? <Check className='size-3 text-status-success' aria-hidden='true' /> : null}{t(props.tracked === true ? 'canvas.miniTool.videoUI.tracked' : props.selection === 'point' ? 'canvas.miniTool.videoUI.point' : 'canvas.miniTool.videoUI.drawBox')}</span>}
  </div>;
}
