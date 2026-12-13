// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import * as React from 'react';
import { useVideoFrameThumbnails } from '@web/spaces/canvas/mini-tool/video/use-video-frame-thumbnails';
import type { VideoPresentationSource } from '@web/spaces/canvas/video-presentation/types';
import { Skeleton } from '@web/components/ui/skeleton';
import { ArrowUpRight, AudioLines, Check, Film, MousePointer2, Plus, RefreshCw, RotateCcw, Scan, Square, Trash2, Users } from 'lucide-react';
import { getLocale, newId, type ModelEntry } from '@breatic/shared';
import { planVideoFrames, planVideoSplit, trackedMaskErrorSchema, trackedMaskRetryable, trackedMaskTaskRowCode, type MiniToolAnalysisRecord, type MiniToolAnalysisResult, type VideoPlanGrid, type VideoToolDraftById, type VideoToolId } from '@breatic/shared/mini-tools';
import { frameIndexOfMediaTime, frameMidpointSeconds, gridDuration, gridFrameCovering, gridSeconds } from '@web/spaces/canvas/video-presentation/frame-grid-time';
import { Button } from '@web/components/ui/button';
import { Input } from '@web/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@web/components/ui/select';
import { secondsLabel, useShownTime, VideoPlaybackStrip, type VideoPlaybackLiveClock } from '@web/spaces/canvas/mini-tool/video/VideoPlaybackStrip';
import type { SourceRangePlayback } from '@web/spaces/canvas/video-presentation/play-source-range';
import { ScrollArea } from '@web/components/ui/scroll-area';
import { Textarea } from '@web/components/ui/textarea';
import { latestMiniToolAnalysis } from '@web/data/api/mini-tool-analyses';
import { useKeyFailureWords } from '@web/features/byok/key-failure-words';
import { useTranslation } from '@web/i18n/use-translation';
import { toast } from '@web/lib/toast';
import { PARAM_OPTION_CLASS } from '@web/spaces/canvas/generate/ParamOptionGroup';
import { CreditLine } from '@web/spaces/canvas/_shared/CreditLine';
import { EXPAND_RATIOS, frameForRatio } from '@web/spaces/canvas/mini-tool/expand-frame';
import { currentPeopleResult, editDialogue, overPeopleLimit, transitionHostInputId, type EraseTrackingStatus } from '@web/spaces/canvas/mini-tool/video/video-tool-edit';
import { settledNote } from '@web/spaces/canvas/tasks/settled-note';
import { PreviewImg } from '@web/components/PreviewImg';
import { SlotTool } from '@web/spaces/canvas/generate/generate-tools';
import { useFollowCanvasViewport } from '@web/spaces/canvas/generate/use-follow-canvas-viewport';
import { ModelPicker } from '@web/spaces/canvas/generate/ModelPicker';
import { ChoiceMenu } from '@web/spaces/canvas/generate/ChoiceMenu';
import type { CanvasSecondsRange } from '@web/data/api/canvas';

/** How a lip-sync run matches a voice of another length, in the pill's order, each with its catalog name (inner#2384). */
const SYNC_MODE_KEYS = {
  cut_off: 'canvas.miniTool.video.lip-sync.syncMode.cut_off',
  silence: 'canvas.miniTool.video.lip-sync.syncMode.silence',
  loop: 'canvas.miniTool.video.lip-sync.syncMode.loop',
  bounce: 'canvas.miniTool.video.lip-sync.syncMode.bounce',
  remap: 'canvas.miniTool.video.lip-sync.syncMode.remap',
} as const;

/** A lip-sync model as the panel offers it: its catalog entry and the seconds its call takes, the maximum null where none. */
export type LipSyncModel = ModelEntry & CanvasSecondsRange;
/** The offered lip-sync models in order, the first the default, the tracking model's seconds and the run caps. */
export interface LipSyncChoices { models: LipSyncModel[]; tracking: CanvasSecondsRange; maxPeople?: number; maxDialogues?: number }

/** The erase panel's tracking line for each tracking status. */
const TRACKING_STATUS_KEY = {
  tracked: 'canvas.miniTool.videoUI.trackingReview', stale: 'canvas.miniTool.videoUI.trackingStale',
  ready: 'canvas.miniTool.videoUI.trackingReady', draw: 'canvas.miniTool.videoUI.drawBox',
} as const satisfies Record<EraseTrackingStatus, string>;

export interface VideoToolControlsProps<K extends VideoToolId = VideoToolId> {
  toolId: K;
  draft: VideoToolDraftById[K];
  /**
   * Writes an edited draft; a prompt keystroke also passes its field's current focus, so the keystrokes of one focus
   * can join one undo step.
   */
  onChange: (draft: VideoToolDraftById[K], typingFocus?: symbol) => void;
  analyses: readonly MiniToolAnalysisRecord[];
  previewSource?: VideoPresentationSource | null;
  /** The selected version's grid while the source is usable, otherwise null (frames-split §7.12). */
  grid: VideoPlanGrid | null;
  presentedTime: number | null;
  /** The source player's live clock, which the playback strip follows while the source plays. */
  liveClock?: VideoPlaybackLiveClock;
  disabled: boolean;
  /** Starts an analysis; false when nothing was sent, as before the player shows a frame for an anchored one. */
  onAnalyse: (kind: 'people' | 'scene_cuts' | 'tracked_mask') => boolean;
  /** Starts a new tracking of the selection a failed one was made for (execution design §10.3), leaving the draft as it is. */
  onRetryTracking?: (failed: MiniToolAnalysisRecord) => void;
  analysing: boolean;
  /** Whether a new analysis cannot start, as while the draft is stale (frames-split §7.13). */
  analysisDisabled?: boolean;
  /** An analysis's estimate, or on the payer's key the key's short name (inner#2048 execution design §12.6). */
  analysisCreditText?: string;
  /** On the payer's key, the tracking estimate's sentence shown on hover. */
  analysisCreditDetail?: string;
  /** On the payer's key, the credits the tracking takes as well. */
  analysisCreditAlso?: string;
  /** What a finished tracking actually used, shown where its estimate was (canvas design §4 erase row). */
  analysisActualCreditText?: string;
  /**
   * Whether the values set on another version's grid are marked invalid, the split cuts outside the grid or the erase
   * range's Start and End: only once Apply to this video found them (demo rebind).
   */
  outsideMarked?: boolean;
  onInvalidChange?: (key: string, invalid: boolean) => void;
  onSeek?: (time: number) => void;
  /** Plays exactly one source range in the node's player (canvas design §4 split row preview). */
  onPlayRange?: (start: number, end: number) => SourceRangePlayback;
  sourceEpoch?: number;
  seekEpoch?: number;
  /** How the erase selection is drawn on the node. */
  regionSelection?: 'rectangle' | 'point';
  onRegionSelection?: (selection: 'rectangle' | 'point') => void;
  /** Why "Track selection" cannot track this selection now; a press shows it (execution design §10.2, §10.4). */
  trackBlockedReason?: string;
  /** Whether the erase tracking applies to the current selection, no longer applies, or has not been made. */
  trackingStatus?: EraseTrackingStatus;
  /** The source's display size an expansion's ratio frames wrap (the presentation's, sample aspect ratio applied). */
  expandSize?: { width: number; height: number };
  /** Opens the newest ready remove-background result of this source; absent while there is none. */
  onOpenResult?: () => void;
  /** The draft slot a running canvas pick fills, such as a dialogue row's audio (`dialogue:<id>`). */
  pickingSlot?: string | null;
  /** Each draft input's name on screen, by input id. */
  inputNames?: ReadonlyMap<string, string>;
  /** The cover of the node each draft input came from, by input id, for an input that holds none. */
  inputCovers?: ReadonlyMap<string, string>;
  /** Starts or ends the canvas pick that fills a draft slot. */
  onPick?: (key: string) => void;
  /** Ends a running canvas pick. */
  onEndPick?: () => void;
  /** Makes a lip-sync dialogue row the active one, which a person box pressed on the node fills. */
  onActiveDialogue?: (dialogueId: string) => void;
  /** The lip-sync models to choose from, the tracking range and the caps. */
  lipSync?: LipSyncChoices;
  /** Where the source's real picture ends, in seconds, which a cut-off lip-sync dialogue starts before; absent while unknown. */
  videoEnd?: number;
  /** Each transitions input's selected version grid, by input id, which the clip lengths are read on. */
  inputGrids?: ReadonlyMap<string, VideoPlanGrid>;
  /** Opens the transitions timeline Dialog. */
  onEditTimeline?: () => void;
}

const NO_NAMES: ReadonlyMap<string, string> = new Map();

type IdentifiedPerson = Extract<MiniToolAnalysisResult, { kind: 'people' }>['people'][number];

/**
 * A person's face thumbnail, or the people icon for a person without one.
 * @param props - Component props.
 * @param props.person - The person; absent while none is chosen.
 * @returns The 20px picture.
 * @throws {never} Never.
 */
function PersonFace({ person }: { person: IdentifiedPerson | undefined }): React.JSX.Element {
  const thumbnail = person?.artifactRefs.find((artifact) => artifact.role === 'thumbnail')?.canonicalURL;
  return <span className='relative size-5 shrink-0 overflow-hidden rounded-content-xs bg-muted'>{thumbnail === undefined ? <Users className='absolute inset-0 m-auto size-3.5 text-muted-foreground' /> : <img src={thumbnail} alt='' className='size-full object-cover' />}</span>;
}

/**
 * The lip-sync people and dialogue section (canvas design line 98; demo lip-sync-controls.tsx): identification, one row per
 * dialogue with its person, audio and start time, Add dialogue, the source's playback strip and the model and duration
 * mode. A failed identification says its host task row's sentence and offers Retry (execution design §12.3, §13.6).
 * @param props - The panel props.
 * @returns The section.
 * @throws {never} Never.
 */
function PeopleDialogues(props: VideoToolControlsProps): React.JSX.Element {
  const t = useTranslation();
  const locale = getLocale();
  const syncModes = React.useMemo(
    () => Object.entries(SYNC_MODE_KEYS).map(([value, key]) => ({ value, label: t(key), testId: `video-sync-${value}` })),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the names read the active locale
    [locale],
  );
  const keys = useKeyFailureWords();
  const draft = props.draft as VideoToolDraftById['video.lip-sync'];
  const [open, setOpen] = React.useState(false);
  useFollowCanvasViewport(open);
  const record = latestMiniToolAnalysis(props.analyses.filter((item) => item.kind === 'people'));
  // Only the newest identification counts: a running or failed re-detect hides the earlier people (demo redetectPatch).
  const result = currentPeopleResult(props.analyses);
  const people = result?.people ?? [];
  const ready = result !== undefined;
  const failed = record?.status === 'failed';
  // A failed identification is said as its host node's task row says it: the stored task row code (§12.3).
  const stored = failed ? record.error : null;
  const failureText = stored === null ? null : settledNote({ status: stored.code === 'expired' ? 'expired' : 'failed', errorMessage: typeof stored.message === 'string' ? stored.message : 'tool_failed', content: null }, t, 'video', keys);
  const analysisOff = props.disabled || props.analysing || props.analysisDisabled === true;
  const rows = draft.params.dialogues;
  const maxPeople = props.lipSync?.maxPeople;
  const maxDialogues = props.lipSync?.maxDialogues;
  const rowsFull = maxDialogues !== undefined && rows.length >= maxDialogues;
  const names = props.inputNames ?? NO_NAMES;
  /**
   * Commits all rows at once, keeping only the audio inputs a row still uses.
   * @param next - The complete next rows.
   * @throws {never} Never.
   */
  function changeRows(next: typeof rows): void {
    const referenced = new Set(next.map((row) => row.audioInputId));
    props.onChange({ ...draft, inputs: draft.inputs.filter((input) => referenced.has(input.inputId)), params: { ...draft.params, dialogues: next } });
  }
  // Cut off drops what lies past the video's end, so a dialogue starting there would never be heard.
  const startEnd = draft.params.syncMode === 'cut_off' ? props.videoEnd : undefined;
  // The field ends before the video does and takes whole hundredths, so the last start it takes is the hundredth below the end.
  const lastStart = startEnd === undefined ? undefined : ((Math.ceil(startEnd * 100 - 1e-9) - 1) / 100).toFixed(2);
  // The start fields whose text is no time a dialogue can start at, each said under its own row (demo DialogueStartTime), by
  // whether it lies past the video's end.
  const [invalidStarts, setInvalidStarts] = React.useState<ReadonlyMap<string, boolean>>(new Map());
  const { onInvalidChange } = props;
  /**
   * Records a start field's validity for its row and reports it to the panel.
   * @param key - The field's test id.
   * @param invalid - Whether its text is invalid.
   * @param overMax - Whether it lies past the video's end.
   * @throws {never} Never.
   */
  const startInvalidChange = React.useCallback((key: string, invalid: boolean, overMax = false): void => {
    setInvalidStarts((before) => {
      if (!invalid && !before.has(key)) return before;
      const next = new Map(before);
      if (invalid) next.set(key, overMax); else next.delete(key);
      return next;
    });
    onInvalidChange?.(key, invalid);
  }, [onInvalidChange]);
  /**
   * Starts a people identification, saying the video is not ready when nothing could be sent.
   * @throws {never} Never.
   */
  function identifyPeople(): void {
    if (!props.onAnalyse('people')) toast.warning(t('canvas.miniTool.videoUI.preparingVideo'));
  }
  const status = props.analysing ? t('canvas.miniTool.videoUI.identifyingPeople') : failed ? failureText : ready ? (people.length === 0 ? t('canvas.miniTool.videoUI.peopleEmpty') : null) : t('canvas.miniTool.videoUI.peopleIdle');
  return <section className='grid min-w-0 gap-2.5' data-testid='video-lip-sync-controls'>
    <div className='flex items-center justify-between gap-3'>
      <span className='flex items-center gap-1.5 text-xs font-medium'><Users className='size-3.5' aria-hidden='true' />{t('canvas.miniTool.videoUI.dialoguePairs')}</span>
      <Button variant='outline' size='compact' data-testid='video-identify-people' loading={props.analysing} disabled={analysisOff} icon={<RefreshCw className='size-3' />} onClick={identifyPeople}>{t('canvas.miniTool.videoUI.redetectPeople')}{props.analysisCreditText === undefined ? null : <span className='text-xs text-muted-foreground'>{props.analysisCreditText}</span>}</Button>
    </div>
    {status === null ? null : failed && !props.analysing
      ? <div data-testid='video-people-failure' className='flex items-center justify-between gap-3 rounded-chrome border border-status-error-border bg-status-error-bg p-2 text-xs text-status-error-foreground'><span className='min-w-0 break-words'>{status}</span><Button variant='outline' size='compact' loading={props.analysing} disabled={analysisOff} onClick={identifyPeople}>{t('canvas.task.action.retry')}</Button></div>
      : <p className='rounded-chrome border border-border p-2.5 text-xs text-muted-foreground'>{status}</p>}
    <div className='grid grid-cols-[max-content_minmax(0,1fr)_8ch_24px] items-center gap-x-2 gap-y-1.5'>
      <span className='text-xs text-muted-foreground'>{t('canvas.miniTool.videoUI.targetPerson')}</span><span className='text-xs text-muted-foreground'>{t('canvas.miniTool.videoUI.dialogueAudio')}</span><span className='whitespace-nowrap text-xs text-muted-foreground'>{t('canvas.miniTool.videoUI.dialogueStartTime')}</span><span />
      {rows.map((row, index) => {
        const input = draft.inputs.find((item) => item.inputId === row.audioInputId);
        const selected = row.analysisRunId === result?.analysisRunId ? people.find((person) => person.personId === row.personId) : undefined;
        const startKey = `video-start-${row.dialogueId}`;
        const slotKey = `dialogue:${row.dialogueId}`;
        return <div key={row.dialogueId} className='col-span-4 grid grid-cols-subgrid items-center gap-x-2 gap-y-1.5' data-testid={`video-dialogue-${row.dialogueId}`} onFocusCapture={() => props.onActiveDialogue?.(row.dialogueId)}>
          <Select onOpenChange={setOpen} value={selected?.personId ?? ''} disabled={props.disabled || props.analysing || !ready || people.length === 0} onValueChange={(personId) => {
            if (overPeopleLimit(rows, row.dialogueId, personId, maxPeople)) { toast.warning(t('server.mini_tool.lipSyncTooManyPeople', { max: maxPeople ?? 0 })); return; }
            changeRows(editDialogue(rows, row.dialogueId, { personId, analysisRunId: result?.analysisRunId ?? null }));
          }}>
            <SelectTrigger data-testid={`video-person-${row.dialogueId}`} className='w-auto gap-1.5 px-2 text-xs data-[placeholder]:text-muted-foreground'><PersonFace person={selected} /><span className='min-w-0 flex-1 truncate text-left'><SelectValue placeholder={t('canvas.miniTool.videoUI.choosePerson')}>{selected === undefined ? undefined : t('canvas.miniTool.videoUI.personNumber', { number: people.indexOf(selected) + 1 })}</SelectValue></span></SelectTrigger>
            <SelectContent avoidCollisions={false}>{people.map((person, personIndex) => { const capped = overPeopleLimit(rows, row.dialogueId, person.personId, maxPeople); return <SelectItem key={person.personId} value={person.personId} aria-disabled={capped ? true : undefined} className='aria-disabled:opacity-50'><span className='flex items-center gap-2'><PersonFace person={person} />{t('canvas.miniTool.videoUI.personNumber', { number: personIndex + 1 })}{capped ? <span className='text-xs text-muted-foreground'>{t('canvas.miniTool.videoUI.personCapReached', { count: maxPeople ?? 0 })}</span> : null}</span></SelectItem>; })}</SelectContent>
          </Select>
          <div className={'min-w-0 [&>div]:min-w-0 [&>div>button:first-child]:h-[var(--control-height)] [&>div>button:first-child]:w-full [&>div>button:first-child]:min-w-0 [&>div>button:first-child]:flex-row [&>div>button:first-child]:justify-start [&>div>button:first-child]:gap-1.5 [&>div>button:first-child]:pr-6 [&>div>button:first-child>span]:truncate [&>div>button[aria-pressed=false]]:border-border [&>div>button[aria-pressed=true]]:border-active-border [&>div>button[aria-pressed=true]]:bg-accent [&>div>button[aria-pressed=true]]:text-foreground' + (input === undefined ? '' : ' [&>div>button:first-child>svg]:hidden [&>div>button:first-child]:pl-2')}>
            <SlotTool testId={`video-audio-${row.dialogueId}`} thumbnailTestId={`video-audio-thumbnail-${row.dialogueId}`} clearTestId={`video-audio-clear-${row.dialogueId}`} Icon={AudioLines} onPick={() => props.onPick?.(slotKey)} active={props.pickingSlot === slotKey} pick={input === undefined ? undefined : { kind: 'audio', url: input.url }} disabled={props.disabled} onClear={() => { if (props.pickingSlot === slotKey) props.onEndPick?.(); changeRows(editDialogue(rows, row.dialogueId, { audioInputId: null })); }} clearLabel={t('canvas.miniTool.panel.clearSlot')} label={input === undefined ? t('canvas.miniTool.videoUI.chooseDialogueAudio') : names.get(input.inputId) ?? ''} tip={t('canvas.miniTool.videoUI.pickAudio')} />
          </div>
          <div className='flex min-w-0 items-center gap-1'><VideoNumericInput value={row.startTime} label={`${t('canvas.miniTool.videoUI.dialogueStartTime')} ${index + 1}`} testId={startKey} min={0} max={startEnd} exclusiveMax disabled={props.disabled} onInvalidChange={startInvalidChange} onChange={(startTime) => changeRows(editDialogue(rows, row.dialogueId, { startTime }))} /><span className='text-xs text-muted-foreground'>s</span></div>
          <Button variant='ghost' size='compact' className='size-6 px-0' disabled={props.disabled} aria-label={t('canvas.miniTool.videoUI.removeDialogue')} onClick={() => { if (props.pickingSlot === slotKey) props.onEndPick?.(); changeRows(rows.length > 1 ? rows.filter((item) => item.dialogueId !== row.dialogueId) : [{ dialogueId: newId(), personId: null, analysisRunId: null, audioInputId: null, startTime: 0 }]); }}><Trash2 className='size-3.5' /></Button>
          {invalidStarts.has(startKey) ? <p className='col-span-4 text-right text-xs text-status-error-foreground'>{invalidStarts.get(startKey) === true && lastStart !== undefined ? t('canvas.miniTool.videoUI.dialogueStartPastEnd', { last: lastStart }) : t('canvas.miniTool.videoUI.dialogueStartInvalid')}</p> : null}
        </div>;
      })}
    </div>
    <Button variant='outline' size='compact' className='w-fit aria-disabled:opacity-50' disabled={props.disabled || props.analysing || !ready || people.length === 0} aria-disabled={rowsFull ? true : undefined} onClick={() => {
      if (rowsFull) { toast.warning(t('server.mini_tool.lipSyncTooManyDialogues', { max: maxDialogues })); return; }
      const dialogueId = newId();
      changeRows([...rows, { dialogueId, personId: null, analysisRunId: null, audioInputId: null, startTime: 0 }]);
      // The new row is the active one, so the next box pressed on the node fills it (demo addDialogue).
      props.onActiveDialogue?.(dialogueId);
    }} icon={<Plus className='size-3.5' />}>{t('canvas.miniTool.videoUI.addDialogue')}</Button>
    <p className='text-xs text-muted-foreground'>{t('canvas.miniTool.videoUI.dialogueTimingHint')}</p>
    {/* Demo lip-sync-controls.tsx: the source's playback strip, on which people are identified, above the model row. */}
    <VideoPlaybackStrip src={draft.source.canonicalURL} source={props.previewSource ?? null} duration={props.grid === null ? draft.source.mediaInfo.duration : gridDuration(props.grid)} aspect={draft.source.mediaInfo.width / draft.source.mediaInfo.height}
      presentedTime={props.presentedTime} liveClock={props.liveClock} onSeek={props.onSeek} />
    {/* Canvas design §4 lip-sync row: the bottom row holds the model on the left and the duration mode on the right. */}
    <div data-testid='video-lipsync-bottom-row' className='flex items-center gap-1.5'>{props.lipSync === undefined || props.lipSync.models.length === 0 ? null : <ModelPicker models={props.lipSync.models} value={draft.params.modelId ?? props.lipSync.models[0]!.name} disabled={props.disabled} onChange={(modelId) => props.onChange({ ...draft, params: { ...draft.params, modelId } })} />}<ChoiceMenu value={draft.params.syncMode} options={syncModes} triggerTestId='video-sync-mode' triggerClassName='shrink-0 rounded-full' side='top' avoidCollisions={false} onOpenChange={setOpen} disabled={props.disabled} onSelect={(syncMode) => props.onChange({ ...draft, params: { ...draft.params, syncMode: syncMode as typeof draft.params.syncMode } })} /></div>
  </section>;
}

/**
 * The transitions input (canvas design §4 transitions row, §28): one slot for the video joined to the current one, the two
 * clips' summary in timeline order with each clip's length on its own grid, and Edit timeline once a video is picked.
 * @param props - The panel props.
 * @returns The section.
 * @throws {never} Never.
 */
function TransitionsInput(props: VideoToolControlsProps): React.JSX.Element {
  const t = useTranslation();
  const draft = props.draft as VideoToolDraftById['video.transitions'];
  const names = props.inputNames ?? NO_NAMES;
  const hostId = transitionHostInputId(draft);
  const input = draft.inputs.find((item) => item.inputId !== hostId);
  return <><span className='text-xs text-muted-foreground'>{t('canvas.miniTool.videoUI.videoInputs')}</span>
    <div className='flex flex-wrap gap-2'><SlotTool testId='video-timeline-input' thumbnailTestId='video-timeline-thumbnail' clearTestId='video-timeline-clear' Icon={Film} onPick={() => props.onPick?.('timeline')} active={props.pickingSlot === 'timeline'}
      pick={input === undefined ? undefined : { kind: 'video', url: input.url, thumbnail: input.cover }} disabled={props.disabled}
      onClear={() => {
        if (input === undefined) return;
        if (props.pickingSlot === 'timeline') props.onEndPick?.();
        const { [input.inputId]: _cleared, ...refs } = draft.presentationRef ?? {};
        props.onChange({ ...draft, inputs: draft.inputs.filter((item) => item.inputId !== input.inputId), ...(draft.presentationRef === undefined ? {} : { presentationRef: refs }),
          params: { clips: draft.params.clips.filter((clip) => clip.inputId !== input.inputId).map((clip) => ({ ...clip, transition: { kind: 'cut' as const, duration: 0 } })) } });
      }} clearLabel={t('canvas.miniTool.panel.clearSlot')} label={t(input === undefined ? 'canvas.miniTool.videoUI.addVideoSlot' : 'canvas.miniTool.videoUI.video')} tip={t('canvas.miniTool.videoUI.pickVideo')} /></div>
    <p className='text-xs text-muted-foreground'>{t('canvas.miniTool.videoUI.timelineSlotHint')}</p>
    {/* What Run will join, in timeline order (tools design §4 transitions row: the two clips' summary). */}
    <div className='grid grid-cols-[minmax(0,1fr)] gap-2'>{draft.params.clips.map((clip, index) => {
      const clipInput = draft.inputs.find((item) => item.inputId === clip.inputId);
      const cover = clipInput?.cover ?? props.inputCovers?.get(clip.inputId);
      const grid = props.inputGrids?.get(clip.inputId);
      return <div key={clip.clipId} data-testid='video-timeline-clip-summary' className='flex items-center gap-2 rounded-chrome border border-border p-2 text-xs'>{cover === undefined ? <span className='flex h-8 w-14 shrink-0 items-center justify-center'><Film className='size-4 text-muted-foreground' aria-hidden='true' /></span> : <PreviewImg src={cover} alt='' className='h-8 w-14 shrink-0 rounded-content-xs object-cover' />}<span className='min-w-0 flex-1 truncate'>{index + 1} · {names.get(clip.inputId) ?? t('canvas.miniTool.videoUI.video')}</span>{grid === undefined ? null : <span className='shrink-0 tabular-nums text-muted-foreground'>{((clip.out - clip.in) * grid.fps.denominator / grid.fps.numerator).toFixed(2)} s</span>}</div>;
    })}</div>
    {input === undefined || props.onEditTimeline === undefined ? null : <Button variant='outline' size='sm' onClick={props.onEditTimeline}>{t('canvas.miniTool.videoUI.editTimeline')}</Button>}</>;
}

interface NumericProps {
  value: number;
  label: string;
  testId: string;
  min: number;
  max?: number;
  exclusiveMin?: boolean;
  exclusiveMax?: boolean;
  disabled: boolean;
  onChange: (value: number) => void;
  /** Reports whether the shown text is invalid, and whether that is a number past `max`. */
  onInvalidChange?: (key: string, invalid: boolean, overMax?: boolean) => void;
  /** Shows the stored value unmarked even outside the limits; typed text is still checked. */
  storedUnmarked?: boolean;
  /** Marks the field invalid whatever it holds, as a value found outside the selected version is. */
  marked?: boolean;
  /** Called when the field loses focus; with it, Enter also leaves the field. */
  onSettle?: () => void;
}

/**
 * Retains partial numeric edits while only committing valid persisted values.
 * @throws {never} Never.
 * @param props - The current values and the callbacks that own edits.
 * @returns The current value derived from these inputs.
 */
export function VideoNumericInput(props: NumericProps): React.JSX.Element {
  const { value: persisted, testId, onInvalidChange } = props;
  const [text, setText] = React.useState(String(props.value));
  const written = React.useRef(props.value);
  const onChange = React.useRef(props.onChange);
  onChange.current = props.onChange;
  const shown = text.trim() === '' ? NaN : Number(text);
  const overMax = Number.isFinite(shown) && props.max !== undefined && (shown > props.max || props.exclusiveMax === true && shown === props.max);
  const invalid = !Number.isFinite(shown) || shown < props.min || (props.exclusiveMin === true && shown === props.min) || overMax;
  // The one writer: the shown number once it is accepted and not yet written, after a keystroke or after a limit moved
  // under refused text. Declared before the sync below, so in the commit where the stored value changes elsewhere the
  // shown text is not written back over it.
  React.useEffect(() => {
    if (!invalid && shown !== written.current) {
      written.current = shown;
      onChange.current(shown);
    }
  }, [invalid, shown]);
  React.useEffect(() => {
    if (persisted !== written.current) {
      written.current = persisted;
      setText(String(persisted));
    }
  }, [persisted]);
  // Reported under the field's current key whenever the shown text, a limit or the key changes, so a row that moves to
  // another position or a limit that moves under the text still blocks the run.
  React.useEffect(() => {
    onInvalidChange?.(testId, invalid, overMax);
    return () => onInvalidChange?.(testId, false);
  }, [onInvalidChange, testId, invalid, overMax]);
  const { onSettle } = props;
  return <Input type='text' inputMode='decimal' autoComplete='off' value={text} aria-label={props.label} data-testid={props.testId} aria-invalid={props.marked === true || invalid && !(props.storedUnmarked === true && shown === persisted)} disabled={props.disabled} className='h-[var(--control-height)] min-w-0 px-2 text-xs tabular-nums md:text-xs' onBlur={onSettle} onKeyDown={(event) => {
    if (event.key === 'Enter' && onSettle !== undefined) event.currentTarget.blur();
  }} onChange={(event) => setText(event.currentTarget.value)} />;
}

interface PromptProps {
  value: string;
  placeholder: string;
  disabled: boolean;
  /** Writes the field's whole text to the draft, with the field's current focus. */
  onCommit: (text: string, focus: symbol) => void;
}

/**
 * A prompt field that shows the stored text and writes the whole text to the draft on every keystroke, so the draft
 * revision is always the current one and a selection or Escape right after typing acts on it. Each keystroke carries the
 * field's current focus, a new one each time the field is entered, so the canvas undo can take back the keystrokes of
 * one focus as one step; a draft changed elsewhere shows in the field.
 * @param props - The stored text and the callback that writes it.
 * @returns The field.
 * @throws {never} Never.
 */
function VideoPromptInput(props: PromptProps): React.JSX.Element {
  const { onCommit } = props;
  const focus = React.useRef(Symbol('prompt-focus'));
  return <Textarea autoComplete='off' rows={3} className='resize-none text-sm' value={props.value} disabled={props.disabled} placeholder={props.placeholder}
    onFocus={() => { focus.current = Symbol('prompt-focus'); }} onChange={(event) => onCommit(event.currentTarget.value, focus.current)} />;
}

/**
 * Renders the approved parameter controls for the selected video tool.
 * @throws {Error} When a supplied grid or draft is malformed.
 * @param props - The current values and the callbacks that own edits.
 * @returns The current value derived from these inputs.
 */
export function VideoToolControls(props: VideoToolControlsProps): React.JSX.Element {
  const t = useTranslation();
  const keys = useKeyFailureWords();
  const previewFrames = React.useMemo(() => {
    if (props.toolId !== 'video.extract-frames' || props.grid === null) return [];
    const draft = props.draft as VideoToolDraftById['video.extract-frames'];
    if (draft.params.mode === 'current' && props.presentedTime === null) return [];
    const request = draft.params.mode === 'current' && props.presentedTime !== null ? { ...draft.params, frameIndex: frameIndexOfMediaTime(props.presentedTime, props.grid) } : draft.params;
    return planVideoFrames(props.grid, request).map((frame) => frame.frameIndex);
  }, [props.toolId, props.grid, props.draft, props.presentedTime]);
  switch (props.toolId) {
    case 'video.lip-sync': return <PeopleDialogues {...props} />;
    case 'video.transitions': return <TransitionsInput {...props} />;
    case 'video.expand': {
      const draft = props.draft as VideoToolDraftById['video.expand'];
      // Demo outpaint-controls.tsx: the image Expand panel's structure, its ratio heading over the grid.
      return <><div><p className='mb-1.5 text-xs font-medium text-muted-foreground'>{t('canvas.miniTool.param.aspect.label')}</p><div className='grid grid-cols-4 gap-1.5' data-testid='video-expand-ratios'>{EXPAND_RATIOS.map((ratio) => <Button key={ratio} variant={null} size={null} disabled={props.disabled} aria-current={draft.params.ratio === ratio} className={PARAM_OPTION_CLASS} onClick={() => props.onChange({ ...draft, params: { ...draft.params, ratio, frame: frameForRatio(ratio, props.expandSize ?? draft.source.mediaInfo, draft.params.frame) } })}>{ratio === 'free' ? t('common.freeRatio') : ratio}</Button>)}</div></div><VideoPromptInput value={draft.params.prompt} disabled={props.disabled} placeholder={t('canvas.miniTool.videoUI.expandPrompt')} onCommit={(prompt, focus) => props.onChange({ ...draft, params: { ...draft.params, prompt } }, focus)} /></>;
    }
    case 'video.erase': {
      const draft = props.draft as VideoToolDraftById['video.erase'];
      // The last tracking's failure, said as its host node's task row says it (execution design §12.3): the stored task row
      // code, or the one its analysis code is told as when the record holds none.
      const tracking = latestMiniToolAnalysis(props.analyses.filter((record) => record.kind === 'tracked_mask'));
      const stored = tracking?.status === 'failed' ? trackedMaskErrorSchema.safeParse(tracking.error) : undefined;
      const failure = stored === undefined ? null : stored.success ? stored.data : { code: 'failed' as const, message: undefined };
      const failureText = failure === null ? null : settledNote({ status: failure.code === 'expired' ? 'expired' : 'failed', errorMessage: failure.message ?? trackedMaskTaskRowCode(failure.code), content: null }, t, 'video', keys);
      const range = draft.params.range;
      const hasSelection = draft.params.region.box !== null || draft.params.region.points.length > 0;
      const grid = props.grid;
      const analysisOff = props.disabled || props.analysing || props.analysisDisabled === true;
      // The range is grid frames; the strip and the fields show it in seconds (frames-split §7.16 range row).
      const shownRange = grid === null ? null : { start: gridSeconds(grid, range.start), end: gridSeconds(grid, range.end) };
      // The fields show them rounded up to the millisecond, as the split cut rows do (`cutRowSeconds`); a rounded time typed
      // back covers the same frame, and the grid end rounded up is still the grid end.
      const fieldRange = shownRange === null ? null : { start: cutRowSeconds(shownRange.start), end: cutRowSeconds(shownRange.end) };
      /**
       * Commits a new range, given in seconds, as the grid frames it covers.
       * @param next - The range.
       * @param next.start - Its start in seconds.
       * @param next.end - Its end in seconds.
       * @throws {Error} When the edited draft fails its schema.
       */
      const setRange = (next: { start: number; end: number }): void => {
        if (grid === null) return;
        const start = Math.min(grid.frameCount - 1, Math.max(0, Math.round(next.start * grid.fps.numerator / grid.fps.denominator)));
        const end = Math.min(grid.frameCount, Math.max(start + 1, Math.round(next.end * grid.fps.numerator / grid.fps.denominator)));
        props.onChange({ ...draft, params: { ...draft.params, range: { start, end } } });
      };
      // Demo main.tsx erase branch: the range strip, the tracking status on a line of its own, the two equal selection modes
      // and clear, the tracking cost and Track selection on the right, then the failure line and the prompt.
      return <>
        <VideoPlaybackStrip src={draft.source.canonicalURL} source={props.previewSource ?? null} duration={grid === null ? draft.source.mediaInfo.duration : gridDuration(grid)}
          aspect={draft.source.mediaInfo.width / draft.source.mediaInfo.height} presentedTime={props.presentedTime} liveClock={props.liveClock} onSeek={props.onSeek}
          {...(shownRange === null ? {} : { range: shownRange, onRangeChange: setRange, rangeLabel: t('canvas.miniTool.videoUI.timeRange') })} {...(grid === null ? {} : { rangeStep: gridSeconds(grid, 1) })} disabled={props.disabled} />
        {shownRange === null || fieldRange === null || grid === null ? null : <div className='grid grid-cols-2 gap-2'>
          <label className='grid gap-1 text-xs'><span className='font-medium text-muted-foreground'>{t('canvas.miniTool.videoUI.rangeStart')}</span><VideoNumericInput value={fieldRange.start} label={t('canvas.miniTool.videoUI.rangeStart')} testId='video-range-start' exclusiveMax min={0} max={fieldRange.end} storedUnmarked marked={props.outsideMarked} disabled={props.disabled} onInvalidChange={props.onInvalidChange} onChange={(start) => setRange({ ...shownRange, start })} /></label>
          <label className='grid gap-1 text-xs'><span className='font-medium text-muted-foreground'>{t('canvas.miniTool.videoUI.rangeEnd')}</span><VideoNumericInput value={fieldRange.end} label={t('canvas.miniTool.videoUI.rangeEnd')} testId='video-range-end' exclusiveMin min={fieldRange.start} max={cutRowSeconds(gridDuration(grid))} storedUnmarked marked={props.outsideMarked} disabled={props.disabled} onInvalidChange={props.onInvalidChange} onChange={(end) => setRange({ ...shownRange, end })} /></label>
        </div>}
        <div className='flex items-center gap-2 text-xs text-muted-foreground'>
          <span aria-hidden='true' className={`size-2 shrink-0 rounded-full ${props.trackingStatus === 'tracked' ? 'bg-status-success' : 'bg-muted-foreground'}`} />
          <span data-testid='video-tracking-status'>{t(TRACKING_STATUS_KEY[props.trackingStatus ?? 'draw'])}</span>
        </div>
        <div data-testid='video-selection-row' className='grid grid-cols-[1fr_1fr_auto] items-center gap-1.5'>
          {([['rectangle', Square], ['point', MousePointer2]] as const).map(([mode, Icon]) => <Button key={mode} variant={null} size={null} data-testid={`video-region-selection-${mode}`} aria-current={(props.regionSelection ?? 'rectangle') === mode} disabled={props.disabled} className={`${PARAM_OPTION_CLASS} gap-1`} onClick={() => props.onRegionSelection?.(mode)}><Icon className='size-3' aria-hidden='true' />{t(`canvas.miniTool.videoUI.${mode}`)}</Button>)}
          <Button variant='ghost' size='compact' aria-label={t('canvas.miniTool.videoUI.clearSelection')} disabled={props.disabled || !hasSelection} onClick={() => props.onChange({ ...draft, params: { ...draft.params, region: { box: null, points: [] } } })}><RotateCcw className='size-3.5' /></Button>
        </div>
        <div data-testid='video-tracking-row' className='flex items-center justify-end gap-2'>
          {props.analysisActualCreditText !== undefined ? <CreditLine text={t('canvas.miniTool.videoUI.trackingActual', { credits: props.analysisActualCreditText })} testId='video-tracking-cost' />
            : props.analysisCreditText === undefined ? null
              : props.analysisCreditDetail !== undefined ? <CreditLine text={props.analysisCreditText} detail={props.analysisCreditDetail} also={props.analysisCreditAlso} testId='video-tracking-cost' />
                : <CreditLine text={t('canvas.miniTool.videoUI.trackingEstimate', { credits: props.analysisCreditText })} testId='video-tracking-cost' />}
          <Button variant='outline' size='sm' loading={props.analysing} icon={<Scan className='size-3.5' />} aria-disabled={props.trackBlockedReason === undefined ? undefined : true} disabled={analysisOff || !hasSelection} className='aria-disabled:opacity-50' onClick={() => { if (props.trackBlockedReason !== undefined) toast.warning(props.trackBlockedReason); else props.onAnalyse('tracked_mask'); }}>{t('canvas.miniTool.videoUI.trackObject')}</Button>
        </div>
        {failure === null || tracking === null ? null : <div data-testid='video-tracking-failure' className='flex items-center justify-between gap-3 rounded-chrome border border-status-error-border bg-status-error-bg p-2 text-xs text-status-error-foreground'><span className='min-w-0 break-words'>{failureText}</span>{trackedMaskRetryable(failure.code) ? <Button variant='outline' size='compact' loading={props.analysing} disabled={analysisOff} onClick={() => props.onRetryTracking?.(tracking)}>{t('canvas.task.action.retry')}</Button> : null}</div>}
        <VideoPromptInput value={draft.params.trackingPrompt} disabled={props.disabled} placeholder={t('canvas.miniTool.videoUI.trackingPrompt')} onCommit={(trackingPrompt, focus) => props.onChange({ ...draft, params: { ...draft.params, trackingPrompt } }, focus)} />
      </>;
    }
    case 'video.remove-bg': {
      const draft = props.draft as VideoToolDraftById['video.remove-bg'];
      // Canvas design §4 remove-background row: the source preview, the fixed kept audio and transparent output, and the newest ready result.
      return <><VideoPlaybackStrip src={draft.source.canonicalURL} source={props.previewSource ?? null} duration={props.grid === null ? draft.source.mediaInfo.duration : gridDuration(props.grid)} aspect={draft.source.mediaInfo.width / draft.source.mediaInfo.height} presentedTime={props.presentedTime} liveClock={props.liveClock} onSeek={props.onSeek} /><div className='flex items-center gap-1.5 text-xs'><Check className='size-3.5' aria-hidden='true' /><span>{t('canvas.miniTool.videoUI.preserveAudio')}</span></div><p className='text-xs text-muted-foreground'>{t('canvas.miniTool.videoUI.transparentOutput')}</p>{props.onOpenResult === undefined ? null : <Button variant='outline' size='sm' className='gap-1.5' onClick={props.onOpenResult}>{t('canvas.miniTool.videoUI.resultsReady')}<ArrowUpRight className='size-3.5' aria-hidden='true' /></Button>}</>;
    }
    case 'video.extract-frames': {
      const draft = props.draft as VideoToolDraftById['video.extract-frames'];
      const planned = previewFrames;
      /**
       * Chooses a frame mode; Current takes the presented time and waits for one.
       * @param mode - The mode.
       * @throws {never} Never.
       */
      const choose = (mode: typeof draft.params.mode): void => {
        if (mode === 'current' && (props.presentedTime === null || props.grid === null)) return;
        props.onChange({ ...draft, params: { ...draft.params, mode, ...(mode === 'current' && props.presentedTime !== null && props.grid !== null ? { frameIndex: frameIndexOfMediaTime(props.presentedTime, props.grid) } : {}) } });
      };
      // Canvas design §4 frames row: three equal buttons in one row; while the grid is not usable the panel shows only
      // its preparation status line (frames-split §10.6), and the modes stay usable (only Run waits).
      return <><div className='grid grid-cols-3 gap-1.5' data-testid='video-frame-modes'>{(['first', 'last', 'current'] as const).map((mode) => <Button key={mode} variant={null} size={null} data-testid={`video-frame-mode-${mode}`} aria-current={draft.params.mode === mode} disabled={props.disabled || mode === 'current' && props.presentedTime === null} className={PARAM_OPTION_CLASS} onClick={() => choose(mode)}>{t(`canvas.miniTool.videoUI.${mode}`)}</Button>)}</div>{props.grid === null ? null : <>{draft.params.mode === 'current' && props.presentedTime === null ? <p className='text-center text-xs text-muted-foreground'>{t('canvas.miniTool.videoUI.currentFrameUnavailable')}</p> : null}<VideoFramePreview source={props.previewSource ?? null} grid={props.grid} frames={planned} aspect={draft.source.mediaInfo.width / draft.source.mediaInfo.height} onSeek={props.onSeek} /></>}</>;
    }
    case 'video.split': {
      // Demo main.tsx split branch: Detect, then the cut editor once the grid is usable (frames-split §10.6: until then
      // only the preparation status line the container draws), then a failed detection's row with Retry.
      const failed = latestMiniToolAnalysis(props.analyses.filter((record) => record.kind === 'scene_cuts'))?.status === 'failed';
      return <><Button variant='outline' size='sm' data-testid='video-detect-scenes' loading={props.analysing} disabled={props.disabled || props.analysing || props.analysisDisabled === true} onClick={() => props.onAnalyse('scene_cuts')}>{t(props.analyses.some((record) => record.kind === 'scene_cuts') ? 'canvas.miniTool.videoUI.detectAgain' : 'canvas.miniTool.videoUI.detectScenes')}{props.analysisCreditText === undefined ? null : <span className='text-xs text-muted-foreground'>{props.analysisCreditText}</span>}</Button>
        {props.grid === null ? null : <VideoCutEditor {...props} grid={props.grid} />}
        {failed ? <div data-testid='video-detection-error' className='flex items-center justify-between gap-3 rounded-chrome border border-status-error-border bg-status-error-bg p-2 text-xs text-status-error-foreground'><span>{t('canvas.miniTool.videoUI.detectionError')}</span><Button variant='outline' size='compact' disabled={props.disabled || props.analysing || props.analysisDisabled === true} onClick={() => props.onAnalyse('scene_cuts')}>{t('canvas.task.action.retry')}</Button></div> : null}</>;
    }
  }
}

/**
 * The cuts as stored and shown (canvas design §4 split row): sorted, unique and inside the video, not snapped, so a typed
 * value stays what was typed; only the plan snaps them to frame starts. A cut at 0 or at or past the end is left out
 * rather than refused.
 * @param duration - The presentation's video end.
 * @param cuts - The stored or edited cuts.
 * @returns The normalized cuts.
 * @throws {never} Never.
 */
export function splitCuts(duration: number, cuts: readonly number[]): number[] {
  return [...new Set(cuts.filter((cut) => cut > 0 && cut < duration))].sort((a, b) => a - b);
}

/**
 * The stored cuts at or past the grid's end: frame numbers set on a longer grid of another version (frames-split §7.13),
 * which the plan cannot split at and which are shown for the user to adjust, never dropped or moved.
 * @param frameCount - The grid's frame count.
 * @param cuts - The stored cut frames.
 * @returns Those cuts, unique and in order.
 * @throws {never} Never.
 */
export function cutsOutsideGrid(frameCount: number, cuts: readonly number[]): number[] {
  return [...new Set(cuts.filter((cut) => cut >= frameCount))].sort((a, b) => a - b);
}

/** One cut row, its id kept while the row lives so the row's input and handle keep their element. */
interface CutRow { id: string; value: number }

/**
 * Gives each value the id of the first unused earlier row with that value, and a new id otherwise, so a row keeps its
 * element when the rows are reordered or merged.
 * @param previous - The rows shown before.
 * @param values - The values to show.
 * @returns The rows.
 * @throws {never} Never.
 */
function withRowIds(previous: readonly CutRow[], values: readonly number[]): CutRow[] {
  const free = [...previous];
  return values.map((value) => {
    const at = free.findIndex((row) => row.value === value);
    return { id: at < 0 ? newId() : free.splice(at, 1)[0]!.id, value };
  });
}

/**
 * A cut's frame start as its row shows it: rounded up to the millisecond, which stays inside that frame at any rate up to
 * 1000 fps, so the shown time typed back covers the same frame; the tolerance keeps an exact millisecond from rounding up.
 * @param seconds - The frame start.
 * @returns The shown seconds.
 * @throws {never} Never.
 */
function cutRowSeconds(seconds: number): number {
  return Math.ceil(seconds * 1000 - 1e-6) / 1000;
}

/**
 * Edits split cuts on the source clock (demo video-controls.tsx CutEditor and PlaybackStrip cuts): numbered handles on the
 * filmstrip that drag (committed once on release), step one frame with the arrow keys and go with Delete; the count with
 * Add at cursor; one row per cut; and one button per segment that plays exactly that range in the node's player.
 * Cuts are stored as grid frame numbers (frames-split §10.7 split row); the editor shows them as the seconds their frames
 * start at, and a typed or dragged time becomes the frame covering it.
 * @param props - The panel props and the usable grid.
 * @returns The cut editor.
 * @throws {z.ZodError} When the grid is malformed.
 */
function VideoCutEditor(props: VideoToolControlsProps & { grid: VideoPlanGrid }): React.JSX.Element {
  const t = useTranslation();
  const { grid } = props;
  const draft = props.draft as VideoToolDraftById['video.split'];
  const duration = gridDuration(grid);
  const cutFrames = React.useMemo(() => splitCuts(grid.frameCount, draft.params.cuts), [grid.frameCount, draft.params.cuts]);
  const cuts = React.useMemo(() => cutFrames.map((frame) => gridSeconds(grid, frame)), [grid, cutFrames]);
  const segments = React.useMemo(() => planVideoSplit(grid, cutFrames), [grid, cutFrames]);
  const outside = React.useMemo(() => cutsOutsideGrid(grid.frameCount, draft.params.cuts), [grid.frameCount, draft.params.cuts]);
  // A time typed into a row of a cut outside the grid, written when the field is left: the cut then moves among the rows
  // inside the grid, which would take the field away while it is typed.
  const outsideTyped = React.useRef(new Map<number, number>());
  /**
   * The cuts an edit writes: the edited cuts inside the grid, and those outside it unchanged.
   * @param frames - The edited cut frames inside the grid.
   * @returns The cuts to store.
   * @throws {never} Never.
   */
  const keepOutside = (frames: number[]): number[] => [...frames, ...outside];
  // Each handle sits on the frame start its cut splits at.
  const snapped = cuts;
  /**
   * The grid frames a list of shown times stand for, each the frame covering it.
   * @param values - Times in seconds.
   * @returns Frame numbers.
   * @throws {never} Never.
   */
  const toFrames = (values: readonly number[]): number[] => values.map((value) => gridFrameCovering(grid, value));
  // The rows while one is typed (`id`): written back in place so the typed text stays on its row (web AGENTS "Inputs send
  // what they show"). Leaving the field writes nothing: every reader normalizes, so the rows then show the ordered cuts.
  const [typing, setTyping] = React.useState<{ rows: CutRow[]; id: string } | null>(null);
  // The rows last shown, or those an edit just wrote, whose ids the next rows take by value so an edited row (a stepped or
  // dragged handle) keeps its element and focus.
  const shown = React.useRef<CutRow[]>([]);
  const rows = React.useMemo(() => typing?.rows ?? withRowIds(shown.current, cuts), [typing, cuts]);
  React.useLayoutEffect(() => { shown.current = rows; }, [rows]);
  const handles = React.useMemo(() => withRowIds(rows, cuts), [rows, cuts]);
  // A bin press keeps the focus where it is (its mousedown is prevented), so leaving a typed row does not reorder the rows
  // under the pointer before the click removes one.
  const [dragging, setDragging] = React.useState<{ index: number; time: number; moved: boolean } | null>(null);
  const gesture = React.useRef<string | null>(null);
  React.useEffect(() => { gesture.current = null; setDragging(null); }, [draft.revision, props.sourceEpoch, props.seekEpoch, props.disabled]);
  const [previewing, setPreviewing] = React.useState<{ start: number; end: number } | null>(null);
  const [playFailed, setPlayFailed] = React.useState(false);
  const playback = React.useRef<SourceRangePlayback | null>(null);
  React.useEffect(() => () => playback.current?.stop(), []);
  /**
   * Commits edited rows, their cuts normalized, keeping each row's id for the rows that follow.
   * @param next - The edited rows.
   * @throws {never} Never.
   */
  const commit = (next: CutRow[]): void => {
    shown.current = next;
    props.onChange({ ...draft, params: { ...draft.params, cuts: keepOutside(splitCuts(grid.frameCount, toFrames(next.map((row) => row.value)))) } });
  };
  /**
   * The handles with one cut moved.
   * @param index - The handle.
   * @param value - Its new cut.
   * @returns The rows.
   * @throws {never} Never.
   */
  const moveTo = (index: number, value: number): CutRow[] => handles.map((row, position) => position === index ? { id: row.id, value } : row);
  /**
   * The start of the frame under the pointer on the strip a handle sits on, the cut a drag there makes; a drag past either
   * end keeps one frame on that side, as the demo's drag stays inside the video.
   * @param event - The pointer event on a handle.
   * @returns The frame start in seconds.
   * @throws {never} Never.
   */
  const frameStartAt = (event: React.PointerEvent<HTMLElement>): number => {
    const box = event.currentTarget.parentElement?.getBoundingClientRect();
    const time = box === undefined || box.width <= 0 ? 0 : Math.max(0, Math.min(1, (event.clientX - box.left) / box.width)) * duration;
    const last = grid.frameCount - 1;
    // A one-frame video has no frame a cut can start, and the release below commits nothing at 0.
    return last < 1 ? 0 : gridSeconds(grid, Math.max(1, Math.min(last, gridFrameCovering(grid, time))));
  };
  /**
   * Writes a typed row in place, unsorted and not merged, so the typed text stays on the row being typed.
   * @param id - The typed row.
   * @param value - The typed number.
   * @throws {never} Never.
   */
  const type = (id: string, value: number): void => {
    const next = rows.map((row) => row.id === id ? { id, value } : row);
    setTyping({ rows: next, id });
    props.onChange({ ...draft, params: { ...draft.params, cuts: keepOutside(toFrames(next.map((row) => row.value))) } });
  };
  /**
   * Ends typing once the field is left; the rows then show the ordered cuts.
   * @throws {never} Never.
   */
  const settle = (): void => { setTyping(null); };
  /**
   * Removes a row; the row being typed, when it is another one, stays typed with its focus.
   * @param id - The removed row.
   * @throws {never} Never.
   */
  const remove = (id: string): void => {
    const next = rows.filter((row) => row.id !== id);
    shown.current = next;
    setTyping(typing !== null && typing.id !== id ? { rows: next, id: typing.id } : null);
    props.onChange({ ...draft, params: { ...draft.params, cuts: keepOutside(toFrames(next.map((row) => row.value))) } });
  };
  /**
   * Moves a cut outside the grid to the time typed into its row, or removes it.
   * @param cut - The cut outside the grid.
   * @param time - The typed time, or null to remove the cut.
   * @throws {never} Never.
   */
  const replaceOutside = (cut: number, time: number | null): void => {
    outsideTyped.current.delete(cut);
    const inside = time === null ? cutFrames : splitCuts(grid.frameCount, [...cutFrames, gridFrameCovering(grid, time)]);
    props.onChange({ ...draft, params: { ...draft.params, cuts: [...inside, ...outside.filter((other) => other !== cut)] } });
  };
  /**
   * Moves a cut one frame back or forward from the frame it splits at, keeping it inside the video.
   * @param index - The cut.
   * @param backwards - Whether to step back.
   * @throws {never} Never.
   */
  const step = (index: number, backwards: boolean): void => {
    const neighbour = cutFrames[index]! + (backwards ? -1 : 1);
    if (neighbour >= 1 && neighbour < grid.frameCount) commit(moveTo(index, gridSeconds(grid, neighbour)));
  };
  /**
   * Plays one segment in the node's player and shows it until it ends; a refused play says the media is unavailable. The
   * playback runs from its first frame's midpoint and rests on its last frame's midpoint, as every frame jump does
   * (frames-split §4.3): a seek to a frame boundary can show the neighbouring segment's frame.
   * @param first - The segment's first grid frame.
   * @param end - The grid frame boundary that ends it.
   * @throws {never} A refused play is shown.
   */
  const preview = (first: number, end: number): void => {
    playback.current?.stop();
    const start = gridSeconds(grid, first);
    const next = props.onPlayRange?.(frameMidpointSeconds(first, grid.fps), frameMidpointSeconds(end - 1, grid.fps));
    if (next === undefined) return;
    playback.current = next;
    setPreviewing({ start, end: gridSeconds(grid, end) });
    setPlayFailed(false);
    next.done.then(() => { if (playback.current === next) { playback.current = null; setPreviewing(null); } },
      () => { if (playback.current === next) { playback.current = null; setPreviewing(null); setPlayFailed(true); } });
  };
  const { onChange } = props;
  const add = React.useCallback((time: number): void => {
    const next = [...handles, { id: newId(), value: time }];
    shown.current = next;
    onChange({ ...draft, params: { ...draft.params, cuts: [...splitCuts(grid.frameCount, next.map((row) => gridFrameCovering(grid, row.value))), ...outside] } });
  }, [onChange, draft, grid, handles, outside]);
  return <div className='grid gap-2' data-testid='video-cut-editor'>
    <VideoPlaybackStrip src={draft.source.canonicalURL} source={props.previewSource ?? null} duration={duration} aspect={draft.source.mediaInfo.width / draft.source.mediaInfo.height} presentedTime={props.presentedTime} liveClock={props.liveClock} onSeek={props.onSeek}>
      {handles.map(({ id }, index) => <Button key={id} variant={null} size={null} data-testid={`video-cut-handle-${index}`} disabled={props.disabled} className='absolute inset-y-0 z-10 w-6 -translate-x-1/2 rounded-none' style={{ left: `${(dragging?.index === index ? dragging.time : snapped[index]!) * 100 / duration}%` }}
        onPointerDown={(event) => {
          if (event.button !== 0 || props.disabled) return;
          // Prevented so the press neither seeks the strip nor selects; focused by hand, so the keys then act on this handle.
          event.stopPropagation(); event.preventDefault();
          event.currentTarget.focus();
          event.currentTarget.setPointerCapture(event.pointerId);
          gesture.current = draft.revision;
          setDragging({ index, time: snapped[index]!, moved: false });
        }}
        onPointerMove={(event) => { if (dragging?.index !== index) return; event.stopPropagation(); setDragging({ index, time: frameStartAt(event), moved: true }); }}
        onPointerUp={(event) => {
          if (dragging?.index !== index) return;
          event.stopPropagation();
          // A press without a move only focuses the handle for the arrow keys; a drag commits where it was last drawn.
          const { time, moved } = dragging;
          const current = gesture.current === draft.revision && !props.disabled;
          gesture.current = null; setDragging(null);
          if (moved && current && time > 0 && time < duration) commit(moveTo(index, time));
        }}
        onPointerCancel={() => { gesture.current = null; setDragging(null); }}
        onKeyDown={(event) => {
          if (props.disabled) return;
          if (event.key === 'Delete' || event.key === 'Backspace') { event.preventDefault(); event.stopPropagation(); commit(handles.filter((_, position) => position !== index)); }
          else if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) { event.preventDefault(); event.stopPropagation(); step(index, event.key === 'ArrowLeft' || event.key === 'ArrowDown'); }
        }}><span className='h-full border-l border-status-selected' /><span className='absolute bottom-0 rounded-chrome-sm bg-popover px-1 text-xs text-foreground'>{index + 1}</span></Button>)}
      {outside.map((cut, index) => <span key={cut} data-testid={`video-cut-outside-marker-${index}`} className={`pointer-events-none absolute inset-y-0 right-0 border-r ${props.outsideMarked === true ? 'border-status-error' : 'border-status-selected'}`} />)}
    </VideoPlaybackStrip>
    <div className='flex items-center justify-between gap-2'><span data-testid='video-cut-count' className='text-xs text-muted-foreground'>{t('canvas.miniTool.videoUI.cutSummary', { cuts: segments.length - 1, segments: segments.length })}</span><AddCutButton grid={grid} starts={snapped} presentedTime={props.presentedTime} liveClock={props.liveClock} disabled={props.disabled} onAdd={add} /></div>
    {rows.length === 0 && outside.length === 0 ? <p className='text-xs text-muted-foreground'>{t('canvas.miniTool.videoUI.noCuts')}</p> : <ScrollArea className='max-h-48' viewportClassName='max-h-48'><div className='grid gap-2'>{rows.map(({ id, value: cut }, index) => <div key={id} className='flex items-center gap-2'><span className='text-xs'>{index + 1}</span><VideoNumericInput value={cutRowSeconds(cut)} label={`${t('canvas.miniTool.videoUI.cutPoint')} ${index + 1}`} testId={`video-cut-${index}`} min={0} exclusiveMin max={duration} exclusiveMax disabled={props.disabled} onInvalidChange={props.onInvalidChange} onChange={(value) => type(id, value)} onSettle={settle} /><span className='text-xs'>s</span><Button variant='ghost' size='compact' disabled={props.disabled} aria-label={t('canvas.miniTool.videoUI.removeCut')} onMouseDown={(event) => event.preventDefault()} onClick={() => remove(id)}><Trash2 className='size-3.5' /></Button></div>)}
      {/* A cut outside the grid shows its stored time until the user moves or removes it, marked invalid once Apply to this video found it (demo decision D9). */}
      {outside.map((cut, index) => <div key={cut} className='flex items-center gap-2'><span className='text-xs'>{rows.length + index + 1}</span><VideoNumericInput value={cutRowSeconds(gridSeconds(grid, cut))} label={`${t('canvas.miniTool.videoUI.cutPoint')} ${rows.length + index + 1}`} testId={`video-cut-outside-${index}`} min={0} exclusiveMin max={duration} exclusiveMax storedUnmarked={props.outsideMarked !== true} disabled={props.disabled} onChange={(value) => { outsideTyped.current.set(cut, value); }} onSettle={() => { const time = outsideTyped.current.get(cut); if (time !== undefined) replaceOutside(cut, time); }} /><span className='text-xs'>s</span><Button variant='ghost' size='compact' data-testid={`video-cut-outside-remove-${index}`} disabled={props.disabled} aria-label={t('canvas.miniTool.videoUI.removeCut')} onMouseDown={(event) => event.preventDefault()} onClick={() => replaceOutside(cut, null)}><Trash2 className='size-3.5' /></Button></div>)}</div></ScrollArea>}
    <div className='flex min-h-8 overflow-hidden rounded-chrome border border-border'>{segments.map((segment) => <Button key={segment.outputIndex} variant={null} size={null} data-testid={`video-segment-${segment.outputIndex}`} disabled={props.onPlayRange === undefined} className='min-w-0 rounded-none border-r border-border bg-accent px-1 py-2 text-xs last:border-r-0 hover-enabled:bg-accent-strong' style={{ flexGrow: segment.end - segment.start, flexBasis: 0 }} onClick={() => preview(segment.start, segment.end)}>{segment.outputIndex + 1}</Button>)}</div>
    {previewing === null ? null : <div data-testid='video-segment-preview' className='flex items-center justify-between gap-2 text-xs text-muted-foreground'><span className='tabular-nums'>{t('canvas.miniTool.videoUI.segmentPreview', { start: secondsLabel(previewing.start), end: secondsLabel(previewing.end) })}</span><Button variant='outline' size='compact' onClick={() => playback.current?.stop()}>{t('canvas.miniTool.videoUI.stopPreview')}</Button></div>}
    {playFailed ? <p className='text-xs text-status-error-foreground'>{t('canvas.miniTool.videoUI.mediaError')}</p> : null}
  </div>;
}

interface AddCutButtonProps { grid: VideoPlanGrid; starts: readonly number[]; presentedTime: number | null; liveClock?: VideoPlaybackLiveClock; disabled: boolean; onAdd: (time: number) => void }

/**
 * Add at cursor, available by the time the strip's head shows; a press reads the live clock, so a cut added while the
 * source plays lands where the head is, not at the time the panel last rendered with. A time makes a new cut when the
 * frame start it splits at, by planVideoSplit's snap rule, is after the first frame and not already a cut's; this is
 * read on every animation frame while the source plays, so it is not a whole plan.
 * @param props - The grid, the frame starts the cuts split at, the clock and the add command.
 * @returns The button.
 * @throws {never} Never.
 */
const AddCutButton = React.memo(function AddCutButton(props: AddCutButtonProps): React.JSX.Element {
  const t = useTranslation();
  const { grid, starts } = props;
  const duration = gridDuration(grid);
  /**
   * Whether a cut at this time would make a new segment.
   * @param time - The time, null while no frame is shown.
   * @returns True when it splits a segment.
   * @throws {never} Never.
   */
  const makesCut = (time: number | null): time is number => {
    if (time === null || !(time > 0 && time < duration)) return false;
    // The clock is the presented frame's mediaTime, whose grid frame is round(mediaTime × fps) (frames-split §4.3).
    const frame = frameIndexOfMediaTime(time, grid);
    return frame > 0 && !starts.includes(gridSeconds(grid, frame));
  };
  const shown = useShownTime(props.liveClock, props.presentedTime);
  return <Button variant='outline' size='compact' data-testid='video-add-cut' disabled={props.disabled || !makesCut(shown)} onClick={() => { const time = props.liveClock?.read() ?? props.presentedTime; if (makesCut(time)) props.onAdd(gridSeconds(grid, frameIndexOfMediaTime(time, grid))); }} icon={<Plus className='size-3' />}>{t('canvas.miniTool.videoUI.atCursor')}</Button>;
});

interface FrameCardsProps { source: VideoPresentationSource | null; grid: VideoPlanGrid; frames: readonly number[]; aspect: number; onSeek?: (time: number) => void }

/**
 * Decodes the selected frame into one preview filling the row (canvas design §4 frames row).
 * @param props - The selected source frame and canonical source.
 * @returns Real images, their exact source timestamps, and visible read failures.
 * @throws {never} Decode failures remain visible with a retry action.
 */
function VideoFrameCardRow(props: FrameCardsProps): React.JSX.Element {
  const [retry, setRetry] = React.useState(0);
  const decoded = useVideoFrameThumbnails(props.source, props.frames, retry);
  const t = useTranslation();
  return <div className='grid gap-2'><div className='flex justify-center gap-2'>{props.frames.map((frameIndex) => {
    const image = decoded.frames.find((item) => item.frameIndex === frameIndex);
    const start = gridSeconds(props.grid, frameIndex);
    // A jump to a frame seeks its midpoint (frames-split §4.3).
    return <Button key={frameIndex} variant={null} size={null} className='grid w-full min-w-0 items-stretch justify-stretch overflow-hidden rounded-chrome border border-border text-left' onClick={() => props.onSeek?.(frameMidpointSeconds(frameIndex, props.grid.fps))}><span className='relative block w-full bg-muted' style={{ aspectRatio: props.aspect }}>{image === undefined ? <Skeleton className='absolute inset-0 size-full' /> : <img src={image.url} alt='' data-frame-time={start} className='absolute inset-0 size-full object-contain object-center' />}</span><span className='px-2 py-1 text-xs tabular-nums'>{start.toFixed(3)} s</span></Button>;
  })}</div>{decoded.status === 'failed' ? <div className='flex items-center justify-center gap-2 text-xs text-status-error-foreground'><span>{t('canvas.miniTool.videoUI.mediaError')}</span><Button variant='outline' size='compact' onClick={() => setRetry((value) => value + 1)}>{t('canvas.miniTool.videoUI.retryPreview')}</Button></div> : null}</div>;
}

/**
 * The one preview of the selected frame, below the mode row.
 * @param props - The selected frame and its source geometry.
 * @returns The preview root.
 * @throws {never} Never.
 */
function VideoFramePreview(props: FrameCardsProps): React.JSX.Element {
  return <div data-testid='video-frame-previews'><VideoFrameCardRow {...props} /></div>;
}
