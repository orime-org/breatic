// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import * as React from 'react';
import { ArrowLeftRight, Film } from 'lucide-react';
import type { FrameRate } from '@breatic/shared';
import { clampTransitions, clipFrameOnOutput, planVideoTimeline, transitionDurationBounds, transitionOutputSize, type VideoPlanGrid, type VideoToolDraftById, type VideoToolTimelineClip } from '@breatic/shared/mini-tools';
import { formatDecimal } from '@web/lib/format-decimal';
import { secondsText } from '@web/lib/seconds-text';
import { valuesLine } from '@web/lib/values-line';
import { Button } from '@web/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@web/components/ui/dialog';
import { ScrollArea } from '@web/components/ui/scroll-area';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@web/components/ui/select';
import { isTierLimitRefusal } from '@web/data/tier-limit/tier-limit-prompt';
import { EMPTY_TIMELINE_WEB_RESOLUTION } from '@web/data/yjs/timeline-arrangement';
import { useTranslation } from '@web/i18n/use-translation';
import { isEditableTarget } from '@web/lib/is-editable-target';
import { toast } from '@web/lib/toast';
import { useBoxSize } from '@web/lib/use-box-size';
import { CreditLine } from '@web/spaces/canvas/_shared/CreditLine';
import { matchHistoryShortcut } from '@web/spaces/canvas/canvas-history-shortcut';
import { plannedRunRefusalText } from '@web/spaces/canvas/mini-tool/start-planned-video-run';
import { VideoNumericInput } from '@web/spaces/canvas/mini-tool/video/VideoNumericInput';
import { ratesOf } from '@web/spaces/canvas/mini-tool/video/video-tool-edit';
import {
  TRANSITION_TRACK_IDS, transitionTimelineDocument, VideoTimelinePreview, type VideoTimelineFormat,
} from '@web/spaces/canvas/mini-tool/video/VideoTimelinePreview';
import { gridSeconds, hundredths } from '@web/spaces/canvas/video-presentation/frame-grid-time';
import { TIMELINE_TRACK_HEADER_PX } from '@web/spaces/timeline/timeline-zoom';
import { TimelineTrackArea } from '@web/spaces/timeline/TimelineTrackArea';
import { useCanvasStore } from '@web/stores/canvas';

export interface VideoTimelineDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  draft: VideoToolDraftById['video.transitions'];
  onChange: (draft: VideoToolDraftById['video.transitions']) => void;
  inputNames: ReadonlyMap<string, string>;
  disabled: boolean;
  /** Exports; resolves with the press outcome. */
  onRun: () => Promise<unknown> | undefined;
  /** Why the panel's Run cannot run now; Export says it instead of exporting (canvas design §10 editor × export). */
  runBlockedReason?: string;
  /** Each input's selected version grid, by input id (frames-split §7.13). */
  inputGrids?: ReadonlyMap<string, VideoPlanGrid>;
  /** Each input's selected display size and whether it presents with transparency, by input id. */
  inputFormats?: ReadonlyMap<string, VideoTimelineFormat>;
  /** What the export costs, as the panel's footer says it; nothing is drawn while it is empty. */
  creditText?: string;
  /** On the payer's key, the full sentence its short name stands for. */
  creditDetail?: string;
  /** On the payer's key, the credits the export takes as well. */
  creditAlso?: string;
  /** The Project whose videos the preview reads; without it the preview is not shown. */
  projectId?: string;
}

const TRANSITION_KEYS = { cut: 'transitionCut', fade: 'transitionFade', wipeLeft: 'transitionWipeLeft', wipeRight: 'transitionWipeRight' } as const;
// A Cut switched to another type starts this long, within its bounds (demo timeline-editor.tsx transition select).
const FIRST_TRANSITION_SECONDS = 0.4;
// As wide as its column: a longer name ends in an ellipsis before the arrow.
const SELECT_CLASS = 'min-w-0 [&>span]:truncate [&>svg]:shrink-0';
const OVERLAP_FIELD = 'video-clip-overlap';
// The composition drawn while the first clip's size is still unknown.
const FALLBACK_FORMAT: VideoTimelineFormat = { width: 960, height: 540, transparent: false };
const NO_GRIDS: ReadonlyMap<string, VideoPlanGrid> = new Map();
const NO_FORMATS: ReadonlyMap<string, VideoTimelineFormat> = new Map();
const NO_IDS: ReadonlySet<string> = new Set();
const NO_VIEWS = new Map();
const PLACEMENT = { magnet: false, linkage: false };

/**
 * A frame rate as the composition row shows it: at most two decimals, trailing zeros dropped (30, 29.97, 23.98).
 * @param fps - The exact rate.
 * @returns The text.
 * @throws {never} Never.
 */
function fpsText(fps: FrameRate): string {
  return formatDecimal(fps.numerator / fps.denominator, 2);
}

/**
 * The clips after a Dialog edit: the transition keeps its type with its seconds held within its bounds on the output grid,
 * and becomes a Cut only when no transition fits (shared `clampTransitions`, the check admission shares).
 * @param clips - The ordered clips.
 * @param grids - Each input's grid.
 * @returns The clips.
 * @throws {never} Never.
 */
function normalize(clips: readonly VideoToolTimelineClip[], grids: ReadonlyMap<string, VideoPlanGrid>): VideoToolTimelineClip[] {
  const rates = ratesOf(clips, grids);
  if (rates === null) return [...clips];
  try {
    return clampTransitions(clips, rates);
  } catch {
    return [...clips];
  }
}

/**
 * The timeline workspace: the preview, the selected clip's and the transition's settings, the two tracks and Export.
 * @param props - The Dialog's props.
 * @returns The workspace.
 * @throws {never} Never.
 */
function TimelineWorkspace(props: VideoTimelineDialogProps): React.JSX.Element {
  const t = useTranslation();
  const { draft, disabled, onChange, inputNames } = props;
  const grids = props.inputGrids ?? NO_GRIDS;
  const formats = props.inputFormats ?? NO_FORMATS;
  const clips = draft.params.clips;
  const [selected, setSelected] = React.useState(clips[0]?.clipId ?? '');
  const [frame, setFrame] = React.useState(0);
  const [exporting, setExporting] = React.useState(false);
  const [invalidFields, setInvalidFields] = React.useState<ReadonlySet<string>>(new Set());
  const invalidChange = React.useCallback((key: string, invalid: boolean): void => {
    setInvalidFields((before) => { const next = new Set(before); if (invalid) next.add(key); else next.delete(key); return next.size === before.size && [...next].every((value) => before.has(value)) ? before : next; });
  }, []);
  const seekRef = React.useRef<((frame: number) => void) | null>(null);
  const clip = clips.find((item) => item.clipId === selected) ?? clips[0];
  // The one transition sits between the two clips and is carried by the first (demo editJunction).
  const junction = clips.length === 2 ? clips[0]! : null;
  const rates = React.useMemo(() => ratesOf(clips, grids), [clips, grids]);
  const bounds = React.useMemo(() => {
    if (junction === null || rates === null) return null;
    try {
      return transitionDurationBounds(clips, rates);
    } catch {
      return null;
    }
  }, [junction, rates, clips]);
  const first = clips[0];
  const firstFormat = first === undefined ? undefined : formats.get(first.inputId);
  const firstInfo = first === undefined ? undefined : draft.inputs.find((input) => input.inputId === first.inputId)?.mediaInfo;
  // The output is transparent when either clip is, as export decides (canvas design §4 transitions row).
  const transparent = clips.some((item) => formats.get(item.inputId)?.transparent === true);
  // The preview frame is the export's output frame (`transitionOutputProfile`).
  const { width, height } = transitionOutputSize({ width: firstFormat?.width ?? firstInfo?.width ?? FALLBACK_FORMAT.width, height: firstFormat?.height ?? firstInfo?.height ?? FALLBACK_FORMAT.height }, transparent);
  const format = React.useMemo((): VideoTimelineFormat => ({ width, height, transparent }), [width, height, transparent]);
  const displays = React.useMemo(() => new Map(draft.inputs.flatMap((input) => {
    const known = formats.get(input.inputId);
    const size = known ?? (input.mediaInfo?.width !== undefined && input.mediaInfo.height !== undefined ? { width: input.mediaInfo.width, height: input.mediaInfo.height } : undefined);
    return size === undefined ? [] : [[input.inputId, { width: size.width, height: size.height }] as const];
  })), [draft.inputs, formats]);
  const value = React.useMemo(() => transitionTimelineDocument(clips, draft.inputs, grids, displays, inputNames, format), [clips, draft.inputs, grids, displays, inputNames, format]);
  const rateMap = React.useMemo(() => new Map(Object.entries(rates ?? {})), [rates]);
  const labels = React.useMemo(() => ({ visual: [], nameOf: (trackId: string): string | null => {
    const at = TRANSITION_TRACK_IDS.indexOf(trackId as typeof TRANSITION_TRACK_IDS[number]);
    const item = at < 0 ? undefined : clips[at];
    return item === undefined ? null : `${at + 1} · ${inputNames.get(item.inputId) ?? ''}`;
  } }), [clips, inputNames]);
  // A trimmed outer end has room to be dragged back into: before the first clip as much of its trimmed head, after the
  // second as much of its untrimmed remainder, each at most the kept timeline's length so that a short piece of a long
  // video keeps at least a third of the lane. One drag of a start takes back at most the lead; the next has the room counted again.
  const kept = value === null ? 1 : value.timeline.frameCount;
  const extent = React.useMemo((): number => {
    if (value === null || rates === null) return 2;
    const whole = planVideoTimeline(clips.map((item, at) => at === 1 ? { ...item, out: Math.max(item.out, grids.get(item.inputId)!.frameCount) } : item), rates).frameCount;
    return kept + Math.min(whole - kept, kept) + 1;
  }, [value, rates, clips, grids, kept]);
  const lead = Math.min(first?.in ?? 0, kept);
  const lastFrame = value === null ? Infinity : value.timeline.frameCount - 1;
  // The lead and the extent fill the lane; four pixels a frame until the lane is laid out.
  // ponytail: fit-to-width only, a zoom control when long clips need finer trims.
  const [tracks, setTracks] = React.useState<HTMLDivElement | null>(null);
  const tracksBox = useBoxSize(tracks);
  const pixelsPerFrame = tracksBox === null ? 4 : Math.max(1, tracksBox.width - TIMELINE_TRACK_HEADER_PX) / (lead + extent);
  const [transport, setTransport] = React.useState<HTMLDivElement | null>(null);
  /**
   * Commits one complete edit.
   * @param next - The next clips.
   * @param selection - The clip to keep selected.
   * @throws {never} Never.
   */
  const commit = React.useCallback((next: readonly VideoToolTimelineClip[], selection?: string): void => {
    if (disabled) return;
    if (selection !== undefined) setSelected(selection);
    onChange({ ...draft, params: { clips: normalize(next, grids) } });
  }, [disabled, onChange, draft, grids]);
  // A trim's travel in output frames becomes frames of the clip's own grid by the shared mapping the export uses (frames-split
  // §7.16), so a clip on another rate moves by single frames of its own grid. A start goes back no further than the lead
  // before frame 0, as the drag's preview shows.
  const trim = React.useCallback((clipId: string, mode: 'trim-start' | 'trim-end', deltaFrames: number): void => {
    const at = clips.findIndex((candidate) => candidate.clipId === clipId);
    const item = clips[at];
    const grid = item === undefined ? undefined : grids.get(item.inputId);
    const output = first === undefined ? undefined : grids.get(first.inputId);
    if (item === undefined || grid === undefined || output === undefined) return;
    const travel = mode === 'trim-start' ? Math.max(deltaFrames, -((value?.timeline.clips[at]?.startFrame ?? 0) + lead)) : deltaFrames;
    const shift = clipFrameOnOutput({ startFrame: 0, inFrame: 0, fps: grid.fps }, travel, output.fps);
    const edge = mode === 'trim-start' ? { in: Math.min(item.out - 1, Math.max(0, item.in + shift)) } : { out: Math.max(item.in + 1, Math.min(grid.frameCount, item.out + shift)) };
    if ((edge.in ?? item.in) === item.in && (edge.out ?? item.out) === item.out) return;
    commit(clips.map((candidate) => candidate.clipId === clipId ? { ...candidate, ...edge } : candidate), clipId);
  }, [clips, grids, first, commit, value, lead]);
  const select = React.useCallback((clipId: string | null): void => { if (clipId !== null) setSelected(clipId); }, []);
  const seek = React.useCallback((target: number): void => { const to = Math.min(target, lastFrame); setFrame(to); seekRef.current?.(to); }, [lastFrame]);
  // An edit that ends the timeline before the playhead brings it to the new last frame; playback itself never passes that frame.
  React.useEffect(() => { if (frame > lastFrame) seek(lastFrame); }, [frame, lastFrame, seek]);
  const ignore = React.useCallback((): void => undefined, []);
  const viewport = React.useRef<HTMLDivElement>(null);
  /**
   * Edits the one transition between the two clips, whichever clip is selected.
   * @param transition - The next transition.
   * @throws {never} Never.
   */
  function editJunction(transition: VideoToolTimelineClip['transition']): void {
    if (junction !== null) commit(clips.map((item, index) => index === 0 ? { ...item, transition } : item));
  }
  /**
   * Swaps the two clips; the transition stays between them, carried by the new first clip (demo swap()).
   * @throws {never} Never.
   */
  function swap(): void {
    if (junction === null) return;
    commit([{ ...clips[1]!, transition: junction.transition }, { ...junction, transition: { kind: 'cut', duration: 0 } }]);
  }
  /**
   * Exports, or says why it cannot: an accepted export returns to the panel, a refused one stays here with its reason, which the
   * plan prompt tells for a reached ceiling.
   * @throws {never} The run's own failure path reports request failures.
   */
  async function exportTimeline(): Promise<void> {
    if (invalidFields.size > 0) { toast.warning(t('canvas.miniTool.videoUI.invalidNumber')); return; }
    if (props.runBlockedReason !== undefined) { toast.warning(props.runBlockedReason); return; }
    setExporting(true);
    try {
      const outcome = await props.onRun() as { kind?: string; error?: unknown } | undefined;
      if (outcome?.kind === 'done') props.onOpenChange(false);
      else if (outcome?.kind === 'failed' && !isTierLimitRefusal(outcome.error)) toast.error(plannedRunRefusalText(outcome.error, t));
    } finally {
      setExporting(false);
    }
  }
  const outputFps = first === undefined ? undefined : grids.get(first.inputId)?.fps;
  const compositionText = valuesLine([`${format.width} × ${format.height}`, outputFps === undefined ? null : t('canvas.miniTool.videoUI.framesPerSecond', { fps: fpsText(outputFps) }),
    value === null ? null : secondsText(formatDecimal(gridSeconds(value.timeline, value.timeline.frameCount), 2, 2))]);
  const clipGrid = clip === undefined ? undefined : grids.get(clip.inputId);
  return <div className='grid min-h-0 flex-1 grid-rows-[minmax(240px,1fr)_auto_auto]'>
    <div className='grid min-h-0 grid-cols-[minmax(0,1fr)_232px] border-y border-border'>
      <section className='grid min-h-0 min-w-0 grid-rows-[auto_minmax(0,1fr)] gap-3 bg-background p-4'>
        <div className='flex items-center justify-between gap-2'><h3 className='text-xs font-medium'>{t('canvas.miniTool.videoUI.timelineComposition')}</h3><bdi className='shrink-0 text-xs tabular-nums text-muted-foreground'>{compositionText}</bdi></div>
        {value === null ? <p className='text-xs text-muted-foreground'>{t('canvas.miniTool.videoUI.timelineEmpty')}</p>
          : props.projectId === undefined ? null : <VideoTimelinePreview projectId={props.projectId} value={value} rates={rateMap} format={format} frame={frame} onFrame={setFrame} seekRef={seekRef} transport={transport} />}
      </section>
      <aside className='grid min-h-0 grid-rows-[auto_minmax(0,1fr)] border-s border-border'>
        <h3 className='border-b border-border p-3 text-xs font-medium'>{t('canvas.miniTool.videoUI.timelineProperties')}</h3>
        <ScrollArea className='min-h-0'><fieldset disabled={disabled} className='grid min-w-0'>
          {clip === undefined ? <p className='p-3 text-xs text-muted-foreground'>{t('canvas.miniTool.videoUI.selectedClipEmpty')}</p> : <div className='grid min-w-0 gap-3 p-3'>
            <label className='grid min-w-0 gap-1.5 text-xs'>{t('canvas.miniTool.videoUI.selectedClip')}<Select value={clip.clipId} onValueChange={setSelected}><SelectTrigger className={SELECT_CLASS}><SelectValue /></SelectTrigger><SelectContent>{clips.map((item, index) => <SelectItem key={item.clipId} value={item.clipId}>{index + 1} · {inputNames.get(item.inputId)}</SelectItem>)}</SelectContent></Select></label>
            {clipGrid === undefined ? null : <div data-testid='video-clip-lengths' className='grid gap-1 text-xs tabular-nums text-muted-foreground'>
              <span>{t('canvas.miniTool.videoUI.sourceDuration')}: <bdi>{secondsText(formatDecimal(gridSeconds(clipGrid, clipGrid.frameCount), 2, 2))}</bdi></span>
              <span>{t('canvas.miniTool.videoUI.clipDuration')}: <bdi>{secondsText(formatDecimal(gridSeconds(clipGrid, clip.out - clip.in), 2, 2))}</bdi></span>
              <span><bdi dir='ltr'>{secondsText(formatDecimal(gridSeconds(clipGrid, clip.in), 2, 2))} → {secondsText(formatDecimal(gridSeconds(clipGrid, clip.out), 2, 2))}</bdi></span>
            </div>}
          </div>}
          <h3 className='border-y border-border p-3 text-xs font-medium'>{t('canvas.miniTool.videoUI.transitionBetween')}</h3>
          {junction === null ? null : <div className='grid min-w-0 gap-3 p-3'>
            <label className='grid min-w-0 gap-1.5 text-xs'>{t('canvas.miniTool.videoUI.transition')}<Select value={junction.transition.kind} disabled={disabled} onValueChange={(kind) => {
              if (kind !== 'cut' && bounds === null) { toast.warning(t('canvas.miniTool.videoUI.transitionTooShort')); return; }
              editJunction({ kind: kind as typeof junction.transition.kind, duration: kind === 'cut' ? 0 : junction.transition.duration || FIRST_TRANSITION_SECONDS });
            }}><SelectTrigger className={SELECT_CLASS}><SelectValue /></SelectTrigger><SelectContent>{(['cut', 'fade', 'wipeLeft', 'wipeRight'] as const).map((kind) => <SelectItem key={kind} value={kind} aria-disabled={kind !== 'cut' && bounds === null ? true : undefined} className='aria-disabled:opacity-50'>{t(`canvas.miniTool.videoUI.${TRANSITION_KEYS[kind]}`)}</SelectItem>)}</SelectContent></Select></label>
            {junction.transition.kind === 'cut' || bounds === null ? null : <label className='grid min-w-0 gap-1.5 text-xs'>{t('canvas.miniTool.videoUI.transitionDuration')}<VideoNumericInput key={`${junction.clipId}:overlap`} onInvalidChange={invalidChange} value={junction.transition.duration} label={t('canvas.miniTool.videoUI.transitionDuration')} testId={OVERLAP_FIELD} min={bounds.min} max={bounds.max} disabled={disabled} onChange={(duration) => editJunction({ ...junction.transition, duration })} /><span data-testid='video-clip-overlap-message' className={invalidFields.has(OVERLAP_FIELD) ? 'text-status-error-foreground' : 'text-muted-foreground'}>{invalidFields.has(OVERLAP_FIELD)
              ? t('canvas.miniTool.videoUI.transitionDurationInvalid', { min: hundredths(bounds.min, Math.ceil), max: hundredths(bounds.max, Math.floor) })
              : t('canvas.miniTool.videoUI.overlapLimit', { limit: secondsText(hundredths(bounds.max, Math.floor)) })}</span></label>}
          </div>}
        </fieldset></ScrollArea>
      </aside>
    </div>
    <section className='grid min-w-0 gap-2 px-4 py-3'>
      <div className='flex items-center justify-between gap-2'><div ref={setTransport} className='flex items-center gap-2' /><Button variant='outline' size='compact' disabled={junction === null || disabled} icon={<ArrowLeftRight className='size-3.5' />} onClick={swap}>{t('canvas.miniTool.videoUI.swapClips')}</Button></div>
      <div ref={setTracks} className='min-w-0'>{value === null ? null : <TimelineTrackArea document={value.document} labels={labels} failedIds={NO_IDS} selectedId={clip?.clipId ?? null} frame={frame} extent={extent}
        pixelsPerFrame={pixelsPerFrame} readOnly={disabled} snap={false} placement={PLACEMENT} web={EMPTY_TIMELINE_WEB_RESOLUTION} webClips={NO_VIEWS} uploads={NO_VIEWS}
        onSelect={select} onSeek={seek} onCommit={ignore} onVanished={ignore} onDraggingChange={ignore} viewportRef={viewport} onTrim={trim} lead={lead} kept={value.timeline.frameCount} />}</div>
    </section>
    <footer className='flex items-center justify-between gap-4 border-t border-border px-4 py-3'><p className='text-xs text-muted-foreground'>{t('canvas.miniTool.videoUI.timelineExportHint')}</p><div className='flex shrink-0 items-center gap-3'>{props.creditText ? <CreditLine text={props.creditText} detail={props.creditDetail} also={props.creditAlso} testId='video-timeline-credit' /> : null}<Button size='sm' aria-disabled={props.runBlockedReason === undefined && invalidFields.size === 0 ? undefined : true} disabled={disabled || clips.length === 0} loading={exporting} className='aria-disabled:opacity-50' icon={<Film className='size-3.5' />} onClick={() => { void exportTimeline(); }}>{t('canvas.miniTool.videoUI.export')}</Button></div></footer>
  </div>;
}

/**
 * Hands an undo or redo pressed in the Dialog outside a field to the canvas, whose own handler answers only its region.
 * @param event - The key press.
 * @throws {never} Never.
 */
function forwardHistoryKey(event: React.KeyboardEvent): void {
  if (isEditableTarget(event.target as Element | null)) return;
  const action = matchHistoryShortcut(event);
  if (action === null) return;
  event.preventDefault();
  useCanvasStore.getState().requestHistoryCommand(action);
}

/**
 * The transitions timeline in the existing modal primitive (canvas design line 101): the current video first, the two clips
 * trimmed on Timeline tracks, swapped, and joined by one transition; Export runs the panel's Run.
 * @param props - The current values and the callbacks that own edits.
 * @returns The Dialog.
 * @throws {never} Never.
 */
export function VideoTimelineDialog(props: VideoTimelineDialogProps): React.JSX.Element {
  const t = useTranslation();
  return <Dialog open={props.open} onOpenChange={props.onOpenChange}><DialogContent className='h-[min(820px,calc(100vh-32px))] min-w-[960px] max-w-[1440px]' data-testid='video-timeline-dialog' onKeyDown={forwardHistoryKey}><DialogHeader className='shrink-0'><DialogTitle>{t('canvas.miniTool.videoUI.editTimeline')}</DialogTitle><DialogDescription>{t('canvas.miniTool.videoUI.timelineInstructions')}</DialogDescription></DialogHeader>{props.open ? <TimelineWorkspace {...props} /> : null}</DialogContent></Dialog>;
}
