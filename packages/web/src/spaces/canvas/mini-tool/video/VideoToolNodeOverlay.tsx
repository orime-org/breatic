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
import type { CropRect } from '@web/lib/crop-math';
import { SelectionFrame, type BoxPoint } from '@web/spaces/canvas/selection/SelectionFrame';
import { useBoxSize } from '@web/lib/use-box-size';

// A person label's height (a text-xs line, py-1 and its borders: 26px) plus the 4px gap to its box.
const PERSON_LABEL_PX = 30;
// What the node player's control row covers at the frame's foot while it is shown over the video (MediaPlayer's
// `controls`: a --btn-inline button of 28px over pb-1.5); its gradient above stays see-through.
const PLAYER_CONTROLS_PX = 34;

/** The overlay's own corner, where the selection's picture sits. */
const ORIGIN = { x: 0, y: 0 };

/**
 * Stands in for the preview the overlay does not show elsewhere.
 * @returns Nothing.
 * @throws {never} Never.
 */
const IGNORE = (): void => undefined;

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
  /** The canvas zoom, which keeps the selection's handles and line one screen size. */
  zoom?: number;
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
  const region = props.region;
  // Only a tracked box moves with playback, so the layer reads the clock only while there is one.
  const shownTime = useShownTime(props.trackedBoxAt ? props.liveClock : undefined, props.presentedTime ?? null);
  const trackedBox = props.trackedBoxAt?.(shownTime) ?? null;
  // After tracking the selection box is drawn where the object is on the presented frame, in the success colour, and an
  // edit starts from there (execution design §10.3; demo SelectionOverlay).
  const following = trackedBox !== null;
  const shownBox = following ? trackedBox : region?.box ?? null;
  // A gesture commits only on the revision, source, seek and permission it started on, and leaving the window drops it.
  const [blurs, setBlurs] = React.useState(0);
  React.useEffect(() => {
    /**
     * Drops a running gesture when the document loses focus.
     * @throws {never} Never.
     */
    function drop(): void { setBlurs((count) => count + 1); }
    window.addEventListener('blur', drop);
    return () => window.removeEventListener('blur', drop);
  }, []);
  const edition = `${props.revision}|${props.sourceEpoch}|${props.seekEpoch}|${String(props.disabled)}|${blurs}`;
  const latest = React.useRef(props);
  latest.current = props;
  /**
   * The point under a pointer in the overlay's layout pixels, the canvas zoom taken out.
   * @param clientX - The pointer's x.
   * @param clientY - The pointer's y.
   * @returns The point.
   * @throws {never} Never.
   */
  const toBoxPoint = React.useCallback((clientX: number, clientY: number): BoxPoint => {
    const box = root?.getBoundingClientRect();
    if (box === undefined || rootSize === null || box.width <= 0 || box.height <= 0) return { x: 0, y: 0 };
    return { x: (clientX - box.left) / box.width * rootSize.width, y: (clientY - box.top) / box.height * rootSize.height };
  }, [root, rootSize]);
  /**
   * Writes a committed selection, normalized to the source; null clears the box and the points.
   * @param rect - The selection in layout pixels.
   * @throws {never} Never.
   */
  const commit = React.useCallback((rect: CropRect | null): void => {
    const { region: held, onRegion } = latest.current;
    if (held === undefined || onRegion === undefined || rootSize === null) return;
    if (rect === null) { onRegion({ box: null, points: [] }); return; }
    const x = unit(rect.x / rootSize.width); const y = unit(rect.y / rootSize.height);
    onRegion({ ...held, box: { x, y, width: Math.min(1 - x, rect.width / rootSize.width), height: Math.min(1 - y, rect.height / rootSize.height) } });
  }, [rootSize]);
  /**
   * Adds a point where the picture is pressed in point mode; Alt marks it negative.
   * @param at - The press in layout pixels.
   * @param event - The press.
   * @throws {never} Never.
   */
  const addPoint = React.useCallback((at: BoxPoint, event: React.PointerEvent): void => {
    const { region: held, onRegion } = latest.current;
    if (held === undefined || onRegion === undefined || rootSize === null) return;
    onRegion({ ...held, points: [...held.points, { x: unit(at.x / rootSize.width), y: unit(at.y / rootSize.height), label: event.altKey ? 'negative' : 'positive' }] });
  }, [rootSize]);
  const rect = shownBox === null || rootSize === null ? null
    : { x: shownBox.x * rootSize.width, y: shownBox.y * rootSize.height, width: shownBox.width * rootSize.width, height: shownBox.height * rootSize.height };
  // eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- Delete clears the points when no box takes it; the shared selection frame owns the box's keys.
  return <div ref={setRoot} role='group' onKeyDown={(event) => {
    if (props.disabled || region === undefined || props.onRegion === undefined) return;
    if (event.key !== 'Delete' && event.key !== 'Backspace') return;
    event.preventDefault(); event.stopPropagation(); props.onRegion({ box: null, points: [] });
  }} className='nodrag nopan nokey nowheel pointer-events-none absolute inset-0' data-testid='video-tool-node-overlay'>
    {region === undefined || rootSize === null ? null : <SelectionFrame testIdPrefix='video-tool-region' at={ORIGIN} box={rootSize} rect={rect} ratio={null}
      zoom={props.zoom ?? 1} outside='tint' tone={following ? 'success' : 'selected'} drawable={props.selection !== 'point'}
      onBarePress={props.selection === 'point' ? addPoint : undefined} toBoxPoint={toBoxPoint} onPreview={IGNORE} onCommit={commit}
      writtenElsewhere={edition} disabled={props.disabled || props.onRegion === undefined} />}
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
