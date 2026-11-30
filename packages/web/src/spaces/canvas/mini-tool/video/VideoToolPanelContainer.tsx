// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import * as React from 'react';
import { createPortal } from 'react-dom';
import { useStore } from '@xyflow/react';
import { VideoToolNodeOverlay } from '@web/spaces/canvas/mini-tool/video/VideoToolNodeOverlay';
import type { PresentedMediaFrame, MediaSurfaceBinding, VideoPresentationSource } from '@web/spaces/canvas/video-presentation/types';
import { deriveVideoToolPanelState, worstVideoToolPanelState, type VideoToolPanelState } from '@web/spaces/canvas/video-presentation/use-canvas-video-bindings';
import { videoPresentationQuery } from '@web/spaces/canvas/video-presentation/video-presentation-query';
import { useVideoPresentationRepair } from '@web/spaces/canvas/video-presentation/video-presentation-recovery';
import { VideoTimelineDialog } from '@web/spaces/canvas/mini-tool/video/VideoTimelineDialog';
import type { VideoTimelineFormat } from '@web/spaces/canvas/mini-tool/video/VideoTimelinePreview';
import { useQueries, useQueryClient, type UseQueryResult } from '@tanstack/react-query';
import { CANVAS_NODES_KEY, newId, type VideoPresentationSourceBinding } from '@breatic/shared';
import { anchorInTrackingRange, canonicalMiniToolValue, eraseRangeCheck, fitTransitions, timelineClipLacksOutputFrame, type InputPresentationRef, fingerprintMiniToolAnalysisInput, lipsyncTimeline, lipsyncUsedSourceRange, miniToolChargeTo, planVideoSplit, videoExpandLayout, projectMiniToolAnalysisInput, videoToolAnalysisRefs, videoToolSourceRefSchema, selectMiniToolAnalyses, type MiniToolAnalysisRecord, type MiniToolAnalysisRequest, type MiniToolAnalysisKind, type MiniToolPresentationRef, type MiniToolSlotValue, type TrackingAnchor, type TrackingTimeRange, type VideoPlanGrid, type VideoToolDraft, type VideoToolDraftById, type VideoToolId } from '@breatic/shared/mini-tools';
import { Button } from '@web/components/ui/button';
import { miniToolAnalysesApi, miniToolAnalysisQuery, latestMiniToolAnalysis } from '@web/data/api/mini-tool-analyses';
import { docName, getDoc } from '@web/data/yjs/manager';
import { nodeDataMap, readEdges, runCanvasUndoBatch, type CanvasNodeView, type CanvasUndoStep } from '@web/data/yjs/canvas-space';
import { commitVideoSceneAnalysis, commitVideoToolAnalysisRef, commitVideoToolDraft, clearVideoToolDraft, readVideoToolDraft, rebindVideoToolDraft } from '@web/data/yjs/video-tool-drafts';
import { useVideoToolDraft } from '@web/data/yjs/use-video-tool-draft';
import { useTranslation } from '@web/i18n/use-translation';
import { toast } from '@web/lib/toast';
import { ourSentence } from '@web/data/api/server-message';
import { useMiniToolRunning } from '@web/spaces/canvas/mini-tool/start-mini-tool-run';
import { MiniToolPanel } from '@web/spaces/canvas/mini-tool/MiniToolPanel';
import { NodePanelMount } from '@web/spaces/canvas/_shared/NodePanelMount';
import { useCanvasContext, useCanvasSession, useCanvasSessionStore } from '@web/spaces/canvas/canvas-context';
import { evaluateNodeGate } from '@web/spaces/canvas/node-gate';
import { createVideoToolDraft, currentPeopleResult, eraseTrackingStatus, overPeopleLimit, resetDialoguePeople, transitionHostInputId } from '@web/spaces/canvas/mini-tool/video/video-tool-edit';
import { expandDrop, isExpanded, type PixelSize } from '@web/spaces/canvas/mini-tool/expand-frame';
import { VideoResultPreviewDialog } from '@web/spaces/canvas/mini-tool/video/VideoResultPreviewDialog';
import type { CanvasEraseLimits, CanvasExpandLimits } from '@web/data/api/canvas';
import { useTrackedBox } from '@web/spaces/canvas/mini-tool/video/use-tracked-box';
import { useTrackingCost } from '@web/spaces/canvas/mini-tool/video/use-tracking-cost';
import { cutsOutsideGrid, splitCuts, VideoToolControls, type LipSyncChoices } from '@web/spaces/canvas/mini-tool/video/VideoToolControls';
import { useVideoToolModels } from '@web/spaces/canvas/mini-tool/video/use-video-tool-models';
import { usePlannedVideoQuote } from '@web/spaces/canvas/mini-tool/video/use-planned-video-quote';
import type { PlannedVideoFacts, PlannedVideoPress } from '@web/spaces/canvas/mini-tool/start-planned-video-run';
import { frameIndexOfMediaTime, gridSeconds } from '@web/spaces/canvas/video-presentation/frame-grid-time';
import type { SourceRangePlayback } from '@web/spaces/canvas/video-presentation/play-source-range';
import { useEscapeInSpace } from '@web/spaces/canvas/use-escape-in-space';
import { useConnectionLost } from '@web/data/yjs/space-connection';
import { runOnce, useRunning } from '@web/stores/task-actions-in-flight';
import { miniToolById } from '@breatic/shared/mini-tools';


/**
 * Combines cache results without copying unchanged records on every render.
 * @param queries - Authorized analysis cache entries.
 * @returns All available validated analysis records.
 * @throws {never} Never.
 */
function analysisRecords(queries: readonly UseQueryResult<MiniToolAnalysisRecord>[]): { records: MiniToolAnalysisRecord[]; pending: boolean; failed: boolean; fetching: boolean } {
  return { records: queries.flatMap((query) => query.data === undefined ? [] : [query.data]), pending: queries.some((query) => query.isPending), failed: queries.some((query) => query.isError), fetching: queries.some((query) => query.isFetching) };
}

/**
 * Scene detections this page saw unfinished. A detection superseded by an edit is said once, when it finishes; one that had
 * already finished when the page opened says nothing, since its Detect again button already shows it was not used.
 */
const watchedSceneRuns = new Set<string>();

/** Authoritative presentation facts supplied by the video node owner. */
export interface VideoToolPresentation {
  panelState?: VideoToolPanelState;
  /** The target candidate's failure code while nothing is selected, which names why the panel cannot be used (§7.12 step 2). */
  failure?: string | null;
  /** Whether the source's presentation read failed with no response held; Retry rereads it (§7.12 step 1). */
  readFailed?: boolean;
  /** The selected version's tool input, named by every analysis and run of this source (§7.11, §10.8). */
  presentationRef?: MiniToolAnalysisRequest['presentationRef'];
  retrying?: boolean;
  onRetry?: () => void;
  previewSource?: VideoPresentationSource | null;
  /** The selected version's grid (P.display fps and frame count) while the panel is usable, otherwise null (§7.12). */
  grid: VideoPlanGrid | null;
  presentedTime: number | null;
  /** Reads the owner's current frame at a press, independently of React preview cadence. */
  getPresentedFrame?: () => PresentedMediaFrame | null;
  status: 'loading' | 'ready' | 'failed';
  sourceURL: string;
  sourceEpoch: number;
  seekEpoch: number;
  onSeek?: (time: number) => void;
  /** Plays exactly one source range in the node's player (canvas design §4 split row preview). */
  onPlayRange?: (start: number, end: number) => SourceRangePlayback;
  /** Whether the selected version presents with transparency, which erase and expand do not take (execution design §10.4). */
  transparent?: boolean;
  /**
   * The selected version's display size, the sample aspect ratio applied, and its duration in seconds, which admission lays
   * out and limits an expansion by (§10.5); and its real picture's frame count, which a lip-sync timeline's V is (§13.4).
   */
  display?: { width: number; height: number; duration: number; realFrameCount?: number };
}

/**
 * Reads only an actual frame from this source and seek lifetime.
 * @param presentation - Facts published by the current node owner.
 * @returns Actual presented media time, or explicit unknown.
 * @throws {never} Never.
 */
function presentedTimeOf(presentation: VideoToolPresentation | undefined): number | null {
  if (!presentation) return null;
  if (presentation.getPresentedFrame) {
    const frame = presentation.getPresentedFrame();
    return frame && frame.sourceEpoch === presentation.sourceEpoch && frame.seekEpoch === presentation.seekEpoch ? frame.mediaTime : null;
  }
  return presentation.presentedTime !== null && Number.isFinite(presentation.presentedTime) ? presentation.presentedTime : null;
}

/** The panel's cost texts: the run's estimate, an analysis's estimate and what a finished analysis actually used. */
export interface VideoToolCostText { execution: string; analysis?: string; analysisActual?: string }

export interface VideoToolPanelContainerProps {
  /** The node player's overlay host, which the erase selection is drawn into over the canonical display. */
  overlayTarget?: HTMLElement | null;
  /** Registry identity and nullable metadata from the authorized source query. */
  sourceBinding?: VideoPresentationSourceBinding;
  /** Actual transport identity and frame-clock epoch for overlay invalidation. */
  binding?: MediaSurfaceBinding | null;
  costs?: VideoToolCostText;
  nodeId: string;
  toolId: VideoToolId;
  node: CanvasNodeView;
  /** The canvas's node views, in which the newest remove-background result is looked up. */
  nodes?: readonly CanvasNodeView[];
  presentation?: VideoToolPresentation;
  onRunVideo?: (nodeId: string, toolId: VideoToolId, draft: VideoToolDraft, analyses: readonly MiniToolAnalysisRecord[], plan?: PlannedVideoPress) => Promise<unknown>;
  /** The erase model input's limits (config `executions."video.erase".model`). */
  erase?: CanvasEraseLimits;
  /** The expand limits (config `executions."video.expand"`). */
  expand?: CanvasExpandLimits;
  /** The most outputs one run of this tool creates (config `executions[tool].max_outputs`). */
  maxOutputs?: number;
  /** The lip-sync models to choose from, the tracking range and the caps (`GET /canvas/limits` `lipSync`). */
  lipSync?: LipSyncChoices;
}

/**
 * Why an erase selection cannot be tracked or erased now (execution design §10.2, §10.4), by the check admission runs
 * (`eraseRangeCheck`): a transparent source, an anchor outside the range, or a model input outside the eraser's seconds on
 * its grid.
 * @param range - The selected range.
 * @param anchor - The anchor the press is judged with.
 * @param grid - The selected version's grid, null while unknown.
 * @param erase - The erase limits, absent while unknown.
 * @param transparent - Whether the source is transparent.
 * @param t - The translator.
 * @returns The reason, or undefined.
 * @throws {never} Never.
 */
function eraseBlock(range: TrackingTimeRange, anchor: TrackingAnchor, grid: VideoPlanGrid | null, erase: CanvasEraseLimits | undefined, transparent: boolean,
  t: (key: string, params?: Record<string, string | number>) => string): string | undefined {
  if (transparent) return t('canvas.miniTool.videoUI.transparentSource');
  const refusal = grid === null || erase === undefined ? (anchorInTrackingRange(range, anchor) ? null : 'anchor') : eraseRangeCheck(grid, range, anchor, erase).refusal;
  if (refusal === 'anchor') return t('canvas.miniTool.videoUI.anchorOutsideRange');
  return refusal === 'range' ? t('canvas.miniTool.videoUI.eraseRange', { min: erase?.minSeconds ?? 0, max: erase?.maxSeconds ?? 0 }) : undefined;
}

/**
 * Why an expand cannot run now (execution design §10.5), as admission judges it: a transparent source, a source longer than
 * the limit, or a target whose long side passes it.
 * @param draft - The expand draft.
 * @param size - The source's display size.
 * @param duration - The presented duration in seconds, the stored one while the presentation is unknown.
 * @param expand - The expand limits, absent while unknown.
 * @param transparent - Whether the source is transparent.
 * @param t - The translator.
 * @returns The reason, or undefined.
 * @throws {never} Never.
 */
function expandBlock(draft: VideoToolDraftById['video.expand'], size: PixelSize, duration: number, expand: CanvasExpandLimits | undefined, transparent: boolean,
  t: (key: string, params?: Record<string, string | number>) => string): string | undefined {
  if (transparent) return t('canvas.miniTool.videoUI.transparentSource');
  if (expand === undefined) return undefined;
  if (duration > expand.maxDurationSeconds) return t('canvas.miniTool.videoUI.expandTooLong', { max: expand.maxDurationSeconds });
  return videoExpandLayout(draft.params.frame, size, expand.maxTargetSide).overSide ? t('canvas.miniTool.videoUI.expandTooLarge', { max: expand.maxTargetSide }) : undefined;
}

/**
 * Whether a stale erase draft's range or anchor lies outside the selected version's grid, so it cannot be bound to it
 * (frames-split §7.13 stale × Rebind; the split cuts outside the grid are judged the same way).
 * @param draft - The erase draft.
 * @param frameCount - The selected grid's frame count.
 * @returns True when the range ends past the grid or the anchor is not on it.
 * @throws {never} Never.
 */
function eraseOutsideGrid(draft: VideoToolDraftById['video.erase'], frameCount: number): boolean {
  return draft.params.range.end > frameCount || draft.params.anchor.frameIndex >= frameCount;
}

/**
 * Whether seconds lie in a model call's range; a range without a maximum is judged on its minimum only (§11.5).
 * @param seconds - The seconds.
 * @param range - The range.
 * @param range.minSeconds - Its minimum.
 * @param range.maxSeconds - Its maximum, null where the provider binding has none.
 * @returns True when they fit.
 * @throws {never} Never.
 */
function inSeconds(seconds: number, range: { minSeconds: number; maxSeconds: number | null }): boolean {
  return seconds >= range.minSeconds && (range.maxSeconds === null || seconds <= range.maxSeconds);
}

/**
 * Why a complete lip-sync draft cannot run with the chosen model (canvas design §4 lip-sync row; execution design §9.3,
 * §13.3, §13.4), as admission judges it: the chosen model is no longer offered, its result lasts outside the model's seconds,
 * or the source range it uses lies outside the tracking model's.
 * @param draft - The draft, every row bound.
 * @param grid - The selected version's grid.
 * @param realFrameCount - The selected version's real picture frames, V (§13.4).
 * @param lipSync - The offered models and the tracking range.
 * @param t - The translator.
 * @returns The message naming the range, or undefined when the run fits or cannot be measured yet.
 * @throws {never} Never.
 */
function lipSyncRangeBlock(draft: VideoToolDraftById['video.lip-sync'], grid: VideoPlanGrid, realFrameCount: number, lipSync: LipSyncChoices,
  t: (key: string, params?: Record<string, string | number>) => string): string | undefined {
  const model = lipSync.models.find((entry) => entry.name === (draft.params.modelId ?? lipSync.models[0]?.name));
  // A model the list dropped asks for another, as the generate panel does.
  if (model === undefined) return draft.params.modelId === undefined ? undefined : t('canvas.generatePanel.modelUnavailable');
  const dialogues = draft.params.dialogues.flatMap((row) => {
    const duration = draft.inputs.find((input) => input.inputId === row.audioInputId)?.mediaInfo?.duration;
    return row.personId === null || row.audioInputId === null || duration === undefined ? [] : [{ dialogueId: row.dialogueId, personId: row.personId, audioInputId: row.audioInputId, startTime: row.startTime, duration }];
  });
  if (dialogues.length !== draft.params.dialogues.length || draft.params.anchor.frameIndex >= grid.frameCount) return undefined;
  const planGrid = { ...grid, realFrameCount };
  let timeline: ReturnType<typeof lipsyncTimeline>;
  try {
    timeline = lipsyncTimeline({ grid: planGrid, dialogues, syncMode: draft.params.syncMode });
  } catch {
    // An unmeasurable draft is refused by admission with its own reason.
    return undefined;
  }
  if (!inSeconds(timeline.duration, model)) {
    return t('canvas.miniTool.videoUI.lipSyncDurationRange', { min: model.minSeconds, max: model.maxSeconds ?? 'none', duration: timeline.duration });
  }
  const length = gridSeconds(grid, lipsyncUsedSourceRange(timeline, planGrid, [draft.params.anchor.frameIndex]).end);
  if (!inSeconds(length, lipSync.tracking)) {
    return t('canvas.miniTool.videoUI.lipSyncTrackingRange', { min: lipSync.tracking.minSeconds, max: lipSync.tracking.maxSeconds ?? 'none', length });
  }
  return undefined;
}

const NO_NODES: readonly CanvasNodeView[] = [];
const NO_INPUTS: readonly VideoToolDraft['inputs'][number][] = [];

type ToolInputRef = MiniToolPresentationRef['source'];

/** Each picked transitions input's selected version read, by source URL. */
interface InputPresentations {
  grids: ReadonlyMap<string, VideoPlanGrid>;
  refs: ReadonlyMap<string, ToolInputRef>;
  states: ReadonlyMap<string, VideoToolPanelState>;
  formats: ReadonlyMap<string, VideoTimelineFormat>;
}

/**
 * The data and status of each query, structurally shared by React Query so an unchanged read keeps its identity.
 * @param results - The query results.
 * @returns Their data and status.
 * @throws {never} Never.
 */
function readsOf<T>(results: readonly { data: T | undefined; status: 'pending' | 'success' | 'error' }[]): { data: T | undefined; status: 'pending' | 'success' | 'error' }[] {
  return results.map((result) => ({ data: result.data, status: result.status }));
}

/**
 * Each picked transitions input's selected version (frames-split §7.12 last paragraph, §7.13): every clip reads its grid off
 * the version its own source presents, the request names that version as the clip input's ref, and each input's panel
 * state is derived from the same read. No surface shows a picked input, so the version it would show is the selected one.
 * @param projectId - The Project.
 * @param urls - The picked inputs' source URLs.
 * @param repairing - The URLs whose Retry is still waiting.
 * @returns The grids, refs, panel states and display formats read so far, by URL.
 * @throws {never} Never.
 */
function useInputPresentations(projectId: string, urls: readonly string[], repairing: ReadonlySet<string>): InputPresentations {
  const responses = useQueries({ queries: urls.map((url) => videoPresentationQuery({ projectId, canonicalURL: url, active: true })), combine: readsOf });
  return React.useMemo(() => {
    const grids = new Map<string, VideoPlanGrid>(); const refs = new Map<string, ToolInputRef>(); const states = new Map<string, VideoToolPanelState>(); const formats = new Map<string, VideoTimelineFormat>();
    urls.forEach((url, at) => {
      const read = responses[at];
      const response = read?.data;
      const selected = response?.presentation ?? null;
      if (selected !== null) {
        grids.set(url, { fps: selected.display.fps, frameCount: selected.display.frameCount });
        refs.set(url, { toolInputId: selected.toolInputId, planSha256: selected.planSha256 });
        formats.set(url, { width: selected.display.width, height: selected.display.height, transparent: selected.playback.kind === 'alpha-packed' });
      }
      states.set(url, deriveVideoToolPanelState({ sourceURL: url, presentationStatus: response !== undefined ? 'ready' : read?.status === 'error' ? 'failed' : 'loading', response,
        resourceVersionId: selected?.versionId ?? null, toolInputId: selected?.toolInputId ?? null, retrying: repairing.has(url) }));
    });
    return { grids, refs, states, formats };
  }, [urls, responses, repairing]);
}

/**
 * Whether a transitions draft was set on other versions (frames-split §7.13): one of the refs it holds names another version
 * than its input now selects; a draft holding none reads stale once the current video's version is known. An input whose
 * version is not read yet decides nothing.
 * @param draft - The transitions draft.
 * @param current - Each input's selected version ref read so far.
 * @param hostInputId - The current video's input.
 * @returns Whether it is stale.
 * @throws {never} Never.
 */
function transitionsStale(draft: VideoToolDraftById['video.transitions'], current: ReadonlyMap<string, ToolInputRef>, hostInputId: string | undefined): boolean {
  if (draft.presentationRef === undefined) return hostInputId !== undefined && current.has(hostInputId);
  return Object.entries(draft.presentationRef).some(([inputId, held]) => {
    const now = current.get(inputId);
    return now !== undefined && (now.toolInputId !== held.toolInputId || now.planSha256 !== held.planSha256);
  });
}

/**
 * Why a transitions timeline cannot export (frames-split §7.17): a trimmed clip covers no frame of the output grid, the first
 * clip's, as admission plans it.
 * @param draft - The transitions draft.
 * @param grids - Each input's grid.
 * @param t - The translator.
 * @returns The message, or undefined when every clip has a frame or a grid is not known yet.
 * @throws {never} Never.
 */
function transitionClipBlock(draft: VideoToolDraftById['video.transitions'], grids: ReadonlyMap<string, VideoPlanGrid>, t: (key: string) => string): string | undefined {
  const output = draft.params.clips[0] === undefined ? undefined : grids.get(draft.params.clips[0].inputId);
  if (output === undefined) return undefined;
  return draft.params.clips.some((clip) => { const own = grids.get(clip.inputId); return own !== undefined && timelineClipLacksOutputFrame(clip, own.fps, output.fps); })
    ? t('canvas.miniTool.videoUI.timelineClipTooShort') : undefined;
}

/**
 * Reads the persisted scalar references with replacement-aware subscription.
 * @throws {never} Never.
 * @param projectId - The Project that owns this canvas.
 * @param spaceId - The canvas Space.
 * @param nodeId - The host video node.
 * @returns The current value derived from these inputs.
 */
function useAnalysisRefs(projectId: string, spaceId: string, nodeId: string): ReturnType<typeof videoToolAnalysisRefs> {
  const doc = getDoc(docName.canvasSpace(projectId, spaceId));
  /**
   * The node's accepted analysis refs as the document holds them now.
   * @returns The refs.
   * @throws {never} Never.
   */
  const current = React.useCallback((): ReturnType<typeof videoToolAnalysisRefs> => {
    const data = nodeDataMap(doc, nodeId);
    return videoToolAnalysisRefs(data === null ? {} : Object.fromEntries(data.entries()));
  }, [doc, nodeId]);
  // Read at the first render: an effect that starts paid work in the same commit must see the refs already accepted.
  const [refs, setRefs] = React.useState(current);
  React.useEffect(() => {
    /**
     * Publishes accepted metadata independently of draft revisions.
     * @throws {never} Never.
     */
    function read(): void {
      const found = current();
      setRefs((before) => canonicalMiniToolValue(before) === canonicalMiniToolValue(found) ? before : found);
    }
    read();
    doc.getMap(CANVAS_NODES_KEY).observeDeep(read);
    return () => doc.getMap(CANVAS_NODES_KEY).unobserveDeep(read);
  }, [doc, current]);
  return refs;
}

/**
 * Edits the authoritative snapshot while panel and picker state remain transient.
 * @throws {Error} When a malformed supported draft is committed.
 * @param props - The current values and the callbacks that own edits.
 * @returns The current value derived from these inputs.
 */
export function VideoToolPanelContainer(props: VideoToolPanelContainerProps): React.JSX.Element | null {
  const { nodeId, toolId, node, presentation, onRunVideo, costs, binding, sourceBinding, overlayTarget } = props;
  const nodes = props.nodes ?? NO_NODES;
  const { projectId, spaceId, readOnly: viewer } = useCanvasContext();
  // Offline the panel takes no edit and starts no work, as in a read-only Space (canvas design §4).
  const offline = useConnectionLost();
  const readOnly = viewer || offline;
  const t = useTranslation();
  const store = useCanvasSessionStore();
  const session = useCanvasSession((state) => state.miniTool);
  const pick = useCanvasSession((state) => state.pickSession);
  const close = useCanvasSession((state) => state.closeActivePanel);
  const expandFrame = session?.expand;
  const drop = useStore((state) => toolId === 'video.expand' && expandFrame != null ? expandDrop(expandFrame, state.nodeLookup.get(nodeId)?.measured.height ?? 0, state.transform[2]) : 0);
  const doc = getDoc(docName.canvasSpace(projectId, spaceId));
  const data = node.data as Record<string, unknown>;
  // The selected version of this node's content, the one its frame numbers belong to (frames-split §7.13); one value for as
  // long as it names the same version.
  const selectedSource = presentation?.presentationRef !== undefined && presentation.sourceURL === data.content ? presentation.presentationRef.source : undefined;
  const toolInputId = selectedSource?.toolInputId; const planSha256 = selectedSource?.planSha256;
  const selectedRef = React.useMemo((): MiniToolPresentationRef | undefined =>
    toolInputId === undefined || planSha256 === undefined ? undefined : { source: { toolInputId, planSha256 } }, [toolInputId, planSha256]);
  const transitionsTool = toolId === 'video.transitions';
  // A transitions draft holds one ref per clip input and is judged below against each input's own read.
  const reading = useVideoToolDraft(projectId, spaceId, nodeId, toolId, transitionsTool ? undefined : selectedRef);
  const source = React.useMemo(() => {
    const registered = sourceBinding && sourceBinding.canonicalURL === data.content ? sourceBinding.mediaInfo : undefined;
    const parsed = videoToolSourceRefSchema.safeParse({ nodeId, canonicalURL: data.content, mediaInfo: {
      // With a selected P, geometry is P.display; the registered size takes no part (§7.8 geometry reads).
      width: presentation?.display?.width ?? binding?.original.width ?? registered?.width ?? data.width,
      height: presentation?.display?.height ?? binding?.original.height ?? registered?.height ?? data.height,
      duration: registered?.duration ?? binding?.original.duration ?? data.duration,
      mimeType: registered?.mimeType ?? data.mimeType,
    } });
    return parsed.success ? parsed.data : null;
  }, [data, nodeId, sourceBinding, binding, presentation?.display?.width, presentation?.display?.height]);
  const grid = presentation?.grid ?? null;
  const gridFrames = grid?.frameCount ?? null;
  // The draft the panel shows until one is stored; it is stored only on a selected version (frames-split §7.13 absent × Open).
  // An erase range starts as the whole grid, so its draft waits for the grid (frames-split §10.12 video-tool-edit row).
  const initial = React.useMemo(() => {
    return source === null || (toolId === 'video.erase' && gridFrames === null) ? null : createVideoToolDraft(toolId, source, selectedRef, gridFrames ?? undefined);
  }, [toolId, source, selectedRef, gridFrames]);
  const current = reading.state === 'supported' || reading.state === 'stale' ? reading.draft : reading.state === 'absent' ? initial : null;
  const slots = session?.slots;
  // Transitions: the current video's version comes from the node's own presentation, each picked input's (and a video held in
  // the slot until its version is known) from its own read (frames-split §7.12, §7.13).
  const transitionDraft = transitionsTool && current !== null ? current as VideoToolDraftById['video.transitions'] : null;
  const hostInputId = transitionDraft === null ? undefined : transitionHostInputId(transitionDraft);
  const pickedInputs = transitionDraft === null ? NO_INPUTS : transitionDraft.inputs.filter((input) => input.inputId !== hostInputId);
  const heldTimeline = transitionsTool ? slots?.timeline : undefined;
  const heldValue = heldTimeline === undefined || Array.isArray(heldTimeline) ? null : heldTimeline as MiniToolSlotValue;
  const heldURL = heldValue?.url ?? null;
  const inputURLSignature = [...new Set([...pickedInputs.map((input) => input.url), ...(heldURL === null ? [] : [heldURL])])].join('\n');
  const inputURLs = React.useMemo(() => inputURLSignature === '' ? [] : inputURLSignature.split('\n'), [inputURLSignature]);
  const { repair: repairInput, repairing } = useVideoPresentationRepair(projectId);
  const byURL = useInputPresentations(projectId, inputURLs, repairing);
  const display = presentation?.display;
  const hostTransparent = presentation?.transparent === true;
  const { inputGrids, inputRefs, inputFormats } = React.useMemo(() => {
    const grids = new Map<string, VideoPlanGrid>(); const refsById = new Map<string, ToolInputRef>(); const formats = new Map<string, VideoTimelineFormat>();
    for (const input of transitionDraft?.inputs ?? NO_INPUTS) {
      if (input.inputId === hostInputId) {
        if (grid !== null) grids.set(input.inputId, grid);
        if (selectedSource !== undefined) refsById.set(input.inputId, selectedSource);
        if (display !== undefined) formats.set(input.inputId, { width: display.width, height: display.height, transparent: hostTransparent });
        continue;
      }
      const readGrid = byURL.grids.get(input.url); const readRef = byURL.refs.get(input.url); const readFormat = byURL.formats.get(input.url);
      if (readGrid !== undefined) grids.set(input.inputId, readGrid);
      if (readRef !== undefined) refsById.set(input.inputId, readRef);
      if (readFormat !== undefined) formats.set(input.inputId, readFormat);
    }
    return { inputGrids: grids, inputRefs: refsById, inputFormats: formats };
  }, [transitionDraft, hostInputId, grid, selectedSource, display, hostTransparent, byURL]);
  // A draft set on another version keeps its values but neither plans nor runs until the user rebinds it.
  const stale = transitionDraft === null ? reading.state === 'stale' : reading.state !== 'absent' && transitionsStale(transitionDraft, inputRefs, hostInputId);
  // The footer quote debounce and the output cap; a caller's own value wins (tests, stories).
  const models = useVideoToolModels({ toolId });
  const maxOutputs = props.maxOutputs ?? models.maxOutputs;
  const eraseLimits = props.erase ?? models.erase;
  const expandLimits = props.expand ?? models.expand;
  const lipSync = props.lipSync ?? models.lipSync;
  const [invalidFields, setInvalidFields] = React.useState<ReadonlySet<string>>(new Set());
  // The draft revision whose cuts outside the grid Apply to this video found; any edit writes a new revision and clears it.
  const [outsideFound, setOutsideFound] = React.useState<string | null>(null);
  const refs = useAnalysisRefs(projectId, spaceId, nodeId);
  const queryClient = useQueryClient();
  const analysisReadings = useQueries({ queries: refs.filter((reference) => reference.toolId === toolId && reference.draftId === current?.draftId).map((reference) => ({ ...miniToolAnalysisQuery(reference.analysisRunId), refetchOnMount: 'always' as const })), combine: analysisRecords });
  const records = analysisReadings.records;
  const eraseDraft = toolId === 'video.erase' && current !== null ? current as VideoToolDraftById['video.erase'] : null;
  const lipSyncDraft = toolId === 'video.lip-sync' && current !== null ? current as VideoToolDraftById['video.lip-sync'] : null;
  // A tracking is made for the erase selection, a people identification for its anchor frame alone; a scene detection for
  // the whole grid.
  const dependencyParams = current === null ? null : eraseDraft !== null ? { range: eraseDraft.params.range, anchor: eraseDraft.params.anchor, region: eraseDraft.params.region, trackingPrompt: eraseDraft.params.trackingPrompt }
    : lipSyncDraft !== null ? { anchor: lipSyncDraft.params.anchor } : { range: { start: 0, end: gridFrames ?? 0 } };
  const dependencyKey = current === null ? '' : canonicalMiniToolValue({ draftId: current.draftId, source: current.source, params: dependencyParams });
  const [selection, setSelection] = React.useState<{ key: string; records: MiniToolAnalysisRecord[] }>({ key: '', records: [] });
  const matchingRecords = React.useMemo(() => selection.key === dependencyKey ? selection.records : [], [selection, dependencyKey]);
  // An erase runs on the tracking made for the current selection, the one its Run waits for and its box follows (§10.3).
  const tracking = eraseDraft === null ? undefined : latestMiniToolAnalysis(matchingRecords.filter((record) => record.kind === 'tracked_mask' && record.status === 'completed' && !record.artifactUnavailable)) ?? undefined;
  // Only the newest identification's people count; a running or failed re-detect has none (demo redetectPatch).
  const visiblePeople = lipSyncDraft === null ? undefined : currentPeopleResult(matchingRecords);
  // A lip-sync runs once every row has its audio and a person of the identification shown (canvas design line 98).
  const hasDialogue = lipSyncDraft === null || lipSyncDraft.params.dialogues.length > 0 && lipSyncDraft.params.dialogues.every((row) => row.audioInputId !== null
    && visiblePeople !== undefined && row.analysisRunId === visiblePeople.analysisRunId && visiblePeople.people.some((person) => person.personId === row.personId));
  const lipSyncRows = lipSyncDraft?.params.dialogues;
  // The active row takes a person box pressed on the node; the first row until one is chosen.
  const activeRow = lipSyncRows?.find((row) => row.dialogueId === session?.params.activeDialogueId) ?? lipSyncRows?.[0];
  const maxPeople = lipSync?.maxPeople;
  // The boxes a press would take past the people limit, dimmed as the person dropdown's items are (canvas design §4 lip-sync row).
  const cappedPersonIds = React.useMemo(() => new Set(lipSyncRows === undefined || activeRow === undefined ? []
    : (visiblePeople?.people ?? []).filter((person) => overPeopleLimit(lipSyncRows, activeRow.dialogueId, person.personId, maxPeople)).map((person) => person.personId)),
  [lipSyncRows, activeRow, visiblePeople, maxPeople]);
  // Each input's name on screen: the name of the node it was picked from, else its file name.
  const currentInputs = current?.inputs;
  const inputNames = React.useMemo(() => new Map((currentInputs ?? []).map((input) => {
    const picked = nodes.find((candidate) => candidate.id === input.sourceNodeId);
    const name = picked !== undefined && 'name' in picked.data && typeof picked.data.name === 'string' ? picked.data.name : undefined;
    return [input.inputId, name ?? input.url.split('/').at(-1) ?? ''];
  })), [currentInputs, nodes]);
  const trackingStatus = eraseDraft === null ? undefined : eraseTrackingStatus({ selected: eraseDraft.params.region.box !== null || eraseDraft.params.region.points.length > 0, matched: tracking !== undefined, judged: selection.key === dependencyKey, records });
  // Every footer shows the server's quote of the planned request the Run sends (§97 D26-1, D27-1; frames-split §10.8, billing).
  const quoteFacts = React.useMemo((): PlannedVideoFacts | null => {
    // Frames and split plan their outputs on the selected version's grid, as their Run does.
    if (current === null || stale || presentation?.presentationRef === undefined || grid === null) return null;
    // An erase is quoted and run on the tracking made for its selection, and waits for one.
    if (toolId === 'video.erase') return tracking === undefined ? null : { projectId, spaceId, presentationRef: presentation.presentationRef, analysisRefs: refs.filter((reference) => reference.analysisRunId === tracking.analysisRunId), grid };
    // A lip-sync is quoted and run on the identification its rows name, once every row is bound.
    if (toolId === 'video.lip-sync') return visiblePeople === undefined || !hasDialogue ? null : { projectId, spaceId, presentationRef: presentation.presentationRef, analysisRefs: refs.filter((reference) => reference.analysisRunId === visiblePeople.analysisRunId), grid };
    // Transitions names each clip input's selected version (§13.5 admission row), once both clips are there.
    if (transitionDraft !== null) {
      if (transitionDraft.params.clips.length !== 2) return null;
      const byInput = transitionDraft.inputs.map((input) => [input.inputId, inputRefs.get(input.inputId)] as const);
      return byInput.some(([, ref]) => ref === undefined) ? null : { projectId, spaceId, presentationRef: Object.fromEntries(byInput) as InputPresentationRef, analysisRefs: refs, grid };
    }
    return { projectId, spaceId, presentationRef: presentation.presentationRef, analysisRefs: refs, grid };
  }, [current, stale, toolId, tracking, visiblePeople, hasDialogue, presentation?.presentationRef, grid, projectId, spaceId, refs, transitionDraft, inputRefs]);
  const quote = usePlannedVideoQuote(toolId, current, quoteFacts, models.quoteDebounceMs);
  // A stale draft starts no tracking, so it is quoted none (frames-split §7.13).
  const trackingCost = useTrackingCost({ projectId, spaceId, nodeId, draft: stale ? null : eraseDraft, grid, presentationRef: presentation?.presentationRef,
    presentedTime: presentedTimeOf(presentation), tracking, debounceMs: models.quoteDebounceMs });
  const counts = 'taskCounts' in node.data ? node.data.taskCounts : undefined;
  const settled = (counts?.done ?? 0) + (counts?.failed ?? 0) + (counts?.expired ?? 0);
  const seenSettled = React.useRef(settled);
  React.useEffect(() => {
    if (seenSettled.current !== settled) for (const reference of refs) void queryClient.invalidateQueries({ queryKey: miniToolAnalysisQuery(reference.analysisRunId).queryKey });
    seenSettled.current = settled;
  }, [settled, refs, queryClient]);
  React.useEffect(() => {
    let active = true;
    if (current === null) { setSelection({ key: dependencyKey, records: [] }); return undefined; }
    // Each record is judged under the profile it froze, as admission judges it: the current draft projected with that
    // profile must fingerprint to the record's input. One fingerprint per kind and profile.
    const fingerprints = new Map<string, Promise<string | null>>();
    /**
     * The current draft's fingerprint for a record's kind under the record's profile.
     * @param record - The record.
     * @returns The fingerprint, or null when the draft cannot be projected.
     * @throws {never} A failed projection is null.
     */
    const fingerprintFor = (record: MiniToolAnalysisRecord): Promise<string | null> => {
      const key = canonicalMiniToolValue([record.kind, record.analysisInput.profile]);
      let found = fingerprints.get(key);
      if (found === undefined) {
        const params = record.kind === 'scene_cuts' ? { range: { start: 0, end: gridFrames ?? 0 } } : current.params;
        found = Promise.resolve().then(() => fingerprintMiniToolAnalysisInput(projectMiniToolAnalysisInput({ kind: record.kind, source: current.source, params, profile: record.analysisInput.profile }))).catch(() => null);
        fingerprints.set(key, found);
      }
      return found;
    };
    void Promise.all(records.map(async (record) => {
      const fingerprint = await fingerprintFor(record);
      return fingerprint !== null && selectMiniToolAnalyses([record], { draftId: current.draftId, kind: record.kind, inputFingerprint: fingerprint, references: refs }).latestAccepted !== null;
    })).then((kept) => { if (active) setSelection({ key: dependencyKey, records: records.filter((_record, at) => kept[at]) }); });

    return () => { active = false; };
  }, [records, current, dependencyKey, refs, gridFrames]);
  const locked = evaluateNodeGate({ locked: node.data.locked ?? false });
  const disabled = readOnly || locked !== null;
  // Why the panel cannot write, said in red under its controls (demo main.tsx guard-message).
  const guard = viewer ? t('canvas.miniTool.videoUI.viewerMode') : offline ? t('canvas.miniTool.videoUI.connectionUnavailable') : locked !== null ? t(locked.toastKey) : null;
  const initialized = React.useRef(false);
  // The prompt focus whose keystrokes are being written and the undo step they landed in.
  const typing = React.useRef<{ focus: symbol; step: CanvasUndoStep | undefined } | null>(null);
  React.useEffect(() => {
    if (initialized.current) return;
    // The draft a tool opens with is not the user's edit, so it is no undo step.
    if (reading.state === 'absent' && initial?.presentationRef !== undefined && !disabled) { initialized.current = true; commitVideoToolDraft(doc, nodeId, toolId, initial, false); }
  }, [reading.state, initial, disabled, doc, nodeId, toolId]);
  /**
   * Rechecks the current gate and publishes one complete atomic edit.
   * @throws {Error} When the changed snapshot fails its tool schema.
   * @param next - The complete next snapshot or sequence.
   * @param undo - True for the user's own edit, an undo step; false for one the panel makes by itself; a prompt field's
   *   focus for a keystroke, which joins the step the previous keystroke of that focus landed in while it is still on top,
   *   as a held arrow-key nudge does (`use-keyboard-nudge.ts`).
   * @returns Whether the current authoritative revision accepted the edit.
   */
  const change = React.useCallback((next: VideoToolDraft, undo: boolean | symbol = true): boolean => {
    if (readOnly) return false;
    const gate = evaluateNodeGate({ locked: nodeDataMap(doc, nodeId)?.get('locked') === true });
    if (gate !== null) { toast.warning(t(gate.toastKey)); return false; }
    const latest = readVideoToolDraft(doc, nodeId, toolId);
    if (latest.state === 'supported') { if (next.draftId !== latest.draft.draftId || next.revision !== latest.draft.revision) return false; }
    else if (latest.state !== 'absent' || initial?.presentationRef === undefined || next.draftId !== initial.draftId || next.revision !== initial.revision) return false;
    const draft = { ...next, revision: newId() };
    if (typeof undo !== 'symbol') return commitVideoToolDraft(doc, nodeId, toolId, draft, undo);
    const held = typing.current;
    let written = false;
    const batch = runCanvasUndoBatch(projectId, spaceId, { kind: 'add', joinStep: held?.focus === undo ? held.step : undefined, onStep: (step) => { typing.current = { focus: undo, step }; } },
      () => { written = commitVideoToolDraft(doc, nodeId, toolId, draft); });
    return batch.ok && written;
  }, [readOnly, t, doc, nodeId, toolId, initial, projectId, spaceId]);
  const intent = `video-analysis:${projectId}:${spaceId}:${nodeId}:${toolId}`;
  const analysisPressRunning = Boolean(useRunning(intent));
  const analysing = analysisPressRunning || analysisReadings.pending || matchingRecords.some((record) => record.status === 'pending' || record.status === 'running');
  const running = useMiniToolRunning(spaceId, nodeId, toolId);
  /**
   * Sends one analysis request once, records its answer and points the draft's owner tool at it.
   * @param request - The frozen request.
   * @throws {never} Failures are reported by the press.
   */
  const startAnalysis = React.useCallback((request: MiniToolAnalysisRequest): void => {
    void runOnce(intent, { scope: 'mini-tool', prepare: () => request, send: (key, body) => miniToolAnalysesApi.start(body, key), onDone: (record) => {
      queryClient.setQueryData(miniToolAnalysisQuery(record.analysisRunId).queryKey, record);
      const ref = { version: 1 as const, draftId: record.draftId, analysisRunId: record.analysisRunId, inputFingerprint: record.inputFingerprint };
      // The tool that started it owns it: a tracking is the erase draft's, an identification the lip-sync draft's, a scene
      // detection the split draft's.
      commitVideoToolAnalysisRef(doc, nodeId, record.kind === 'tracked_mask' ? { ...ref, toolId: 'video.erase', kind: 'tracked_mask' }
        : record.kind === 'people' ? { ...ref, toolId: 'video.lip-sync', kind: 'people' } : { ...ref, toolId: 'video.split', kind: 'scene_cuts' });
      return undefined;
    }, onFailure: (error) => {
      // A refusal says its own sentence, a spend limit's with its reset day (inner#1968 design 3.3a).
      toast.error(ourSentence(error) ?? t('canvas.miniTool.videoUI.analysisFailed'));
    } });
  }, [intent, queryClient, doc, nodeId, t]);
  /**
   * Starts a frozen, idempotent analysis: a scene detection of the whole grid, a tracking of the erase selection anchored on
   * the presented frame, or a people identification on the presented frame, which clears the rows' people and keeps their
   * audio and start times (execution design §9.1).
   * @param kind - The requested source analysis.
   * @param undo - Whether the user pressed it, so the anchor it freezes is an undo step; false for an automatic one.
   * @throws {never} Failures are reported by the press.
   */
  const analyse = React.useCallback((kind: MiniToolAnalysisKind, undo = true): void => {
    const shownGrid = presentation?.grid ?? null;
    if (current === null || stale || disabled || presentation?.status !== 'ready' || shownGrid === null || presentation.sourceURL !== current.source.canonicalURL) return;
    const { presentationRef } = presentation;
    if (presentationRef === undefined) return;
    const actualTime = presentedTimeOf(presentation);
    if (kind !== 'scene_cuts' && actualTime === null) return;
    // A tracking and an identification anchor on the grid frame the player shows (frames-split §4.3).
    const anchor = actualTime === null ? undefined : { frameIndex: frameIndexOfMediaTime(actualTime, shownGrid) };
    let frozen: VideoToolDraft = current;
    if (kind === 'tracked_mask' && anchor !== undefined) { const erase = current as VideoToolDraftById['video.erase']; frozen = { ...erase, params: { ...erase.params, anchor } }; }
    else if (kind === 'people' && toolId === 'video.lip-sync' && anchor !== undefined) {
      const rows = current as VideoToolDraftById['video.lip-sync'];
      frozen = { ...rows, params: { ...rows.params, anchor, dialogues: resetDialoguePeople(rows.params.dialogues) } };
    }
    if (!change(frozen, undo)) return;
    const held = readVideoToolDraft(doc, nodeId, toolId);
    if (held.state !== 'supported') return;
    const base = { analysisRunId: newId(), projectId, spaceId, hostNodeId: nodeId, draftId: held.draft.draftId, revision: held.draft.revision, source: held.draft.source, presentationRef };
    if (kind === 'scene_cuts') { startAnalysis({ ...base, kind, params: { range: { start: 0, end: shownGrid.frameCount } } }); return; }
    if (kind === 'people') { startAnalysis({ ...base, kind, params: { anchor: (held.draft as VideoToolDraftById['video.lip-sync']).params.anchor } }); return; }
    const { range, anchor: tracked, region, trackingPrompt } = (held.draft as VideoToolDraftById['video.erase']).params;
    startAnalysis({ ...base, kind, params: { range, anchor: tracked, region, trackingPrompt } });
  }, [current, stale, disabled, presentation, change, doc, nodeId, toolId, projectId, spaceId, startAnalysis]);
  /**
   * Runs the whole tracking again for the selection a failed one was made for (execution design §10.3; frames-split §7.19
   * analysis row), on the current tool input, without touching the draft. Retry shows only for a failed tracking matching
   * the draft, so the request carries the draft's own range, anchor, region and prompt, as Track selection sends them,
   * without re-anchoring on the presented frame.
   * @param failed - The failed tracking record.
   * @throws {never} Failures are reported by the press.
   */
  const retryTracking = React.useCallback((failed: MiniToolAnalysisRecord): void => {
    if (current === null || stale || disabled || toolId !== 'video.erase' || failed.analysisInput.kind !== 'tracked_mask' || presentation?.status !== 'ready' || presentation.sourceURL !== current.source.canonicalURL) return;
    const { presentationRef } = presentation;
    if (presentationRef === undefined) return;
    const { range, anchor, region, trackingPrompt } = (current as VideoToolDraftById['video.erase']).params;
    startAnalysis({ analysisRunId: newId(), projectId, spaceId, hostNodeId: nodeId, draftId: current.draftId, revision: current.revision, source: current.source, presentationRef,
      kind: 'tracked_mask', params: { range, anchor, region, trackingPrompt } });
  }, [current, stale, disabled, toolId, presentation, projectId, spaceId, nodeId, startAnalysis]);
  // Opening lip-sync identifies people once per draft that has none yet, on the frame the page shows; it is no undo step. A
  // stale draft starts no identification (frames-split §7.13); after Apply to this video it is identified again.
  const autoPeople = React.useRef<string | null>(null);
  React.useEffect(() => {
    if (toolId !== 'video.lip-sync' || current === null || stale || disabled || presentation?.status !== 'ready' || presentation.grid === null || autoPeople.current === current.draftId
      || refs.some((reference) => reference.toolId === toolId && reference.draftId === current.draftId)) return;
    autoPeople.current = current.draftId;
    analyse('people', false);
  }, [toolId, current, stale, disabled, presentation, refs, analyse]);
  // A node picked into a dialogue row's audio slot is copied into the draft as that row's input (canvas design §3 inputs
  // row: `sourceNodeId` keeps the clicked node, as two nodes may hold one file).
  React.useEffect(() => {
    if (current === null || slots === undefined || disabled || toolId !== 'video.lip-sync') return;
    for (const [key, held] of Object.entries(slots)) {
      if (held === undefined || Array.isArray(held) || !key.startsWith('dialogue:')) continue;
      const value = held as MiniToolSlotValue;
      const inputId = newId();
      const copied = { inputId, url: value.url, ...(value.cover === undefined ? {} : { cover: value.cover }), ...(value.duration === undefined ? {} : { mediaInfo: { duration: value.duration } }), ...(value.nodeId === undefined ? {} : { sourceNodeId: value.nodeId }) };
      const draft = current as VideoToolDraftById['video.lip-sync'];
      const id = key.slice('dialogue:'.length);
      if (draft.params.dialogues.some((row) => row.dialogueId === id)) {
        const dialogues = draft.params.dialogues.map((row) => row.dialogueId === id ? { ...row, audioInputId: inputId } : row);
        const used = new Set(dialogues.map((row) => row.audioInputId));
        if (!change({ ...draft, inputs: [...draft.inputs.filter((input) => used.has(input.inputId)), copied], params: { ...draft.params, dialogues } })) continue;
      }
      store.getState().clearMiniToolSlot(key);
    }
  }, [slots, current, disabled, toolId, change, store]);
  const [timelineOpen, setTimelineOpen] = React.useState(false);
  const heldState = heldURL === null ? undefined : byURL.states.get(heldURL);
  const heldGrid = heldURL === null ? undefined : byURL.grids.get(heldURL);
  const heldRef = heldURL === null ? undefined : byURL.refs.get(heldURL);
  // A video picked into the transitions slot (canvas design §4 transitions row, §28) waits for its selected version, then
  // replaces the picked clip in place, its in and out reset to that version's whole grid; the current video's clip stays.
  React.useEffect(() => {
    if (transitionDraft === null || heldValue === null || disabled) return;
    if (heldState === 'unsupported') { toast.warning(t('canvas.miniTool.videoUI.ledgerUnsupported')); store.getState().clearMiniToolSlot('timeline'); return; }
    if (heldState !== 'usable' || heldGrid === undefined || heldRef === undefined) return;
    store.getState().clearMiniToolSlot('timeline');
    const inputId = newId();
    const copied = { inputId, url: heldValue.url, ...(heldValue.cover === undefined ? {} : { cover: heldValue.cover }), ...(heldValue.duration === undefined ? {} : { mediaInfo: { duration: heldValue.duration } }), ...(heldValue.nodeId === undefined ? {} : { sourceNodeId: heldValue.nodeId }) };
    const reset = { inputId, in: 0, out: heldGrid.frameCount };
    let placed = false;
    const clips = transitionDraft.params.clips.flatMap((clip) => {
      if (clip.inputId === hostInputId) return [clip];
      if (placed) return [];
      placed = true;
      return [{ ...clip, ...reset }];
    });
    if (!placed) clips.push({ clipId: newId(), ...reset, transition: { kind: 'cut', duration: 0 } });
    // A shorter input can leave the transition longer than the clips allow: it becomes a Cut (frames-split §5.4, §7.17).
    const rates = Object.fromEntries(clips.flatMap((clip) => { const fps = clip.inputId === inputId ? heldGrid.fps : inputGrids.get(clip.inputId)?.fps; return fps === undefined ? [] : [[clip.inputId, fps] as const]; }));
    let fitted = clips;
    try { fitted = fitTransitions(clips, rates); } catch { fitted = clips.map((clip) => ({ ...clip, transition: { kind: 'cut' as const, duration: 0 } })); }
    const hostRef = hostInputId === undefined ? undefined : transitionDraft.presentationRef?.[hostInputId];
    const presentationRef: InputPresentationRef = { ...(hostInputId === undefined || hostRef === undefined ? {} : { [hostInputId]: hostRef }), [inputId]: heldRef };
    if (!change({ ...transitionDraft, inputs: [...transitionDraft.inputs.filter((input) => input.inputId === hostInputId), copied], presentationRef, params: { clips: fitted } })) return;
    // A picked video opens the timeline.
    store.getState().endPick();
    setTimelineOpen(true);
  }, [transitionDraft, heldValue, heldState, heldGrid, heldRef, disabled, hostInputId, inputGrids, change, store, t]);
  React.useEffect(() => {
    if (toolId !== 'video.split' || current === null || disabled) return;
    for (const record of matchingRecords) if (record.kind === 'scene_cuts' && (record.status === 'pending' || record.status === 'running')) watchedSceneRuns.add(record.analysisRunId);
    const success = latestMiniToolAnalysis(matchingRecords.filter((record) => record.kind === 'scene_cuts' && record.status === 'completed' && record.result?.kind === 'scene_cuts'));
    if (success?.result?.kind !== 'scene_cuts') return;
    // The user's edit made while it ran wins; the result is said once, for a run this page saw running.
    if (commitVideoSceneAnalysis(doc, nodeId, success) === 'superseded' && watchedSceneRuns.delete(success.analysisRunId)) toast.info(t('canvas.miniTool.videoUI.detectionSuperseded'));
  }, [matchingRecords, current, disabled, toolId, doc, nodeId, t]);
  /**
   * Marks transient invalid text without putting it in the persisted schema.
   * @throws {never} Never.
   */
  const invalidChange = React.useCallback((key: string, invalid: boolean): void => {
    setInvalidFields((before) => { const next = new Set(before); if (invalid) next.add(key); else next.delete(key); return next.size === before.size && [...next].every((value) => before.has(value)) ? before : next; });
  }, []);
  useEscapeInSpace(pick === null && !timelineOpen, close);
  // An expansion is laid out on the display size admission uses (ledger plan.display), the stored size until it is known.
  const expanded = toolId === 'video.expand' && current !== null ? current as VideoToolDraftById['video.expand'] : null;
  const displayWidth = presentation?.display?.width ?? current?.source.mediaInfo.width;
  const displayHeight = presentation?.display?.height ?? current?.source.mediaInfo.height;
  const displaySize = React.useMemo(() => displayWidth === undefined || displayHeight === undefined ? null : { width: displayWidth, height: displayHeight }, [displayWidth, displayHeight]);
  React.useEffect(() => {
    if (expanded === null || displaySize === null) return;
    if (store.getState().miniTool?.toolId !== 'video.expand') return;
    store.getState().setMiniToolSourceSize(displaySize);
    store.getState().setExpand({ frame: expanded.params.frame, ratio: expanded.params.ratio });
  }, [expanded, displaySize, store]);
  // The newest ready remove-background result of this source, by its edge (canvas design §4 remove-background row): a newer
  // run still pending or failed has no content yet and must not hide an older result that is ready.
  const removeBgResult = React.useMemo(() => {
    if (toolId !== 'video.remove-bg') return null;
    const newest = readEdges(doc).filter((edge) => edge.source === nodeId && edge.toolId === 'video.remove-bg')
      .map((edge) => ({ createdAt: edge.createdAt ?? 0, view: nodes.find((candidate) => candidate.id === edge.target) }))
      .map(({ createdAt, view }) => ({ createdAt, view, url: view !== undefined && 'content' in view.data && typeof view.data.content === 'string' ? view.data.content : '' }))
      .filter(({ url }) => url !== '')
      .sort((a, b) => b.createdAt - a.createdAt)[0];
    return newest?.view === undefined ? null : { url: newest.url, name: 'name' in newest.view.data && typeof newest.view.data.name === 'string' ? newest.view.data.name : '' };
  }, [toolId, doc, nodeId, nodes]);
  const [resultOpen, setResultOpen] = React.useState(false);
  // A frame the source player's camera menu asked for (tools design §4 camera menu): applied to the draft once, then dropped.
  const frameRequest = toolId === 'video.extract-frames' ? session?.params.frameMode : undefined;
  React.useEffect(() => {
    if (frameRequest !== 'first' && frameRequest !== 'last' && frameRequest !== 'current') return;
    store.getState().setMiniToolParam('frameMode', undefined);
    if (current === null) return;
    const time = presentedTimeOf(presentation);
    // Current keeps its rule: it waits for a frame actually shown.
    if (frameRequest === 'current' && (time === null || grid === null)) return;
    const draft = current as VideoToolDraftById['video.extract-frames'];
    change({ ...draft, params: { ...draft.params, mode: frameRequest, ...(frameRequest === 'current' && time !== null && grid !== null ? { frameIndex: frameIndexOfMediaTime(time, grid) } : {}) } });
  }, [frameRequest, current, presentation, grid, change, store]);
  const spec = miniToolById(toolId);
  // The strip reads the actual presented frame itself while the source plays; the panel keeps its pause-and-seek cadence.
  const liveClock = React.useMemo(() => binding && presentation ? { element: binding.element, read: () => presentedTimeOf(presentation) } : undefined, [binding, presentation]);
  // The box following the tracked object per presented frame, from the tracking made for this selection (§10.3); the node
  // overlay reads it on the live clock while the source plays, so the panel keeps its pause-and-seek cadence.
  const trackedBoxAt = useTrackedBox(tracking, grid, eraseDraft?.params.range ?? null);
  // A platform-funded tool costs the user nothing, so its footer says Free (frames-split §5.5); so does the people
  // identification beside its button (execution design §13.4 people payer row).
  const platformFunded = miniToolChargeTo(toolId) === 'platform';
  const peopleFunded = miniToolChargeTo('people') === 'platform';
  /**
   * Starts the canvas pick that fills a draft slot, or ends it when that slot's pick is running.
   * @param key - The slot.
   * @throws {never} Never.
   */
  const pickSlot = React.useCallback((key: string): void => {
    if (disabled) return;
    const running = store.getState().pickSession;
    if (running?.purpose === 'miniToolSlot' && running.slotKey === key) store.getState().endPick(); else store.getState().startMiniToolSlotPick(nodeId, key);
  }, [disabled, store, nodeId]);
  /**
   * Ends a running canvas pick.
   * @throws {never} Never.
   */
  const endPick = React.useCallback((): void => { store.getState().endPick(); }, [store]);
  /**
   * Makes a dialogue row the active one, which a person box pressed on the node fills.
   * @param dialogueId - The row.
   * @throws {never} Never.
   */
  const activeDialogue = React.useCallback((dialogueId: string): void => { store.getState().setMiniToolParam('activeDialogueId', dialogueId); }, [store]);
  const openTimeline = React.useCallback((): void => setTimelineOpen(true), []);
  const presentationFailure = presentation?.failure ?? null;
  if (spec === undefined) return null;
  // An erase draft starts on the whole grid, so until the selected version is known there is no draft: the panel shows only
  // why it waits, or the candidate's failure and its Retry, as every other tool's panel does (frames-split §7.12).
  if (current === null && source !== null && reading.state === 'absent') {
    const state = presentation?.panelState ?? 'waiting-presentation';
    return <NodePanelMount nodeId={nodeId}><div data-testid='video-tool-waiting' className='nowheel nodrag flex items-center justify-between gap-3 rounded-overlay border border-border bg-popover p-3'>
      <p className={state === 'waiting-presentation' ? 'text-xs text-muted-foreground' : 'text-xs text-status-error-foreground'}>{t(state === 'retryable' ? 'canvas.miniTool.videoUI.preparationFailed'
        : state === 'unsupported' ? (presentationFailure === 'too_long' ? 'canvas.miniTool.videoUI.tooLongToPrepare' : 'canvas.miniTool.videoUI.ledgerUnsupported') : 'canvas.miniTool.videoUI.preparingVideo')}</p>
      {state === 'retryable' && presentation?.onRetry !== undefined ? <Button variant='outline' size='compact' loading={presentation.retrying === true} onClick={presentation.onRetry}>{t('canvas.task.action.retry')}</Button> : null}
    </div></NodePanelMount>;
  }
  if (current === null || source === null || current.source.canonicalURL !== source.canonicalURL) return <NodePanelMount nodeId={nodeId}><div className='nowheel nodrag rounded-overlay border border-border bg-popover p-3'><p className='text-xs'>{t(reading.state === 'unsupported' || reading.state === 'invalid' ? 'canvas.miniTool.videoUI.unsupportedDraft' : current !== null && source !== null ? 'canvas.miniTool.videoUI.sourceChanged' : 'canvas.miniTool.videoUI.sourceUnavailable')}</p>{source === null || disabled ? null : <Button variant='outline' size='sm' onClick={() => { store.getState().endPick(); store.getState().resetMiniToolSource(source.canonicalURL, {}); clearVideoToolDraft(doc, nodeId, toolId);
    // Without a selected version yet, the draft starts once one is (frames-split §7.13 absent × Open).
    if (selectedRef === undefined) initialized.current = false; else commitVideoToolDraft(doc, nodeId, toolId, createVideoToolDraft(toolId, source, selectedRef, gridFrames ?? undefined)); }}>{t(current !== null && source !== null ? 'canvas.miniTool.videoUI.useCurrentSource' : 'canvas.miniTool.videoUI.rebuildDraft')}</Button>}</div></NodePanelMount>;
  // The panel shows the worst of the current video and every picked input (frames-split §7.12 last paragraph).
  const shown = worstVideoToolPanelState([{ state: presentation?.panelState ?? 'usable', retrying: presentation?.retrying === true, onRetry: presentation?.onRetry },
    ...inputURLs.map((url) => ({ state: byURL.states.get(url) ?? 'waiting-presentation' as VideoToolPanelState, retrying: repairing.has(url), onRetry: (): void => repairInput(url) }))]);
  const validSource = presentation?.status === 'ready' && presentation.sourceURL === source.canonicalURL && grid !== null && shown.state === 'usable';
  const selectedTime = presentedTimeOf(presentation);
  const needsCurrent = toolId === 'video.extract-frames' && (current as VideoToolDraftById['video.extract-frames']).params.mode === 'current';
  // Cuts at or past the grid's end belong to another version's grid; they are shown to adjust and never planned.
  const outsideCuts = toolId === 'video.split' && grid !== null ? cutsOutsideGrid(grid.frameCount, (current as VideoToolDraftById['video.split']).params.cuts) : [];
  // The planned split outputs while the selected version's grid is usable, which the panel also states when over the cap (frames-split §10.7).
  const splitCount = toolId === 'video.split' && validSource && grid !== null && !stale && outsideCuts.length === 0 ? planVideoSplit(grid, (current as VideoToolDraftById['video.split']).params.cuts).length : null;
  // An expansion runs once its frame pads the source; an erase once its selection is tracked.
  const readyTool = expanded !== null ? isExpanded(expanded.params.frame, displaySize ?? expanded.source.mediaInfo) : eraseDraft !== null ? tracking !== undefined
    : lipSyncDraft !== null ? hasDialogue : transitionDraft !== null ? transitionDraft.params.clips.length === 2 && quoteFacts !== null : toolId !== 'video.split' || splitCount !== null;
  const canRun = !readOnly && !stale && (!needsCurrent || selectedTime !== null) && validSource && invalidFields.size === 0 && onRunVideo !== undefined && readyTool;
  // Transitions without a picked video keeps Run pressable to say so (canvas design §4 transitions row).
  const awaitingInput = transitionDraft !== null && transitionDraft.params.clips.length < 2 && !readOnly && !stale && validSource && onRunVideo !== undefined;
  // What Export says while Run cannot run (canvas design §10 editor × export): the condition the panel waits on.
  const exportBlockedReason = canRun || readOnly ? undefined : stale ? t('canvas.miniTool.videoUI.videoUpdated') : invalidFields.size > 0 ? t('canvas.miniTool.videoUI.invalidNumber') : t('canvas.miniTool.panel.sourceMissing');
  const transparent = presentation?.transparent === true;
  // Track selection anchors on the presented frame, as its press does (analyse); Run is judged on the anchor it sends.
  const pressFrame = eraseDraft === null || selectedTime === null || grid === null ? undefined : frameIndexOfMediaTime(selectedTime, grid);
  const trackBlockedReason = eraseDraft === null ? undefined : eraseBlock(eraseDraft.params.range, pressFrame === undefined ? eraseDraft.params.anchor : { frameIndex: pressFrame }, grid, eraseLimits, transparent, t);
  const splitOverCap = splitCount !== null && maxOutputs !== undefined && splitCount > maxOutputs;
  // The header counts the outputs a run plans (demo main.tsx): one per split segment, one for every other tool.
  const outputCount = toolId === 'video.split' ? splitCount ?? splitCuts(gridFrames ?? Infinity, (current as VideoToolDraftById['video.split']).params.cuts).length + 1 : 1;
  const header = <span className='text-xs text-muted-foreground'>{t('canvas.miniTool.videoUI.outputCount', { count: outputCount })}</span>;
  const runBlockedReason = awaitingInput ? t('canvas.generatePanel.errorNoSourceVideo') : !canRun ? undefined
    : eraseDraft !== null ? eraseBlock(eraseDraft.params.range, eraseDraft.params.anchor, grid, eraseLimits, transparent, t)
      : lipSyncDraft !== null ? (lipSync === undefined || grid === null ? undefined : lipSyncRangeBlock(lipSyncDraft, grid, presentation?.display?.realFrameCount ?? grid.frameCount, lipSync, t))
        : transitionDraft !== null ? transitionClipBlock(transitionDraft, inputGrids, t)
          : expanded !== null ? expandBlock(expanded, displaySize ?? expanded.source.mediaInfo, presentation?.display?.duration ?? expanded.source.mediaInfo.duration, expandLimits, transparent, t)
          // More planned outputs than one run creates are refused here, before any node is made (frames-split §10.7).
            : splitOverCap ? t('canvas.miniTool.videoUI.tooManyOutputs', { max: maxOutputs }) : undefined;
  /**
   * Binds the stale draft, values unchanged, to the selected version (frames-split §7.13 Rebind); a cut, an erase range
   * end or anchor, or a lip-sync anchor outside its grid keeps the draft stale and says to adjust it first (demo decision D9).
   * @throws {never} Never.
   */
  function rebind(): void {
    // Transitions binds every clip input to its own selected version, each clip judged on its own grid.
    const boundRefs = transitionDraft === null ? selectedRef : transitionDraft.inputs.every((input) => inputRefs.has(input.inputId))
      ? Object.fromEntries(transitionDraft.inputs.map((input) => [input.inputId, inputRefs.get(input.inputId)!])) as InputPresentationRef : undefined;
    if (current === null || !stale || boundRefs === undefined || readOnly) return;
    const gate = evaluateNodeGate({ locked: nodeDataMap(doc, nodeId)?.get('locked') === true });
    if (gate !== null) { toast.warning(t(gate.toastKey)); return; }
    if (transitionDraft !== null && transitionDraft.params.clips.some((clip) => { const own = inputGrids.get(clip.inputId); return own === undefined || clip.out > own.frameCount; })) {
      setOutsideFound(current.revision); toast.warning(t('canvas.miniTool.videoUI.settingsOutOfRange')); return;
    }
    if (outsideCuts.length > 0 || eraseDraft !== null && grid !== null && eraseOutsideGrid(eraseDraft, grid.frameCount)
      || lipSyncDraft !== null && grid !== null && lipSyncDraft.params.anchor.frameIndex >= grid.frameCount) { setOutsideFound(current.revision); toast.warning(t('canvas.miniTool.videoUI.settingsOutOfRange')); return; }
    rebindVideoToolDraft(doc, nodeId, toolId, boundRefs, current.revision);
  }
  /**
   * Freezes exactly the visible source frame at the press before execution.
   * @returns The press outcome, or undefined when nothing was sent.
   * @throws {never} The execution callback owns request failures.
   */
  function run(): Promise<unknown> | undefined {
    if (!canRun || onRunVideo === undefined) return undefined;
    const gate = evaluateNodeGate({ locked: nodeDataMap(doc, nodeId)?.get('locked') === true });
    if (gate !== null) { toast.warning(t(gate.toastKey)); return undefined; }
    store.getState().endPick();
    if (current === null) return undefined;
    let frozen: VideoToolDraft = current;
    if (toolId === 'video.extract-frames' && presentation !== undefined && (current as VideoToolDraftById['video.extract-frames']).params.mode === 'current') {
      const actualTime = presentedTimeOf(presentation);
      if (actualTime === null || grid === null) return undefined;
      const frames = current as VideoToolDraftById['video.extract-frames'];
      const next = { ...frames, params: { ...frames.params, frameIndex: frameIndexOfMediaTime(actualTime, grid) } };
      // The run's nodes and edges are its one undo batch; the time frozen at the press is no step of its own (canvas design §3.3).
      if (!change(next, false)) return undefined;
      const committed = readVideoToolDraft(doc, nodeId, toolId);
      if (committed.state !== 'supported') return undefined;
      frozen = committed.draft;
    }
    // A quoted run sends the quoted request: the same facts and the output node the quote named (§97 D27-1).
    return quoteFacts === null ? onRunVideo(nodeId, toolId, frozen, matchingRecords)
      : onRunVideo(nodeId, toolId, frozen, matchingRecords, { ...quoteFacts, outputNodeIds: quote.outputNodeIds });
  }
  const frame = binding?.getPresentedFrame() ?? null;
  const currentFrame = frame !== null && frame.sourceKey === binding?.sourceKey && frame.sourceEpoch === binding.sourceEpoch && frame.seekEpoch === binding.getSeekEpoch();
  // The lip-sync people are drawn over the node's own video at their face boxes; a box pressed binds the active row to that
  // person of the identification shown (canvas design line 98).
  const peopleOverlay = overlayTarget && binding && lipSyncDraft !== null ? createPortal(<VideoToolNodeOverlay
    people={analysing ? undefined : visiblePeople} activePersonId={activeRow?.personId} cappedPersonIds={cappedPersonIds}
    onPerson={(personId) => {
      const id = activeRow?.dialogueId;
      if (visiblePeople === undefined || id === undefined) return;
      if (overPeopleLimit(lipSyncDraft.params.dialogues, id, personId, maxPeople)) { toast.warning(t('server.mini_tool.lipSyncTooManyPeople', { max: maxPeople ?? 0 })); return; }
      change({ ...lipSyncDraft, params: { ...lipSyncDraft.params, dialogues: lipSyncDraft.params.dialogues.map((row) => row.dialogueId === id ? { ...row, personId, analysisRunId: visiblePeople.analysisRunId } : row) } });
    }}
    disabled={disabled || stale} revision={lipSyncDraft.revision} sourceEpoch={binding.sourceEpoch} seekEpoch={binding.getSeekEpoch()}
  />, overlayTarget) : null;
  // The erase selection is drawn over the node's own video, in the player's overlay host (execution design §10.3).
  const overlay = overlayTarget && binding && eraseDraft !== null ? createPortal(<VideoToolNodeOverlay
    region={eraseDraft.params.region}
    selection={session?.params.videoRegionMode === 'point' ? 'point' : 'rectangle'}
    onRegion={(region) => { change({ ...eraseDraft, params: { ...eraseDraft.params, region } }); }}
    trackedBoxAt={trackedBoxAt} presentedTime={selectedTime} liveClock={liveClock}
    tracked={trackingStatus === 'tracked'}
    disabled={disabled || !currentFrame}
    revision={eraseDraft.revision} sourceEpoch={binding.sourceEpoch} seekEpoch={binding.getSeekEpoch()}
  />, overlayTarget) : null;
  // A quoted footer on the payer's key names the key and the credits the video processing takes as well (§12.6).
  const ownFooter = costs?.execution === undefined && !platformFunded;
  return <>{overlay}{peopleOverlay}<NodePanelMount nodeId={nodeId} drop={drop}><MiniToolPanel titleIcon customWide={toolId === 'video.lip-sync'} aside={header} spec={spec} modelControls={undefined} modelEntry={undefined} params={{}} onParams={() => undefined} source={{ url: source.canonicalURL, ...source.mediaInfo }} sizeTiers={[]} slots={{}} slotCaps={{}} pickingSlot={null} onPickSlot={() => undefined} onClearSlot={() => undefined} prompt='' onPrompt={() => undefined} creditText={platformFunded ? t('canvas.miniTool.panel.free') : costs?.execution ?? quote.text ?? ''} creditDetail={ownFooter ? quote.detail : undefined} creditAlso={ownFooter ? quote.also : undefined} refusal={running ? 'exporting' : canRun || awaitingInput ? null : 'slotMissing'} runBlockedReason={runBlockedReason} onRun={() => { void run(); }} onClose={close} customBody={<>{stale ? <div data-testid='video-tool-stale' className='flex items-center justify-between gap-3 rounded-chrome border border-border p-2 text-xs'><span>{t('canvas.miniTool.videoUI.videoUpdated')}</span><Button variant='outline' size='compact' disabled={readOnly || !validSource} onClick={rebind}>{t('canvas.miniTool.videoUI.applyToVideo')}</Button></div> : null}{analysisReadings.failed ? <div className='flex items-center justify-between gap-2 text-xs text-status-error-foreground'><span>{t('canvas.miniTool.videoUI.analysisFailed')}</span><Button variant='outline' size='compact' loading={analysisReadings.fetching} onClick={() => { for (const reference of refs) void queryClient.invalidateQueries({ queryKey: miniToolAnalysisQuery(reference.analysisRunId).queryKey }); }}>{t('canvas.task.action.retry')}</Button></div> : null}<VideoToolControls toolId={toolId} draft={current} onChange={change} analyses={matchingRecords} grid={validSource ? grid : null} previewSource={presentation?.previewSource} presentedTime={selectedTime} liveClock={liveClock} disabled={disabled || !validSource && (toolId !== 'video.extract-frames' || reading.state === 'absent')} onAnalyse={analyse} onRetryTracking={retryTracking} lipSync={lipSync} pickingSlot={pick?.purpose === 'miniToolSlot' ? pick.slotKey ?? null : null} inputNames={inputNames} onPick={pickSlot} onEndPick={endPick} onActiveDialogue={activeDialogue} inputGrids={inputGrids} onEditTimeline={openTimeline} analysing={analysing} analysisDisabled={stale} outsideMarked={outsideFound !== null && outsideFound === current.revision}
    analysisCreditText={costs?.analysis ?? (lipSyncDraft !== null && peopleFunded ? t('canvas.miniTool.panel.free') : trackingCost.estimate)} analysisCreditDetail={costs?.analysis === undefined ? trackingCost.estimateDetail : undefined}
    analysisCreditAlso={costs?.analysis === undefined ? trackingCost.estimateAlso : undefined} analysisActualCreditText={costs?.analysisActual ?? trackingCost.actual}
    onOpenResult={removeBgResult === null ? undefined : () => setResultOpen(true)} regionSelection={session?.params.videoRegionMode === 'point' ? 'point' : 'rectangle'} onRegionSelection={(mode) => store.getState().setMiniToolParam('videoRegionMode', mode)}
    trackBlockedReason={trackBlockedReason} trackingStatus={trackingStatus} expandSize={displaySize ?? undefined} onSeek={presentation?.onSeek} onPlayRange={presentation?.onPlayRange} sourceEpoch={presentation?.sourceEpoch ?? 0} seekEpoch={presentation?.seekEpoch ?? 0} onInvalidChange={invalidChange} />{invalidFields.size === 0 || lipSyncDraft !== null ? null : <p className='text-xs text-status-error-foreground'>{t('canvas.miniTool.videoUI.invalidNumber')}</p>}{guard === null ? null : <p data-testid='video-tool-guard' className='text-xs text-status-error-foreground'>{guard}</p>}{splitOverCap ? <p data-testid='video-output-cap' className='text-xs text-status-error-foreground'>{t('canvas.miniTool.videoUI.outputCapExceeded', { cap: maxOutputs, count: splitCount })}</p> : null}{validSource ? null : shown.state === 'retryable' || shown.retrying ? <div className='flex items-center justify-between gap-3 rounded-chrome border border-status-error-border bg-status-error-bg p-2 text-xs text-status-error-foreground'><span>{t(presentation?.readFailed === true ? 'canvas.miniTool.videoUI.sourceUnavailable' : presentation?.status === 'failed' ? 'canvas.miniTool.videoUI.mediaError' : 'canvas.miniTool.videoUI.preparationFailed')}</span><Button variant='outline' size='compact' loading={shown.retrying} onClick={shown.onRetry}>{t('canvas.task.action.retry')}</Button></div> : <p className={shown.state === 'unsupported' ? 'text-xs text-status-error-foreground' : 'text-xs text-muted-foreground'}>{t(shown.state === 'unsupported' ? (presentationFailure === 'too_long' ? 'canvas.miniTool.videoUI.tooLongToPrepare' : 'canvas.miniTool.videoUI.ledgerUnsupported') : presentation?.status === 'failed' ? 'canvas.miniTool.videoUI.mediaError' : 'canvas.miniTool.videoUI.preparingVideo')}</p>}</>} /></NodePanelMount>{transitionDraft === null ? null : <VideoTimelineDialog projectId={projectId} open={timelineOpen} onOpenChange={setTimelineOpen} draft={transitionDraft} onChange={change} inputNames={inputNames} disabled={disabled} onRun={run} runBlockedReason={exportBlockedReason ?? runBlockedReason} inputGrids={inputGrids} inputFormats={inputFormats} />}{removeBgResult === null ? null : <VideoResultPreviewDialog open={resultOpen} onOpenChange={setResultOpen} projectId={projectId} url={removeBgResult.url} name={removeBgResult.name} />}</>;
}
