// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { useQuery } from '@tanstack/react-query';
import { useStore } from '@xyflow/react';
import * as React from 'react';

import { getLocale } from '@breatic/shared';
import type { MediaPlayerVideoSnapshot } from '@web/spaces/canvas/nodes/_shared/MediaPlayer';

import {
  VIDEO_TOOL_IDS,
  type VideoToolId,
  catalogEntryOf,
  containersLabelOf,
  defaultParamsOf,
  isModelTool,
  lengthLimitOf,
  miniToolById,
  miniToolEstimateInput,
  modelOf,
  paramsOf,
  sourceLimitBy,
  tieredParamKeys,
  toolParamKeys,
  miniToolVariantKey,
  type MiniToolSlotValue,
  type MiniToolSnapshot,
  type MiniToolSpec,
} from '@breatic/shared/mini-tools';

import { getCachedJoinMaxClips, getCachedProresAlphaLimits } from '@web/data/api/canvas';
import { Button } from '@web/components/ui/button';
import type { CanvasNodeView } from '@web/data/yjs/canvas-space';
import { asContentView } from '@web/data/yjs/node-view';
import { useTranslation } from '@web/i18n/use-translation';
import { formatBytes } from '@web/lib/format-bytes';
import { toast } from '@web/lib/toast';
import { NodePanelMount } from '@web/spaces/canvas/_shared/NodePanelMount';
import { cropSourceSelector, intrinsicSize, isCropSource } from '@web/spaces/canvas/crop/crop-source';
import { canvasRootOf, useCanvasContext, useCanvasSession, useCanvasSessionStore } from '@web/spaces/canvas/canvas-context';
import { controlsForKeys } from '@web/spaces/canvas/generate/model-controls';
import { modelCatalogQuery } from '@web/data/model-catalog-query';
import { useRunCheck } from '@web/spaces/canvas/generate/use-credit-estimate';
import { isJoinTool, joinClipsOf } from '@web/spaces/canvas/mini-tool/join';
import { containerVideoGate, hdrAlphaMaxSeconds } from '@web/spaces/canvas/mini-tool/container-video-gate';
import { useInputPresentations } from '@web/spaces/canvas/mini-tool/video/use-input-presentations';
import { useVideoPresentationRepair } from '@web/spaces/canvas/video-presentation/video-presentation-recovery';
import { useMiniToolRunning } from '@web/spaces/canvas/mini-tool/start-mini-tool-run';
import { presentedTimeOf, VideoToolPanelContainer, type VideoToolPanelContainerProps, type VideoToolPresentation } from '@web/spaces/canvas/mini-tool/video/VideoToolPanelContainer';
import { gridSeconds } from '@web/spaces/canvas/video-presentation/frame-grid-time';
import { MiniToolPanel, type MiniToolTimeline } from '@web/spaces/canvas/mini-tool/MiniToolPanel';
import {
  creditMode,
  expandCapOf,
  readsShownSize,
  blockedValuesOf,
  miniToolRefusal,
  pointParamKeys,
  resolvedParams,
  sharedCapOf,
  sizeTierChoices,
  slotLengthCap,
  rangeOf,
  sourceLimitOf,
  type MiniToolSourceInfo,
} from '@web/spaces/canvas/mini-tool/mini-tool-view';
import { hasInk } from '@web/spaces/canvas/mini-tool/paint-drawing';
import { expandDrop, frameForRatio, ratioFits, type ExpandRatio } from '@web/spaces/canvas/mini-tool/expand-frame';
import type { MiniToolCapture } from '@web/spaces/canvas/mini-tool/start-mini-tool-run';
import { useEscapeOnPanel } from '@web/spaces/canvas/use-escape-in-space';
import { visibleOps } from '@web/stores/drawing-draft';

/** No video inputs: a tool that reads no presentation. */
const NO_URLS: readonly string[] = [];

/** The params a changed source resets: they are measured on, or picked from, the source. */
const SOURCE_BOUND = new Set(['rect', 'range', 'orient', 'cells']);

/** Nothing picked into any slot. */
const NO_SLOTS = {} as const;

export interface MiniToolPanelContainerProps {
  nodes: readonly CanvasNodeView[];
  onRunVideo?: VideoToolPanelContainerProps['onRunVideo'];
  videoPresentation?: ReadonlyMap<string, VideoToolPresentation>;
  videoBindings?: ReadonlyMap<string, MediaPlayerVideoSnapshot>;
  /** The open audio node's player clock and seek, for a tool that picks a span of it (inner#2263). */
  audioBindings?: ReadonlyMap<string, MiniToolTimeline>;
  /** Whether the last write to the document was this user's. */
  getLastWriteWasLocal: () => boolean;
  /**
   * Run the tool on the snapshot taken at the press, with the drawing at the
   * press on a tool that draws. Resolves once a browser tool's file has
   * been made (or failed), or once a server tool's request has been answered
   * (or failed); a drawing tool's images are made and uploaded before that
   * request.
   */
  onRun: (
    nodeId: string,
    spec: MiniToolSpec,
    snapshot: MiniToolSnapshot,
    capture: MiniToolCapture | undefined,
    sourceSize: { width: number; height: number } | undefined,
  ) => Promise<unknown>;
}

/**
 * The pixel size of the picture or video the node is showing, read off the
 * element once it can be decoded. A size tier is measured on it when the
 * node's data does not carry the size.
 * @param spaceId - The Space the node is drawn in.
 * @param nodeId - The source node.
 * @param content - What the node shows, so a new one is read again.
 * @param wanted - Whether the tool measures anything on the source.
 * @returns The size, or null until it is known.
 */
function useShownSize(
  spaceId: string,
  nodeId: string,
  content: string,
  wanted: boolean,
): { width: number; height: number } | null {
  const [size, setSize] = React.useState<{ width: number; height: number } | null>(null);
  React.useEffect(() => {
    setSize(null);
    if (!wanted || content === '') return undefined;
    const el = canvasRootOf(spaceId).querySelector(cropSourceSelector(nodeId));
    if (!isCropSource(el)) return undefined;
    /** Take the size once the element can say it. */
    const read = (): void => {
      const found = intrinsicSize(el);
      if (found.width > 0 && found.height > 0) setSize(found);
    };
    read();
    el.addEventListener('load', read);
    el.addEventListener('loadedmetadata', read);
    return () => {
      el.removeEventListener('load', read);
      el.removeEventListener('loadedmetadata', read);
    };
  }, [spaceId, nodeId, content, wanted]);
  return size;
}

/**
 * The open mini-tool panel (inner#888 §7): reads the draft from the canvas
 * session, the pinned model from the catalog and the source from the node,
 * and hangs the panel under the node.
 * @param root0 - Component props.
 * @param root0.nodes - The canvas's node views.
 * @param root0.getLastWriteWasLocal - Whether the last document write was this user's.
 * @param root0.onRun - Run the tool on a snapshot.
 * @param root0.onRunVideo - Runs the complete persisted video draft.
 * @param root0.videoBindings - Actual node attachment and independent overlay host.
 * @param root0.videoPresentation - The node owner's authoritative source presentation facts.
 * @param root0.audioBindings - The open audio node's player clock and seek.
 * @returns The panel, or null when no mini-tool panel is open.
 */
export function MiniToolPanelContainer({
  nodes,
  getLastWriteWasLocal,
  onRun,
  onRunVideo,
  videoPresentation,
  videoBindings,
  audioBindings,
}: MiniToolPanelContainerProps): React.JSX.Element | null {
  const kind = useCanvasSession((s) => s.panelKind);
  const host = useCanvasSession((s) => s.panelHostId);
  const draft = useCanvasSession((s) => s.miniTool);
  if (kind !== 'miniTool' || host === null || draft === null) return null;
  const spec = miniToolById(draft.toolId);
  const node = nodes.find((n) => n.id === host);
  if (spec === undefined || node === undefined) return null;
  if ((VIDEO_TOOL_IDS as readonly string[]).includes(spec.id)) return <VideoToolPanelContainer key={`${host}:${spec.id}`} nodeId={host} toolId={spec.id as VideoToolId} node={node} nodes={nodes} presentation={videoPresentation?.get(host)} binding={videoBindings?.get(host)?.binding} overlayTarget={videoBindings?.get(host)?.overlayTarget} sourceBinding={videoBindings?.get(host)?.sourceBinding} onRunVideo={onRunVideo} />;
  return (
    <OpenMiniToolPanel
      key={`${host}:${spec.id}`}
      nodeId={host}
      node={node}
      spec={spec}
      getLastWriteWasLocal={getLastWriteWasLocal}
      onRun={onRun}
      videoPresentation={videoPresentation?.get(host)}
      videoBinding={videoBindings?.get(host)}
      audioTimeline={audioBindings?.get(host)}
    />
  );
}

interface OpenMiniToolPanelProps {
  nodeId: string;
  node: CanvasNodeView;
  spec: MiniToolSpec;
  getLastWriteWasLocal: () => boolean;
  onRun: MiniToolPanelContainerProps['onRun'];
  /** The video node's presentation, whose clock and grid a video span is picked against. */
  videoPresentation: VideoToolPresentation | undefined;
  /** The video node's attachment, whose element the strip follows while it plays. */
  videoBinding: MediaPlayerVideoSnapshot | undefined;
  /** The audio node's player clock and seek. */
  audioTimeline: MiniToolTimeline | undefined;
}

/**
 * The time strip's clock for a tool open on a video or an audio node: the video's presented frame, seek and grid step,
 * or the audio player's time and seek.
 * @param presentation - The video node's presentation.
 * @param binding - The video node's attachment.
 * @param audio - The audio node's player clock.
 * @returns The clock, or undefined while the node has reported none.
 * @throws {never} Never.
 */
function useSourceTimeline(presentation: VideoToolPresentation | undefined, binding: MediaPlayerVideoSnapshot | undefined, audio: MiniToolTimeline | undefined): MiniToolTimeline | undefined {
  const element = binding?.binding?.element;
  return React.useMemo((): MiniToolTimeline | undefined => {
    if (audio !== undefined) return audio;
    if (presentation === undefined) return undefined;
    const grid = presentation.grid;
    return {
      presentedTime: presentedTimeOf(presentation),
      ...(element === undefined ? {} : { liveClock: { element, read: () => presentedTimeOf(presentation) } }),
      ...(presentation.onSeek === undefined ? {} : { onSeek: presentation.onSeek }),
      ...(grid === null ? {} : { rangeStep: gridSeconds(grid, 1) }),
    };
  }, [audio, presentation, element]);
}

/**
 * The panel while it is open on one node and one tool.
 * @param root0 - Component props.
 * @param root0.nodeId - The source node.
 * @param root0.node - Its view.
 * @param root0.spec - The tool.
 * @param root0.getLastWriteWasLocal - Whether the last document write was this user's.
 * @param root0.onRun - Run the tool on a snapshot.
 * @param root0.videoPresentation - The video node's presentation.
 * @param root0.videoBinding - The video node's attachment.
 * @param root0.audioTimeline - The audio node's player clock and seek.
 * @returns The mounted panel, or null while the pinned model is not known yet.
 */
function OpenMiniToolPanel({
  nodeId,
  node,
  spec,
  getLastWriteWasLocal,
  onRun,
  videoPresentation,
  videoBinding,
  audioTimeline,
}: OpenMiniToolPanelProps): React.JSX.Element | null {
  const t = useTranslation();
  const timeline = useSourceTimeline(videoPresentation, videoBinding, audioTimeline);
  const draft = useCanvasSession((s) => s.miniTool);
  const pickSession = useCanvasSession((s) => s.pickSession);
  const closeActivePanel = useCanvasSession((s) => s.closeActivePanel);
  const setMiniToolParam = useCanvasSession((s) => s.setMiniToolParam);
  const setMiniToolPrompt = useCanvasSession((s) => s.setMiniToolPrompt);
  const setMiniToolComparing = useCanvasSession((s) => s.setMiniToolComparing);
  const clearMiniToolSlot = useCanvasSession((s) => s.clearMiniToolSlot);
  const moveMiniToolSlotItem = useCanvasSession((s) => s.moveMiniToolSlotItem);
  const removeMiniToolSlotItem = useCanvasSession((s) => s.removeMiniToolSlotItem);
  const resetMiniToolSource = useCanvasSession((s) => s.resetMiniToolSource);
  const startMiniToolSlotPick = useCanvasSession((s) => s.startMiniToolSlotPick);
  const endPick = useCanvasSession((s) => s.endPick);
  const setExpand = useCanvasSession((s) => s.setExpand);
  const setMiniToolSourceSize = useCanvasSession((s) => s.setMiniToolSourceSize);
  const sessionStore = useCanvasSessionStore();

  const { data: catalog, isError } = useQuery(modelCatalogQuery());
  // The way the user picked decides the model, and so the controls and the estimate (inner#2082).
  const pickedModel = modelOf(spec, draft?.params ?? {});
  const entry = pickedModel !== undefined && catalog !== undefined ? catalogEntryOf(catalog, pickedModel) : undefined;
  const modelMissing = isModelTool(spec) && (isError || (catalog !== undefined && entry === undefined));
  React.useEffect(() => {
    if (!modelMissing) return;
    toast.error(t('canvas.generatePanel.catalogUnavailable'), { id: 'mini-tool-model-unavailable' });
    closeActivePanel();
  }, [modelMissing, closeActivePanel, t]);

  const view = asContentView(node.data);
  const content = view !== undefined && 'content' in view ? (view.content ?? '') : '';
  // A crop is converted with the size the node's crop box read off the shown
  // picture, the size the export crops in (inner#888 §7.4.1).
  const crops = !isModelTool(spec) && spec.params.some((param) => param.kind === 'rect');
  const measured = draft?.sourceSize ?? null;
  const { spaceId, projectId } = useCanvasContext();
  // A press of this tool on this node still waiting (inner#1490) holds the
  // button the way an export does: it outlives the panel it was made in.
  const running = useMiniToolRunning(spaceId, nodeId, spec.id);
  const exporting = (draft?.exporting ?? false) || running;
  const dataWidth = view !== undefined && 'width' in view ? view.width : undefined;
  const dataHeight = view !== undefined && 'height' in view ? view.height : undefined;
  // The picture is read off the node only when its data does not carry the size.
  const shown = useShownSize(
    spaceId,
    nodeId,
    content,
    readsShownSize(spec) && (dataWidth === undefined || dataHeight === undefined),
  );
  const source = React.useMemo<MiniToolSourceInfo>(
    () => ({
      width: crops ? measured?.width : (dataWidth ?? shown?.width),
      height: crops ? measured?.height : (dataHeight ?? shown?.height),
      duration: view !== undefined && 'duration' in view ? view.duration : undefined,
      url: content === '' ? undefined : content,
      sizeBytes: view !== undefined && 'sizeBytes' in view ? view.sizeBytes : undefined,
      mimeType: view !== undefined && 'mimeType' in view ? view.mimeType : undefined,
    }),
    [crops, measured, dataWidth, dataHeight, view, shown, content],
  );

  // An expand frame is held as shares of the source and sized against the
  // source's pixels, which go into the draft (`sourceSize`) that
  // `ExpandFrameOverlay` reads; the overlay reads the model's cap itself.
  const expandDraft = draft?.expand ?? null;
  // The panel hangs under the expand frame, which reaches past the node. Read
  // from the draft and the node's size, which the canvas keeps while the node
  // is off screen; the panel re-renders only when the reach itself changes.
  const drop = useStore((s) =>
    expandDraft === null ? 0 : expandDrop(expandDraft, s.nodeLookup.get(nodeId)?.measured.height ?? 0, s.transform[2]),
  );
  const sourceWidth = source.width;
  const sourceHeight = source.height;
  const heldSize = draft?.sourceSize;
  React.useEffect(() => {
    if (spec.expand === undefined || sourceWidth === undefined || sourceHeight === undefined) return;
    if (heldSize?.width === sourceWidth && heldSize.height === sourceHeight) return;
    setMiniToolSourceSize({ width: sourceWidth, height: sourceHeight });
  }, [spec, sourceWidth, sourceHeight, heldSize, setMiniToolSourceSize]);
  // Built from the ratio alone, so dragging the frame does not re-render the
  // panel; a ratio reads the frame as it stands when picked.
  const expandRatio = expandDraft?.ratio;
  const expand = React.useMemo(() => {
    if (expandRatio === undefined || sourceWidth === undefined || sourceHeight === undefined) return undefined;
    const size = { width: sourceWidth, height: sourceHeight };
    return {
      ratio: expandRatio,
      source: size,
      fits: (ratio: ExpandRatio): boolean => ratioFits(ratio, size, expandCapOf(entry)),
      onRatio: (ratio: ExpandRatio): void => {
        const frame = sessionStore.getState().miniTool?.expand?.frame;
        if (frame !== undefined) setExpand({ frame: frameForRatio(ratio, size, frame), ratio });
      },
    };
  }, [expandRatio, sourceWidth, sourceHeight, entry, setExpand, sessionStore]);

  // The source took new content while the panel was open: whatever was
  // measured on the old one is reset, and the user is told (§7.2).
  const sourceContent = draft?.sourceContent;
  React.useEffect(() => {
    if (sourceContent === undefined || content === '' || content === sourceContent) return;
    if (pickSession !== null) endPick();
    const all = defaultParamsOf(spec);
    const defaults = Object.fromEntries(
      isModelTool(spec)
        ? pointParamKeys(spec).map((key) => [key, null])
        : spec.params.filter((param) => SOURCE_BOUND.has(param.kind)).map((param) => [param.key, all[param.key]]),
    );
    resetMiniToolSource(content, defaults);
    toast.warning(
      t(getLastWriteWasLocal() ? 'canvas.miniTool.panel.sourceChanged' : 'canvas.miniTool.panel.sourceChangedByPeer'),
    );
  }, [content, sourceContent, pickSession, endPick, spec, resetMiniToolSource, getLastWriteWasLocal, t]);

  const draftParams = draft?.params;
  const sizeTiers = React.useMemo(
    () => sizeTierChoices(spec, entry, draftParams ?? {}, source),
    [spec, entry, draftParams, source],
  );
  const slots = draft?.slots ?? NO_SLOTS;
  const params = React.useMemo(
    () => resolvedParams(spec, entry, draftParams ?? {}, source, sizeTiers, slots),
    [spec, entry, draftParams, source, sizeTiers, slots],
  );
  // A param chosen as an output size draws as tiers; the rest as the model's controls. Their names are in the interface
  // language, so the list is rebuilt when it changes.
  const locale = getLocale();
  // The picked way's own settings are drawn (inner#2441), a value past the model's pixel cap on the source greyed out.
  const blocked = React.useMemo(() => blockedValuesOf(spec, entry, params, source), [spec, entry, params, source]);
  const modelControls = React.useMemo(() => {
    if (entry === undefined) return undefined;
    const tiered = new Set(tieredParamKeys(spec, params));
    const display = Object.fromEntries(
      isModelTool(spec) ? paramsOf(spec, params).flatMap((param) => (param.display === undefined ? [] : [[param.key, param.display]])) : [],
    );
    // A count that shares its cap with a slot's picks goes up to what they leave it.
    const own = new Map(isModelTool(spec) ? paramsOf(spec, params).map((param) => [param.key, param]) : []);
    const controls = controlsForKeys(entry, toolParamKeys(spec, params).filter((key) => !tiered.has(key)), display).map((control) => {
      if (control.kind === 'range') {
        const param = own.get(control.name);
        const declared = entry.params[control.name];
        const { min = control.min, max = control.max } = declared === undefined ? {} : rangeOf(declared, params, source);
        return { ...control, min, max: (param === undefined ? undefined : sharedCapOf(param, max, slots)) ?? max };
      }
      const held = control.kind === 'choice' ? blocked[control.name] : undefined;
      return held === undefined || control.kind !== 'choice'
        ? control
        : { ...control, options: control.options.map((option) => (held.includes(option.value) ? { ...option, disabled: true } : option)) };
    });
    // A tool's ways to run come first, named as a model's values are (inner#2082).
    const variant = isModelTool(spec) ? spec.variant : undefined;
    return variant === undefined
      ? controls
      : [{ kind: 'choice' as const, name: variant.key, options: variant.options.map((option) => ({ value: option.value, label: t(miniToolVariantKey(spec.id, option.value)) })), stack: true }, ...controls];
  // eslint-disable-next-line react-hooks/exhaustive-deps -- the value names read the active locale, so the list is rebuilt when it changes
  }, [entry, spec, params, slots, blocked, locale, t]);
  const prompt = draft?.prompt ?? '';
  // A join's list cap is served with the canvas limits: a container tool
  // has no catalog entry to read `max_items` from (inner#1825 §6.3).
  const join = isJoinTool(spec);
  const joinCap = join ? (getCachedJoinMaxClips() ?? undefined) : undefined;
  const slotCaps = React.useMemo(
    () => Object.fromEntries(spec.slots.map((slot) => [slot.key, join ? joinCap : entry?.params[slot.param]?.max_items])),
    [spec, entry, join, joinCap],
  );
  // A join's draft is its whole list, the first clip included: the first
  // clip is what the run reads as its source, the rest its clips (§6.5).
  const sent = React.useMemo((): Pick<MiniToolSnapshot, 'source' | 'slots'> => {
    const list = join ? spec.slots.find((slot) => slot.many) : undefined;
    const held = list === undefined ? undefined : (slots as MiniToolSnapshot['slots'])[list.key];
    if (list === undefined || !Array.isArray(held)) {
      return { source: { url: content, ...(source.duration !== undefined && { duration: source.duration }) }, slots };
    }
    const [first, ...rest] = held as readonly MiniToolSlotValue[];
    return {
      source: { url: first?.url ?? '', ...(first?.duration !== undefined && { duration: first.duration }) },
      slots: { ...slots, [list.key]: rest },
    };
  }, [join, spec, slots, content, source.duration]);
  // A container video tool's output follows its inputs' transparency, which their selected presentation versions tell
  // (inner#2261): the run names each version, and waits while one is prepared or its preparation failed.
  const videoTool = spec.source === 'video' && spec.run.kind === 'container';
  const clipList = join ? spec.slots.find((slot) => slot.many)?.key : undefined;
  const inputUrls = React.useMemo((): readonly string[] => {
    if (!videoTool || sent.source.url === '') return NO_URLS;
    const clips = clipList === undefined ? [] : ((sent.slots[clipList] ?? []) as readonly MiniToolSlotValue[]).map((clip) => clip.url);
    return [sent.source.url, ...clips];
  }, [videoTool, sent, clipList]);
  const { repair, repairing } = useVideoPresentationRepair(projectId);
  const inputs = useInputPresentations(projectId, inputUrls, repairing);
  const gate = React.useMemo(() => containerVideoGate(inputUrls.map((url) => ({ url, state: inputs.states.get(url) ?? 'waiting-presentation', failure: inputs.failures.get(url) ?? null }))),
    [inputUrls, inputs]);
  const hostFormat = inputs.formats.get(sent.source.url);
  const hostTiming = inputs.timings.get(sent.source.url);
  const hdrMax = spec.run.kind === 'container' && spec.run.op === 'hdr' && hostFormat?.transparent === true && hostTiming !== undefined
    ? hdrAlphaMaxSeconds({ width: hostFormat.width, height: hostFormat.height, fps: hostTiming.fps }, hostTiming.pictureEnd - hostTiming.pictureStart, getCachedProresAlphaLimits())
    : null;
  const runBlockedReason = gate.kind === 'packed' ? t('canvas.miniTool.videoUI.ledgerUnsupported')
    : gate.kind === 'retryable' ? t('canvas.miniTool.videoUI.preparationFailed')
      : gate.kind === 'waiting' ? t('canvas.miniTool.videoUI.preparingVideo')
        : hdrMax === null ? undefined : t('canvas.miniTool.panel.hdrAlphaTooLong', { seconds: hdrMax });
  const retryUrl = gate.kind === 'retryable' ? gate.url : null;
  // The panel says why Run waits as the frame video tools' panels do (VideoToolPanelContainer): a muted line while the video
  // is prepared, its failure with a Retry, or that this tool cannot take it.
  const gateKind = gate.kind;
  const notice = React.useMemo(() => {
    if (gateKind === 'waiting') return <p data-testid='mini-tool-presentation-notice' className='text-xs text-muted-foreground'>{t('canvas.miniTool.videoUI.preparingVideo')}</p>;
    if (gateKind === 'packed') return <p data-testid='mini-tool-presentation-notice' className='text-xs text-status-error-foreground'>{t('canvas.miniTool.videoUI.ledgerUnsupported')}</p>;
    if (retryUrl === null) return undefined;
    return (
      <div data-testid='mini-tool-presentation-notice' className='flex items-center justify-between gap-3 rounded-chrome border border-status-error-border bg-status-error-bg p-2 text-xs'>
        <span className='text-status-error-foreground'>{t('canvas.miniTool.videoUI.preparationFailed')}</span>
        <Button type='button' variant='outline' size='compact' data-testid='mini-tool-presentation-retry' loading={repairing.has(retryUrl)} onClick={() => repair(retryUrl)}>
          {t('canvas.task.action.retry')}
        </Button>
      </div>
    );
  // eslint-disable-next-line react-hooks/exhaustive-deps -- the notice reads the active locale
  }, [gateKind, retryUrl, repairing, repair, t, locale]);
  const snapshot = React.useMemo<MiniToolSnapshot>(() => {
    if (inputUrls.length === 0) return { params, prompt, source: sent.source, slots: sent.slots };
    /**
     * The version an input's request names, where it was read.
     * @param url - The input's address.
     * @returns Its ref, or nothing.
     */
    const refOf = (url: string): { presentationRef: { toolInputId: string; planSha256: string } } | Record<string, never> => {
      const ref = inputs.refs.get(url);
      return ref === undefined ? {} : { presentationRef: ref };
    };
    const slotsWithRefs = clipList === undefined ? sent.slots
      : { ...sent.slots, [clipList]: ((sent.slots[clipList] ?? []) as readonly MiniToolSlotValue[]).map((clip) => ({ ...clip, ...refOf(clip.url) })) };
    return { params, prompt, source: { ...sent.source, ...refOf(sent.source.url) }, slots: slotsWithRefs };
  }, [params, prompt, sent, inputUrls, inputs, clipList]);
  const estimateInput = React.useMemo(
    () => miniToolEstimateInput(spec, { ...snapshot, source: { ...snapshot.source, width: sourceWidth, height: sourceHeight } }),
    [spec, snapshot, sourceWidth, sourceHeight],
  );
  // Priced, and asked why no upstream here takes it (#1521), said by the press.
  const { creditText: estimate, creditDetail: estimateDetail, refusalText } = useRunCheck(entry, estimateInput, catalog?.credit_multiplier ?? 1, projectId);
  const mode = creditMode(spec);
  const creditText =
    mode === 'free'
      ? t('canvas.miniTool.panel.free')
      : mode === 'usage'
        ? t('canvas.miniTool.panel.usage')
        : (estimate ?? '');
  // Only a priced run can be on the payer's key; free and usage-billed tools say their own sentence.
  const creditDetail = mode === 'free' || mode === 'usage' ? undefined : estimateDetail;

  const drawingSteps = draft?.drawing?.steps;
  const inked = React.useMemo(() => {
    if (spec.drawing === undefined || drawingSteps === undefined) return false;
    // The shape only scales the probe; a square stands in until the size is known.
    const aspect = source.width !== undefined && source.height !== undefined ? source.width / source.height : 1;
    return hasInk(visibleOps(drawingSteps), spec.drawing.kind, aspect);
  }, [spec, drawingSteps, source.width, source.height]);

  const refusal = miniToolRefusal({
    spec,
    entry,
    prompt,
    slots: sent.slots,
    sourceShown: content !== '' && (!crops || measured !== null),
    source,
    tiers: sizeTiers,
    exporting,
    inked,
    params,
    expandFrame: draft?.expand?.frame,
    ...(join && joinCap !== undefined ? { join: { clips: joinClipsOf(slots).length, cap: joinCap } } : {}),
  });
  const pickingSlot = pickSession?.purpose === 'miniToolSlot' ? (pickSession.slotKey ?? null) : null;

  const onParams = React.useCallback(
    (partial: Record<string, unknown>): void => {
      for (const [key, value] of Object.entries(partial)) setMiniToolParam(key, value);
    },
    [setMiniToolParam],
  );
  const onPickSlot = React.useCallback(
    (slotKey: string): void => {
      if (pickingSlot === slotKey) {
        endPick();
        return;
      }
      const slot = spec.slots.find((candidate) => candidate.key === slotKey);
      if (slot === undefined) return;
      startMiniToolSlotPick(nodeId, slotKey, slot.many ? slotCaps[slotKey] : undefined);
    },
    [pickingSlot, endPick, spec, startMiniToolSlotPick, nodeId, slotCaps],
  );
  const onRunPress = React.useCallback((): void => {
    if (refusal === 'sourceMissing') {
      toast.warning(t('canvas.miniTool.panel.sourceMissing'));
      return;
    }
    if (refusal === 'noUsableTier') {
      toast.warning(t('canvas.miniTool.panel.noUsableTier'));
      return;
    }
    if (refusal === 'noUsableFactor') {
      toast.warning(t('canvas.miniTool.panel.noUsableFactor'));
      return;
    }
    if (refusal === 'sourceFormat') {
      toast.warning(t('canvas.miniTool.panel.sourceFormat', { by: sourceLimitBy(spec), formats: containersLabelOf(entry?.params[spec.sourceParam]) }));
      return;
    }
    if (refusal === 'sourceFrameTooLarge') {
      const [width, height] = entry?.params[spec.sourceParam]?.max_frame ?? [0, 0];
      toast.warning(t('canvas.miniTool.panel.sourceFrameTooLarge', { by: sourceLimitBy(spec), width, height }));
      return;
    }
    if (refusal === 'sourceTooLargeToExpand') {
      toast.warning(t('canvas.miniTool.panel.sourceTooLargeToExpand'));
      return;
    }
    if (refusal === 'joinTooMany') {
      toast.warning(t('canvas.miniTool.panel.joinTooMany', { n: joinCap ?? 0 }));
      return;
    }
    if (refusal === 'slotTooLong') {
      toast.warning(t('canvas.miniTool.panel.slotTooLong', { limit: slotLengthCap(spec, entry, slots) ?? 0 }));
      return;
    }
    if (refusal === 'sourceTooLong' || refusal === 'sourceTooLarge') {
      const limit = sourceLimitOf(spec, entry, source)?.limit ?? 0;
      toast.warning(
        refusal === 'sourceTooLong'
          ? t('canvas.miniTool.panel.sourceTooLong', { by: sourceLimitBy(spec), ...lengthLimitOf(limit), kind: spec.source })
          : t('canvas.miniTool.panel.sourceTooLarge', { by: sourceLimitBy(spec), size: formatBytes(limit) }),
      );
      return;
    }
    if (refusal !== null) return;
    if (refusalText !== undefined) {
      toast.warning(refusalText);
      return;
    }
    // What the user made on the node is copied out now, so a later change
    // to the draft does not reach this run.
    const expandFrame = sessionStore.getState().miniTool?.expand?.frame;
    const capture: MiniToolCapture | undefined =
      spec.drawing !== undefined && drawingSteps !== undefined
        ? { kind: 'strokes', ops: visibleOps(drawingSteps) }
        : spec.expand !== undefined && expandFrame !== undefined && source.width !== undefined && source.height !== undefined
          ? { kind: 'expand', frame: { ...expandFrame }, sourceSize: { width: source.width, height: source.height } }
          : undefined;
    // A grid lays its tiles out from the source's pixels before the export.
    const sourceSize =
      source.width !== undefined && source.height !== undefined ? { width: source.width, height: source.height } : undefined;
    // Pressing Run leaves picking, as pressing generate does (inner#1304).
    if (sessionStore.getState().pickSession !== null) endPick();
    void onRun(nodeId, spec, snapshot, capture, sourceSize);
  }, [refusal, refusalText, onRun, nodeId, spec, entry, slots, snapshot, drawingSteps, source, sessionStore, endPick, t, joinCap]);

  useEscapeOnPanel(true, closeActivePanel);

  if (isModelTool(spec) && entry === undefined) return null;
  return (
    <NodePanelMount nodeId={nodeId} drop={drop}>
      <MiniToolPanel
        spec={spec}
        modelControls={modelControls}
        sizeTiers={sizeTiers}
        modelEntry={entry}
        params={params}
        onParams={onParams}
        onCompare={setMiniToolComparing}
        source={source}
        slots={slots}
        slotCaps={slotCaps}
        pickingSlot={pickingSlot}
        onPickSlot={onPickSlot}
        onClearSlot={clearMiniToolSlot}
        onMoveSlotItem={moveMiniToolSlotItem}
        onRemoveSlotItem={removeMiniToolSlotItem}
        prompt={prompt}
        onPrompt={setMiniToolPrompt}
        creditText={creditText}
        creditDetail={creditDetail}
        refusal={refusal}
        runBlockedReason={runBlockedReason}
        notice={notice}
        onRun={onRunPress}
        onClose={closeActivePanel}
        expand={expand}
        timeline={timeline}
      />
    </NodePanelMount>
  );
}
