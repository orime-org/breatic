// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The transitions Dialog's preview (inner#2047 execution design §13.5 preview row; frames-split §5.4, §7.17): the two clips
 * play on the Timeline Space's playback engine (`useTimelinePlayback`, one clock, every lane frozen while one seeks or runs
 * dry) from an in-memory two-track document, and while they overlap a WebGL layer composites them with the same
 * `gl-transition` shaders the GL container renders the export with, at the same per-output-frame progress and fitted to the
 * same rectangle; the two lanes' gains follow that progress too.
 */

import * as React from 'react';
import { createPortal } from 'react-dom';
import createTransition, { type GLTextureLike } from 'gl-transition';
import fade from 'gl-transitions/transitions/fade.glsl?raw';
import wipeLeft from 'gl-transitions/transitions/wipeLeft.glsl?raw';
import wipeRight from 'gl-transitions/transitions/wipeRight.glsl?raw';
import { Pause, Play, RefreshCw, RotateCcw } from 'lucide-react';
import type { FrameRate, TimelineDocumentV1, TimelineVideoClip, TimelineVideoSource } from '@breatic/shared';
import {
  clipFrameOnOutput, planVideoTimeline, transitionFitRect, transitionProgress,
  type VideoFrameTimeline, type VideoPlanGrid, type VideoToolInput, type VideoToolTimelineClip,
} from '@breatic/shared/mini-tools';
import { formatDecimal } from '@web/lib/format-decimal';
import { secondsText } from '@web/lib/seconds-text';
import { Button } from '@web/components/ui/button';
import { useTranslation } from '@web/i18n/use-translation';
import { useBoxSize } from '@web/lib/use-box-size';
import { checkerboardStyle } from '@web/spaces/canvas/_shared/checkerboard';
import { reportMiniToolFailure } from '@web/spaces/canvas/mini-tool/report-failure';
import type { TimelineMediaLayer } from '@web/spaces/timeline/media-layer-controller';
import { timelinePreviewFit } from '@web/spaces/timeline/timeline-preview-fit';
import { useTimelinePlayback } from '@web/spaces/timeline/use-timeline-playback';
import { useTimelinePresentations } from '@web/spaces/timeline/use-timeline-presentations';

/** The composition frame: the first clip's display size, transparent when either clip is (canvas design §4 transitions row). */
export interface VideoTimelineFormat { width: number; height: number; transparent: boolean }

/** One layer's presented frame against the frame the plan puts there. */
export interface PresentedLayerFrame {
  /** The renderer's last presented `mediaTime` in seconds, null before it presented any frame. */
  mediaTime: number | null;
  /** The layer's own grid rate. */
  fps: FrameRate;
  /** The frame of the layer's own grid the plan shows now. */
  plannedFrame: number;
}

/**
 * Whether every layer shows the frame the plan puts there (frames-split line 240): a layer's current frame is only its last
 * presented `mediaTime` × its own grid rate, rounded; a layer that presented nothing is not ready.
 * @param layers - Each visible layer.
 * @returns Whether the preview may draw the paused or scrubbed frame.
 * @throws {never} Never.
 */
export function layersShowPlannedFrames(layers: readonly PresentedLayerFrame[]): boolean {
  return layers.every((layer) => layer.mediaTime !== null && Math.round(layer.mediaTime * layer.fps.numerator / layer.fps.denominator) === layer.plannedFrame);
}

/**
 * The two lanes' gains at output frame k of the overlap (execution design §13.5 preview row): the first clip 1 − p, the second
 * p, with p the shared transition progress the export mixes with.
 * @param window - The overlap window.
 * @param window.startFrame - Its first output frame.
 * @param window.frameCount - Its output frames.
 * @param frame - The output frame k.
 * @returns The gains.
 * @throws {never} Never.
 */
export function transitionLaneGains(window: { startFrame: number; frameCount: number }, frame: number): { front: number; back: number } {
  const p = transitionProgress(window, frame);
  return { front: 1 - p, back: p };
}

/** The in-memory Timeline the Dialog's tracks and preview share, and its frame plan. */
export interface TransitionTimeline { document: TimelineDocumentV1; timeline: VideoFrameTimeline }

/** The track of each clip position, the first on top. */
export const TRANSITION_TRACK_IDS = ['transition-clip-1', 'transition-clip-2'] as const;

/**
 * The two clips as an in-memory two-track Timeline document (restore DD transitions web row "gap: in-memory document"): the
 * output grid is the first clip's; each clip's source is measured in its own grid, so its in-point is its grid in-frame and
 * the Timeline maps output frames to source time exactly as the export does; each lasts the output frames that cover it,
 * and the overlap is the transition window.
 * @param clips - The ordered clips.
 * @param inputs - The draft's inputs.
 * @param grids - Each input's selected version grid.
 * @param displays - Each input's display size.
 * @param names - Each input's name on screen.
 * @param format - The composition frame.
 * @returns The document and its plan, or null while a grid is unknown or the clips cannot be planned.
 * @throws {never} Never.
 */
export function transitionTimelineDocument(clips: readonly VideoToolTimelineClip[], inputs: readonly VideoToolInput[], grids: ReadonlyMap<string, VideoPlanGrid>,
  displays: ReadonlyMap<string, { width: number; height: number }>, names: ReadonlyMap<string, string>, format: VideoTimelineFormat): TransitionTimeline | null {
  if (clips.length !== 2 || clips.some((clip) => !grids.has(clip.inputId))) return null;
  let timeline: VideoFrameTimeline;
  try {
    timeline = planVideoTimeline(clips, Object.fromEntries(clips.map((clip) => [clip.inputId, grids.get(clip.inputId)!.fps])));
  } catch {
    return null;
  }
  const document: TimelineDocumentV1 = {
    schemaVersion: 3, settings: { width: format.width, height: format.height, fps: { num: timeline.fps.numerator, den: timeline.fps.denominator } },
    tracks: { [TRANSITION_TRACK_IDS[0]]: { id: TRANSITION_TRACK_IDS[0], order: 1 }, [TRANSITION_TRACK_IDS[1]]: { id: TRANSITION_TRACK_IDS[1], order: 0 } },
    clips: {}, sources: {},
  };
  timeline.clips.forEach((planned, at) => {
    const grid = grids.get(planned.inputId)!;
    const input = inputs.find((item) => item.inputId === planned.inputId);
    const display = displays.get(planned.inputId);
    const source: TimelineVideoSource = {
      id: planned.inputId, kind: 'video', url: input?.url ?? '', coverUrl: input?.cover ?? null, name: names.get(planned.inputId) || '-', mimeType: input?.mediaInfo?.mimeType ?? 'video/mp4',
      width: display?.width ?? null, height: display?.height ?? null, timebase: { num: grid.fps.numerator, den: grid.fps.denominator }, extentFrames: Math.max(1, grid.frameCount),
      durationSeconds: String(grid.frameCount * grid.fps.denominator / grid.fps.numerator), durationOrigin: 'registered',
    };
    const clip: TimelineVideoClip = {
      id: planned.clipId, trackId: TRANSITION_TRACK_IDS[at]!, kind: 'video', sourceId: planned.inputId, startFrame: planned.startFrame, sourceInFrame: planned.inFrame,
      durationFrames: planned.frameCount, rate: { num: 1, den: 1 }, gain: 1, mute: false, transform: { frameX: 0, frameY: 0, scaleX: 1, scaleY: 1, rotation: 0 },
    };
    document.sources[source.id] = source;
    document.clips[clip.id] = clip;
  });
  return { document, timeline };
}

/** Where the preview's transport is driven from outside: the Dialog's ruler seeks through it. */
export type VideoTimelineSeek = React.MutableRefObject<((frame: number) => void) | null>;

export interface VideoTimelinePreviewProps {
  projectId: string;
  value: TransitionTimeline;
  /** Each clip's grid rate, by input id. */
  rates: ReadonlyMap<string, FrameRate>;
  format: VideoTimelineFormat;
  frame: number;
  onFrame: (frame: number) => void;
  seekRef: VideoTimelineSeek;
  /** Where the transport is drawn: the Dialog's row above the tracks. */
  transport?: HTMLElement | null;
}

const RENDERERS = { fade, wipeLeft, wipeRight } as const;

/**
 * A texture the GL layer uploads one fitted clip picture into.
 * @param gl - The context.
 * @param format - The composition frame.
 * @returns The texture and its upload.
 * @throws {Error} When the texture cannot be allocated.
 */
function fittedTexture(gl: WebGLRenderingContext, format: VideoTimelineFormat): GLTextureLike & { upload: (source: CanvasImageSource, width: number, height: number) => void; dispose: () => void } {
  const fitted = document.createElement('canvas');
  fitted.width = format.width; fitted.height = format.height;
  const context = fitted.getContext('2d');
  const texture = gl.createTexture();
  if (texture === null || context === null) throw new Error('Transition texture allocation failed');
  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  return {
    shape: [format.width, format.height],
    /**
     * Binds the texture.
     * @param unit - The texture unit.
     * @returns The unit.
     * @throws {never} Never.
     */
    bind(unit: number): number { gl.activeTexture(gl.TEXTURE0 + unit); gl.bindTexture(gl.TEXTURE_2D, texture); return unit; },
    /**
     * Draws a clip picture into the output frame at the export's fit rectangle, black around it unless transparent, and uploads it.
     * @param source - The clip's picture.
     * @param width - Its display width.
     * @param height - Its display height.
     * @throws {DOMException} When the picture cannot be read.
     */
    upload(source: CanvasImageSource, width: number, height: number): void {
      const rect = transitionFitRect({ width, height }, format);
      if (format.transparent) context.clearRect(0, 0, format.width, format.height);
      else { context.fillStyle = '#000'; context.fillRect(0, 0, format.width, format.height); }
      context.drawImage(source, rect.x, rect.y, rect.width, rect.height);
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, fitted);
    },
    /**
     * Releases the texture and its canvas.
     * @throws {never} Never.
     */
    dispose(): void { gl.deleteTexture(texture); fitted.width = 0; fitted.height = 0; },
  };
}

/**
 * The picture a lane shows: its video element, or the canvas its selected-version renderer draws into. A lane container
 * yields the unpacked canvas of an alpha-packed renderer when there is one, otherwise the video a native renderer put
 * there. Exported for the preview's draw loop.
 * @param surface - The lane's surface.
 * @returns The drawable picture, or null.
 * @throws {never} Never.
 */
export function pictureOf(surface: HTMLElement | undefined): HTMLVideoElement | HTMLCanvasElement | null {
  if (surface === undefined) return null;
  if (surface instanceof HTMLVideoElement || surface instanceof HTMLCanvasElement) return surface;
  return surface.querySelector('canvas') ?? surface.querySelector('video');
}

/**
 * Plays the two clips on the Timeline engine and composites the overlap with the export's shaders.
 * @param props - The timeline, its rates and frame, and the composition frame.
 * @returns The preview frame, with its transport drawn in the Dialog's row.
 * @throws {never} Playback and graphics failures show Retry.
 */
export function VideoTimelinePreview(props: VideoTimelinePreviewProps): React.JSX.Element {
  const t = useTranslation();
  const { projectId, value, rates, format, frame, onFrame, seekRef } = props;
  const { document: base, timeline } = value;
  const overlap = timeline.window;
  const urls = React.useMemo(() => [...new Set(Object.values(base.sources).map((source) => source.url))], [base.sources]);
  const { presentations } = useTimelinePresentations(projectId, urls);
  const layersSpec = Object.values(base.clips).flatMap((clip): TimelineMediaLayer[] => {
    const source = clip.kind === 'video' ? base.sources[clip.sourceId] : undefined;
    if (source?.kind !== 'video') return [];
    const presented = presentations.get(source.url);
    const presentation = presented?.source ?? null;
    const waiting = presented?.selected === true && presentation === null;
    return [{ clipId: clip.id, kind: 'video', fileUrl: waiting ? null : source.url, presentation, coverUrl: source.coverUrl, ...(waiting && presented.failure !== null ? { failed: true } : {}) }];
  });
  const layerSignature = JSON.stringify(layersSpec);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- the layers change only when their signature does.
  const videoLayers = React.useMemo(() => layersSpec, [layerSignature]);
  // Inside the overlap the lanes' gains follow the transition progress, frame by frame (§13.5 preview row).
  const gains = overlap !== null && frame >= overlap.startFrame && frame < overlap.startFrame + overlap.frameCount ? transitionLaneGains(overlap, frame) : null;
  const front = gains?.front; const back = gains?.back;
  const playDocument = React.useMemo((): TimelineDocumentV1 => {
    if (front === undefined || back === undefined) return base;
    const [first, second] = timeline.clips;
    return { ...base, clips: { ...base.clips, [first!.clipId]: { ...base.clips[first!.clipId]!, gain: front }, [second!.clipId]: { ...base.clips[second!.clipId]!, gain: back } } };
  }, [base, timeline.clips, front, back]);
  const playback = useTimelinePlayback({ document: playDocument, frame, onFrame, videoLayers, enabled: true });
  const { seek, toggle, retryVideo, videoSurface, videoElement, videoStates } = playback;
  React.useEffect(() => { seekRef.current = seek; return () => { seekRef.current = null; }; }, [seekRef, seek]);
  const playing = playback.intent === 'play';
  const failedIds = [...videoStates].flatMap(([clipId, state]) => state === 'failed' ? [clipId] : []);
  const [glFailed, setGlFailed] = React.useState(false);
  const [glEpoch, setGlEpoch] = React.useState(0);
  const host = React.useRef<HTMLDivElement>(null);
  const canvas = React.useRef<HTMLCanvasElement>(null);
  const inWindow = gains !== null;
  // Each lane sits in the frame at the export's fit rectangle; a clip shows only on its own frames, and inside the overlap
  // the GL layer shows the composite instead.
  React.useLayoutEffect(() => {
    const frameHost = host.current;
    if (frameHost === null) return;
    for (const planned of timeline.clips) {
      const surface = videoSurface(planned.clipId);
      if (surface === undefined) continue;
      if (surface.parentElement !== frameHost) frameHost.append(surface);
      const source = base.sources[planned.inputId];
      const size = source?.kind === 'video' && source.width !== null && source.height !== null ? { width: source.width, height: source.height } : format;
      const rect = transitionFitRect(size, format);
      const shown = !inWindow && frame >= planned.startFrame && frame < planned.startFrame + planned.frameCount;
      Object.assign(surface.style, {
        position: 'absolute', left: `${rect.x / format.width * 100}%`, top: `${rect.y / format.height * 100}%`, width: `${rect.width / format.width * 100}%`,
        height: `${rect.height / format.height * 100}%`, objectFit: 'fill', pointerEvents: 'none', visibility: shown ? '' : 'hidden',
      });
    }
  });
  // Read through a ref so the drawing loop runs per GL lifetime, not per frame.
  const latest = React.useRef({ timeline, rates, frame, playing, base, videoSurface, videoElement });
  latest.current = { timeline, rates, frame, playing, base, videoSurface, videoElement };
  React.useEffect(() => {
    const surface = canvas.current;
    if (surface === null) return undefined;
    const gl = surface.getContext('webgl', { alpha: true, preserveDrawingBuffer: true });
    if (gl === null) { setGlFailed(true); return undefined; }
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
    // The colour under a transparent pixel has no part in a blend (inner#1615); render.mjs uploads the same way.
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
    // gl-transition draws three vertices from the ARRAY_BUFFER bound when it is created; bind the covering triangle first (render.mjs does the same).
    const triangle = gl.createBuffer();
    if (triangle === null) { setGlFailed(true); return undefined; }
    gl.bindBuffer(gl.ARRAY_BUFFER, triangle);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, -1, 4, 4, -1]), gl.STATIC_DRAW);
    let textures: ReturnType<typeof fittedTexture>[] = [];
    let renderers: Map<string, ReturnType<typeof createTransition>>;
    try {
      textures = [fittedTexture(gl, format), fittedTexture(gl, format)];
      renderers = new Map(Object.entries(RENDERERS).map(([kind, glsl]) => [kind, createTransition(gl, { glsl, paramsTypes: {}, defaultParams: {} }, { resizeMode: 'stretch' })]));
    } catch (err) {
      reportMiniToolFailure(err, 'video.transitions', 'preview');
      for (const texture of textures) texture.dispose();
      gl.deleteBuffer(triangle);
      setGlFailed(true);
      return undefined;
    }
    // Each lane's last presented media time, from its renderer's video frame callback (frames-split line 240).
    const presentedTimes = new Map<string, number>();
    const watched = new WeakSet<HTMLVideoElement>();
    let raf = 0;
    /**
     * Follows one lane's presented frames.
     * @param clipId - The lane's clip.
     * @param element - Its element.
     * @throws {never} Never.
     */
    function watch(clipId: string, element: HTMLVideoElement): void {
      if (watched.has(element) || typeof element.requestVideoFrameCallback !== 'function') return;
      watched.add(element);
      /**
       * Records a presented frame and waits for the next.
       * @param _now - The callback time.
       * @param metadata - The presented frame.
       * @throws {never} Never.
       */
      const next = (_now: number, metadata: VideoFrameCallbackMetadata): void => { presentedTimes.set(clipId, metadata.mediaTime); element.requestVideoFrameCallback(next); };
      element.requestVideoFrameCallback(next);
    }
    /**
     * Draws the composite at the current output frame while the clips overlap.
     * @throws {never} Graphics failures show Retry.
     */
    function draw(): void {
      raf = requestAnimationFrame(draw);
      const state = latest.current;
      const shown = state.timeline.window;
      const [first, second] = state.timeline.clips;
      if (shown === null || first === undefined || second === undefined) return;
      for (const planned of [first, second]) { const element = state.videoElement(planned.clipId); if (element !== undefined) watch(planned.clipId, element); }
      if (state.frame < shown.startFrame || state.frame >= shown.startFrame + shown.frameCount) return;
      const outputFps = state.timeline.fps;
      // Paused or scrubbing, the frame is drawn only once both layers present the frame the plan puts there.
      const layers = [first, second].map((planned): PresentedLayerFrame => {
        const fps = state.rates.get(planned.inputId) ?? outputFps;
        return { mediaTime: presentedTimes.get(planned.clipId) ?? null, fps, plannedFrame: clipFrameOnOutput({ startFrame: planned.startFrame, inFrame: planned.inFrame, fps }, state.frame, outputFps) };
      });
      if (!state.playing && !layersShowPlannedFrames(layers)) return;
      const pictures = [first, second].map((planned) => pictureOf(state.videoSurface(planned.clipId)));
      if (pictures.some((picture) => picture === null)) return;
      try {
        [first, second].forEach((planned, at) => {
          const picture = pictures[at]!;
          const source = state.base.sources[planned.inputId];
          const width = source?.kind === 'video' && source.width !== null ? source.width : picture instanceof HTMLVideoElement ? picture.videoWidth : picture.width;
          const height = source?.kind === 'video' && source.height !== null ? source.height : picture instanceof HTMLVideoElement ? picture.videoHeight : picture.height;
          if (width > 0 && height > 0) textures[at]!.upload(picture, width, height);
        });
        gl!.viewport(0, 0, surface!.width, surface!.height);
        renderers.get(shown.kind)!.draw(transitionProgress(shown, state.frame), textures[0]!, textures[1]!, surface!.width, surface!.height, {});
      } catch (err) {
        reportMiniToolFailure(err, 'video.transitions', 'preview');
        cancelAnimationFrame(raf);
        setGlFailed(true);
      }
    }
    raf = requestAnimationFrame(draw);
    return () => {
      cancelAnimationFrame(raf);
      for (const renderer of renderers.values()) renderer.dispose();
      for (const texture of textures) texture.dispose();
      gl.deleteBuffer(triangle);
    };
  }, [format, glEpoch]);
  const retry = React.useCallback((): void => {
    for (const clipId of failedIds) retryVideo(clipId);
    setGlFailed(false);
    setGlEpoch((value) => value + 1);
  }, [failedIds, retryVideo]);
  const fps = timeline.fps.numerator / timeline.fps.denominator;
  const end = Math.max(0, timeline.frameCount - 1);
  // The output's ratio inside the room the preview has, in whole pixels so the lanes and the GL canvas share its edges.
  const [area, setArea] = React.useState<HTMLDivElement | null>(null);
  const room = useBoxSize(area);
  const stage = React.useMemo((): React.CSSProperties => {
    const fit = timelinePreviewFit(room ?? { width: 0, height: 0 }, format);
    return { width: Math.round(fit.width), height: Math.round(fit.height), ...(format.transparent ? checkerboardStyle(1, { x: 0, y: 0 }) : {}) };
  }, [room, format]);
  return <div ref={setArea} className='flex min-h-0 min-w-0 items-center justify-center'>
    <div className='relative shrink-0 overflow-hidden rounded-content-sm bg-black' style={stage}>
      <div ref={host} className='absolute inset-0' />
      <canvas ref={canvas} width={format.width} height={format.height} data-testid='video-timeline-gl' className='absolute inset-0 size-full' style={{ visibility: inWindow ? 'visible' : 'hidden' }} />
      {failedIds.length > 0 || glFailed ? <div className='absolute inset-0 flex flex-col items-center justify-center gap-2 bg-background/80 text-xs'>
        <span>{t('canvas.miniTool.videoUI.previewUnavailable')}</span>
        <Button variant='outline' size='compact' icon={<RefreshCw className='size-3.5' />} onClick={retry}>{t('canvas.task.action.retry')}</Button>
      </div> : null}
    </div>
    {props.transport ? createPortal(<>
      <Button variant='ghost' size='compact' className='w-[var(--btn-compact)] px-0' aria-label={t('canvas.miniTool.videoUI.rewind')} onClick={() => seek(0)} icon={<RotateCcw className='size-3.5' />} />
      <Button variant='outline' size='compact' icon={playing ? <Pause className='size-3.5' /> : <Play className='size-3.5' />} onClick={() => { if (!playing && frame >= end) seek(0); toggle(); }}>{t(playing ? 'canvas.miniTool.videoUI.pause' : 'canvas.miniTool.videoUI.preview')}</Button>
      <span className='text-xs tabular-nums text-muted-foreground'><bdi>{formatDecimal(frame / fps, 2, 2)} / {secondsText(formatDecimal(timeline.frameCount / fps, 2, 2))}</bdi></span>
    </>, props.transport) : null}
  </div>;
}
