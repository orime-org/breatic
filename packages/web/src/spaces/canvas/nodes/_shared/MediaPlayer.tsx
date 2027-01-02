// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import * as React from 'react';
import type { VideoPresentationSourceBinding } from '@breatic/shared';
import { DirectionRegion, useInterfaceDirection } from '@web/components/DirectionRegion';
import { presentedSizeOf, runtimeSourceKeyOf, type VideoPresentationSource, type MediaSurfaceSnapshot, type PresentedMediaFrame, type MediaSurfaceBinding, type MediaElementState } from '@web/spaces/canvas/video-presentation/types';
import { Camera, Play, Pause } from 'lucide-react';

import { VideoPresentationSurface } from '@web/spaces/canvas/video-presentation/VideoPresentationSurface';
import { CONTEXT_LOST_ERROR, type MediaSurfaceLeaving } from '@web/spaces/canvas/video-presentation/use-media-surface';
import { readElementState } from '@web/spaces/canvas/video-presentation/create-video-renderer';
import { bindVideoDisplay } from '@web/spaces/canvas/video-presentation/video-display-geometry';
import { VideoPreparationNotice, type VideoPreparationState } from '@web/spaces/canvas/video-presentation/VideoPreparationNotice';
import { useTranslation } from '@web/i18n/use-translation';
import { Button } from '@web/components/ui/button';
import { Skeleton } from '@web/components/ui/skeleton';
import { Slider } from '@web/components/ui/slider';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@web/components/ui/dropdown-menu';
import { useFollowCanvasViewport } from '@web/spaces/canvas/generate/use-follow-canvas-viewport';
import { usePreviewSrc, usePreviewWidth } from '@web/lib/preview-src';
import { cn } from '@web/lib/utils';
import { formatSeconds } from '@web/spaces/canvas/lib/duration';
import type { NodeResolution } from '@web/spaces/canvas/nodes/_shared/NodeResolutionBadge';
import { useMediaPlayer, writePlayerState } from '@web/spaces/canvas/nodes/_shared/use-media-player';
import { Waveform } from '@web/spaces/canvas/nodes/_shared/Waveform';
import { MediaVolumeControl } from '@web/spaces/canvas/nodes/_shared/MediaVolumeControl';
import { MediaControlsPortal, useSeekPointer, type VideoControlsTarget } from '@web/spaces/canvas/nodes/_shared/media-video-controls';

/** What a player lets its owner do from outside (inner#1844). */
export interface MediaPlayerHandle {
  /** Where the player stands now. */
  read: () => MediaElementState;
  /** Play it; a player resting after the page pool released it wakes. */
  play: () => void;
  /** Pause it. */
  pause: () => void;
  /** Move it to a time, leaving it paused or playing as it is. */
  seek: (seconds: number) => void;
  /** Set its volume, 0..1. */
  setVolume: (volume: number) => void;
  /** Move it to a time and set its sound, leaving it paused or playing as it is. */
  apply: (state: MediaElementState) => void;
}

/** What a player pushes to a host that draws its own controls (inner#2222 design 4.1.1). */
export interface MediaPlaybackState extends MediaElementState {
  /** Seconds; 0 while unknown. */
  duration: number;
  /** The element playing now and the presented time read at call time; `element` is null while there is none. */
  clock: { element: HTMLMediaElement | null; read: () => number };
}

/** Actual resource notice plus an independently React-owned overlay host. */
export interface MediaPlayerVideoSnapshot extends MediaSurfaceSnapshot { overlayTarget?: HTMLElement | null; sourceBinding?: VideoPresentationSourceBinding }

export interface MediaPlayerProps {
  /** The handle a full-screen view reads and writes the player through. */
  ref?: React.Ref<MediaPlayerHandle>;
  /** Where to start: a full-screen view goes on from its source player. */
  start?: MediaElementState;
  /**
   * The selected version to play; null while there is none, when the original plays for display only (frames-split §7.8
   * detached × Attach) and a publish swaps to the version keeping time and play or pause (§7.9 T).
   */
  videoSource?: VideoPresentationSource | null;
  /** The candidate's state while nothing is selected, shown over the original (§7.9 last paragraph). */
  preparation?: VideoPreparationState;
  /** Whether this resource is currently displayed. */
  active?: boolean;
  /**
   * Nothing outside the player uses its frames: a transparent version with a cover shows the cover and holds no WebGL
   * renderer until the user reaches the player. Any player the page pool releases rests the same way, whether or not this
   * is set.
   */
  restsOnCover?: boolean;
  /** Actual source transport lifecycle, never persisted in node data. */
  onVideoBinding?: (snapshot: MediaPlayerVideoSnapshot) => void;
  /** Synchronous actual-frame consumer. */
  onPresentedFrame?: (frame: PresentedMediaFrame) => void;
  /** Pushed on every change of where the player stands, and again whenever the element under it changes. */
  onPlayback?: (state: MediaPlaybackState) => void;
  /** Existing tool overlays sharing the displayed canonical box. */
  children?: React.ReactNode;
  /** Which media kind to render. */
  modality: 'audio' | 'video';
  /** Media source URL (the permanent public `adapter.publicUrl` value). */
  src: string;
  /** Poster image (video only). */
  poster?: string;
  /** Show the poster's original, not its preview: the canvas has zoomed this node past it. */
  fullPoster?: boolean;
  /**
   * The video's own size, when the node knows it (inner#1320). The box is
   * reserved from it before anything loads, and the skeleton covers it until
   * the poster or the first frame arrives.
   */
  size?: { width: number; height: number };
  /**
   * The running time the ledger measured when this file was stored, if any.
   * It is on the node before the media is fetched, so the scrubber reads the
   * real time straight away instead of "0:00" until enough has decoded.
   */
  duration?: number;
  /**
   * `'full'` (default) — the player with volume.
   * `'preview'` (#1622) — the hover-preview player: play + seek only, no
   * volume popover. The volume is a portaled Popover, a DOM sibling of the
   * card, so moving to it would leave the HoverCard.
   */
  variant?: 'full' | 'preview';
  /**
   * Reports the video's intrinsic pixel size once metadata loads (video only —
   * audio has no pixel dimensions and never fires this). Lets the node render a
   * resolution badge without a data-model field.
   */
  onDimensions?: (resolution: NodeResolution) => void;
  /**
   * Slide the control bar away and take it out of reach (video only —
   * #1987 A5). Set while a crop tool's box or the erase selection is on the
   * node (`hidesVideoControls`): the bar would only cover the bottom of the
   * picture being framed or marked; the erase panel carries its own playback strip.
   *
   * The bar stays mounted — `inert` rather than unmounting, so the slide-out
   * has an element to animate while keyboard, screen readers and the pointer
   * all lose it.
   */
  controlsHidden?: boolean;
  /**
   * Keep the control bar slid away until the pointer is on the picture (video only, inner#1615). Set while the adjust is
   * open on the node: its sliders are judged on the whole picture. A drag that began on the bar and an open menu keep it.
   */
  controlsOnHover?: boolean;
  /** Optional document-owned physical control surface. */
  videoControls?: VideoControlsTarget;
  /**
   * Opens Extract frames on this video in the chosen mode (tools design §4 camera menu); with it the full video player shows
   * a camera menu at the end of its control bar.
   */
  onPickFrame?: (mode: FrameMode) => void;
}

/** The control bar slid away, and back for the pointer on the picture, a drag that began on the bar and an open menu. */
const HOVER_CONTROLS = 'invisible translate-y-full group-hover/player:visible group-hover/player:translate-y-0 group-active/player:visible group-active/player:translate-y-0 has-aria-expanded:visible has-aria-expanded:translate-y-0';

/** The frames the camera menu offers. */
export type FrameMode = 'first' | 'last' | 'current';
const FRAME_MODES: readonly FrameMode[] = ['first', 'last', 'current'];

/**
 * The camera menu at the end of the video control bar: First, Last and Current frame.
 * @param props - The button classes and the pick handler.
 * @param props.className - The control bar's button classes.
 * @param props.onPickFrame - Reports the chosen frame.
 * @returns The menu.
 * @throws {never} Never.
 */
function FrameCaptureMenu(props: { className: string; onPickFrame: (mode: FrameMode) => void }): React.JSX.Element {
  const t = useTranslation();
  const [open, setOpen] = React.useState(false);
  useFollowCanvasViewport(open);
  // The menu's words read as the interface does; its right edge stays on the button's, as the row itself never turns.
  const direction = useInterfaceDirection();
  return <DropdownMenu dir={direction} open={open} onOpenChange={setOpen}>
    <DropdownMenuTrigger asChild>
      <Button type='button' variant={null} size={null} aria-label={t('canvas.miniTool.video.extract-frames.label')} data-testid='frame-capture-menu'
        className={props.className}>
        <Camera className='h-4 w-4' />
      </Button>
    </DropdownMenuTrigger>
    <DropdownMenuContent align={direction === 'rtl' ? 'start' : 'end'} side='top' sideOffset={8} avoidCollisions={false} className='nodrag'>
      {FRAME_MODES.map((mode) => <DropdownMenuItem key={mode} onSelect={() => props.onPickFrame(mode)}>{t(`canvas.miniTool.videoUI.${mode}`)}</DropdownMenuItem>)}
    </DropdownMenuContent>
  </DropdownMenu>;
}

/**
 * The control bar's buttons, at the shared inline-button size.
 *
 * Written as the token rather than the 28px it currently resolves to: these
 * are the same kind of button as the ones in the chrome, and a size stated as
 * a number is one the next change to that scale leaves behind.
 */
const BUTTON_SIZE = 'h-[var(--btn-inline)] w-[var(--btn-inline)]';

/** Where a player stood when another took over its file, waiting to be handed to the next element bound for it. */
type Handoff = { src: string } & MediaElementState;

/** Where the off-screen load of an original cover stands. */
type CoverOutcome = 'loading' | 'loaded' | 'failed';

/**
 * Loads an original cover off-screen and reports how it went.
 * @param url - The original cover's address, or nothing when none is wanted.
 * @returns 'loaded' when there is nothing to load.
 */
function useOriginalCover(url: string | undefined): CoverOutcome {
  const [settled, setSettled] = React.useState<{ url: string; outcome: CoverOutcome } | null>(null);
  React.useEffect(() => {
    if (url === undefined) return undefined;
    const image = new Image();
    image.onload = (): void => setSettled({ url, outcome: 'loaded' });
    image.onerror = (): void => setSettled({ url, outcome: 'failed' });
    image.src = url;
    return () => {
      image.onload = null;
      image.onerror = null;
    };
  }, [url]);
  if (url === undefined) return 'loaded';
  return settled?.url === url ? settled.outcome : 'loading';
}

/**
 * Unified canvas media player built on a native `<audio>`/`<video>` element +
 * {@link useMediaPlayer}. Sliders are div-based {@link Slider} (Radix) so they
 * render identically across browsers; volume lives in a click-popover vertical
 * slider so it never eats the control-bar width. Video controls overlay the
 * picture bottom (the video fills the node); audio controls sit below the
 * {@link Waveform}, which draws the audio's own shape from its peaks file. Every
 * interactive control carries `nodrag` so ReactFlow does not hijack drags,
 * and the sliders carry `nokey` so arrow keys move the playhead or volume
 * rather than the node.
 * Zero third-party player dependency.
 * @param root0 - Component props.
 * @param root0.ref - The handle a full-screen view reads and writes the player through.
 * @param root0.start - Where to start.
 * @param root0.videoSource - The selected version; null plays the original for display only.
 * @param root0.preparation - The candidate's state while nothing is selected.
 * @param root0.active - Whether this resource is displayed.
 * @param root0.restsOnCover - Whether a transparent version may start at rest on its cover while unused.
 * @param root0.onVideoBinding - Actual resource and independent overlay target.
 * @param root0.onPresentedFrame - Synchronous canonical frame consumer.
 * @param root0.onPlayback - Told where the player stands whenever that or the element under it changes.
 * @param root0.children - Tool overlays in the same canonical display box.
 * @param root0.modality - `'audio'` or `'video'`.
 * @param root0.src - Media source URL.
 * @param root0.poster - Poster image (video only).
 * @param root0.fullPoster - Show the poster's original, not its preview.
 * @param root0.size - The video's own size, which reserves the box.
 * @param root0.duration - The running time the ledger measured, if any.
 * @param root0.variant - `'full'` (default) or `'preview'` (hover preview: no volume).
 * @param root0.onDimensions - Reports the video's intrinsic pixel size on metadata load (video only).
 * @param root0.controlsHidden - Slide the control bar out and make it unreachable (video only, #1987).
 * @param root0.controlsOnHover - Slide the control bar in only for the pointer (video only, inner#1615).
 * @param root0.videoControls - The document-owned control destination and interaction callbacks.
 * @param root0.onPickFrame - Opens Extract frames in the chosen mode; shows the camera menu on the full player.
 * @returns The media player element.
 */
export function MediaPlayer({
  ref: handleRef,
  start,
  modality,
  src,
  videoSource,
  preparation,
  active = true,
  restsOnCover = false,
  onVideoBinding,
  onPresentedFrame,
  onPlayback,
  children,
  poster,
  fullPoster = false,
  size,
  duration,
  onDimensions,
  variant = 'full',
  controlsHidden = false,
  controlsOnHover = false,
  videoControls,
  onPickFrame,
}: MediaPlayerProps): React.JSX.Element {
  const ref = React.useRef<HTMLMediaElement>(null);

  const isVideo = modality === 'video';
  const ownsVideo = isVideo && videoSource != null;
  const key = videoSource ? runtimeSourceKeyOf(videoSource) : JSON.stringify([src, null]);
  const wanted = React.useRef({ key, active, src });
  wanted.current = { key, active, src };
  const consumers = React.useRef({ onVideoBinding, onPresentedFrame, onDimensions, onPlayback });
  consumers.current = { onVideoBinding, onPresentedFrame, onDimensions, onPlayback };
  // The host the erase selection is drawn into over the canonical display (inner#2048).
  const overlayHost = React.useRef<HTMLDivElement>(null);
  // Where the opening player stood (full screen over a node) reaches the first presented element the same way.
  const handoff = React.useRef<Handoff | null>(isVideo && start !== undefined ? { src, ...start } : null);
  // A file change empties the place before any element of the new file can enter (design 4.1.1 handoff table).
  React.useLayoutEffect(() => {
    if (handoff.current !== null && handoff.current.src !== src) handoff.current = null;
  }, [src]);
  // The sound is the player's, kept across elements and files; a file change drops only the place.
  const sound = React.useRef({ volume: start?.volume ?? 1, muted: start?.muted ?? false });
  const [held, setHeld] = React.useState(0);
  /**
   * The one writer of the place waiting for the next element of this file (design 4.1.1, 9.5).
   * @param fields - What is known now: a leaving element's state, or what a command set.
   * @throws {never} Never.
   */
  const hold = React.useCallback((fields: Partial<MediaElementState>): void => {
    if (fields.volume !== undefined) sound.current = { ...sound.current, volume: fields.volume };
    if (fields.muted !== undefined) sound.current = { ...sound.current, muted: fields.muted };
    handoff.current = { time: 0, playing: false, ...sound.current, ...handoff.current, ...fields, src: wanted.current.src };
    setHeld((count) => count + 1);
  }, []);
  /**
   * The one place an element entering takes the waiting place: sound always, then time and play when one waits.
   * @param element - The element entering.
   * @param seek - How to move it.
   * @param play - How to play it.
   * @throws {never} Never.
   */
  const enter = React.useCallback((element: HTMLMediaElement, seek: (seconds: number) => void, play: () => Promise<void> | undefined): void => {
    const carried = handoff.current;
    const settings = carried ?? sound.current;
    element.volume = settings.volume;
    element.muted = settings.muted;
    if (carried === null) return;
    handoff.current = null;
    sound.current = { volume: carried.volume, muted: carried.muted };
    seek(carried.time);
    if (carried.playing) void Promise.resolve(play()).catch(() => undefined);
    setHeld((count) => count + 1);
  }, []);
  const adapted = React.useRef<{ original: MediaSurfaceBinding; binding: MediaSurfaceBinding } | null>(null);
  // The presented binding bound now, read when used: a leave clears it before the surface's notice renders again.
  const bound = React.useCallback((): MediaSurfaceBinding | null => adapted.current?.binding ?? null, []);
  const [notice, setNotice] = React.useState<{ key: string; value: MediaSurfaceSnapshot } | null>(null);
  /**
   * Adapts only the current actual owner and preserves the node's native sound settings.
   * @param value - Current effect-owned presentation state.
   * @throws {never} Never.
   */
  const acceptBinding = React.useCallback((value: MediaSurfaceSnapshot): void => {
    // A notice that an old source let go still reaches consumers, who would otherwise keep driving its dead binding.
    if (wanted.current.key !== key && value.binding !== null) return;
    if (value.binding !== null && (!wanted.current.active || value.binding.sourceKey !== key)) return;
    let binding: MediaSurfaceBinding | null = null;
    if (value.binding !== null) {
      const original = value.binding;
      const entering = adapted.current?.original !== original;
      bindVideoDisplay(original.surface, original.element, src);
      original.surface.setAttribute('data-testid', 'media-element');
      if (adapted.current?.original !== original) {
        const owned: MediaSurfaceBinding = {
          ...original,
          seek: (time) => {
            if (adapted.current?.original !== original || wanted.current.key !== key) return;
            original.seek(time);
            consumers.current.onVideoBinding?.({ status: 'ready', binding: owned, error: null, overlayTarget: overlayHost.current });
          },
        };
        adapted.current = { original, binding: owned };
      }
      binding = adapted.current.binding;
      // A publish over the original for display keeps where the user was, whether they were playing and the sound (§7.9 T).
      if (entering) enter(original.element, original.seek, original.play);
      consumers.current.onDimensions?.({ width: original.original.width, height: original.original.height });
    } else adapted.current = null;
    const next = { ...value, binding };
    setNotice((before) => before?.key === key && before.value.status === next.status && before.value.binding === next.binding && before.value.error === next.error ? before : { key, value: next });
    consumers.current.onVideoBinding?.({ ...next, overlayTarget: overlayHost.current });
  }, [key, src, enter]);
  /**
   * Delivers just-drawn pixels before the renderer's buffer can clear.
   * @param frame - Actual current source and seek frame.
   * @throws {never} Consumers own pixel-read failures.
   */
  const acceptFrame = React.useCallback((frame: PresentedMediaFrame): void => {
    if (!wanted.current.active || frame.sourceKey !== wanted.current.key) return;
    consumers.current.onPresentedFrame?.(frame);
    // A paused element's new frame is news only a push carries (a seek landing); a playing one is followed through the clock.
    if (adapted.current?.original.element.paused) setHeld((count) => count + 1);
  }, []);
  /**
   * Lets a bound element go and keeps where it stood (design 4.1.1): only for this file, and playing only when the same
   * file's picture is replaced or lost; an eviction or a failure stops it. Where the next element lands decides the
   * rest, in the effect that stops a place that may not play.
   * @param leaving - The element as it stood.
   * @throws {never} Never.
   */
  const acceptLeave = React.useCallback((leaving: MediaSurfaceLeaving): void => {
    adapted.current = null;
    if (leaving.canonicalURL !== wanted.current.src) return;
    const keeps = leaving.cause === 'lost' || leaving.cause === 'released';
    hold({ time: leaving.time, playing: keeps && leaving.playing, volume: leaving.volume, muted: leaving.muted });
  }, [hold]);
  const snapshot = notice?.key === key && active ? notice.value : null;
  const binding = snapshot?.binding ?? null;
  const p = useMediaPlayer(ref, duration, start, ownsVideo ? binding : undefined);
  // A native element mounted with this player takes `start` in the commit of the click that opened it (Safari needs play
  // there, useMediaPlayer); a presented mount takes it through enter().
  const startHandoff = React.useRef(ownsVideo ? null : handoff.current);
  // Whether the original played the last time it was shown; read once it has gone, after its transport paused it.
  const originalPlaying = React.useRef(false);
  if (isVideo && videoSource === null) originalPlaying.current = p.playing;
  // Chromium keeps at most 16 live WebGL contexts per page, so an unused transparent node shows its cover instead of one,
  // and a player whose renderer the page pool releases rests (on its cover, or the loading placeholder) until the user
  // reaches it: restarting at once would release the next one, and a page of them would release each other forever.
  const restsAtFirst = restsOnCover && videoSource?.presentation.playback.kind === 'alpha-packed' && poster !== undefined;
  const [wake, setWake] = React.useState<{ key: string; awake: boolean } | null>(null);
  const awake = wake?.key === key ? wake.awake : !restsAtFirst;
  const reach = React.useCallback((): void => setWake({ key, awake: true }), [key]);
  const rest = React.useCallback((): void => setWake({ key, awake: false }), [key]);
  // A renderer that failed for good, not one whose context went and may come back (design 4.1.1 lost row).
  const failed = snapshot?.status === 'failed' && snapshot.error !== CONTEXT_LOST_ERROR;
  // The element playing now, read when used (the original's is mounted by then): the presented version's binding, the
  // original's, or audio; none while a presented version loads or rests.
  const current = React.useCallback((): HTMLMediaElement | null => bound()?.element ?? (ownsVideo ? null : ref.current), [bound, ownsVideo]);
  // Where the player stands: the element, its time the presented frame on screen when there is one; else the place held.
  const standing = React.useCallback((): MediaElementState => {
    const el = current();
    if (el) return { ...readElementState(el), time: bound()?.getPresentedFrame()?.mediaTime ?? el.currentTime };
    const pending = handoff.current;
    return pending ? { time: pending.time, playing: pending.playing, muted: pending.muted, volume: pending.volume } : { time: 0, playing: false, ...sound.current };
  }, [current, bound]);
  React.useImperativeHandle(handleRef, () => {
    /**
     * Wakes a player resting after the page pool released it, so a waiting command reaches the next element.
     * @throws {never} Never.
     */
    const wakeIfResting = (): void => { if (ownsVideo && !awake) reach(); };
    return {
      read: standing,
      play: () => {
        const binding = bound();
        if (binding) void binding.play().catch(() => undefined);
        else if (!ownsVideo && ref.current) void ref.current.play().catch(() => undefined);
        else { hold({ playing: true }); wakeIfResting(); }
      },
      pause: () => {
        const binding = bound();
        if (binding) binding.pause();
        else if (!ownsVideo && ref.current) ref.current.pause();
        else if (handoff.current) hold({ playing: false });
      },
      seek: (seconds) => {
        const binding = bound();
        if (binding) binding.seek(seconds);
        else if (!ownsVideo && ref.current) ref.current.currentTime = seconds;
        else { hold({ time: seconds }); wakeIfResting(); }
      },
      setVolume: (volume) => {
        sound.current = { ...sound.current, volume };
        const el = current();
        if (el) el.volume = volume;
        else hold({ volume });
      },
      apply: (state) => {
        const binding = bound();
        if (binding) {
          binding.seek(state.time);
          binding.element.muted = state.muted;
          binding.element.volume = state.volume;
          return;
        }
        if (!ownsVideo && ref.current) writePlayerState(ref.current, state);
        else { hold({ time: state.time, muted: state.muted, volume: state.volume }); wakeIfResting(); }
      },
    };
  }, [bound, ownsVideo, hold, awake, reach, current, standing]);
  const unavailable = ownsVideo && binding === null;
  const displaysOriginal = isVideo && videoSource === null;
  // The one rule for a place that may not play on (design 4.1.1): a surface not shown, a player asleep or a renderer that
  // failed keeps its place but never starts by itself, and a play sent to it is not held. It runs after every write of
  // the place, so after every leave of the same commit and every command.
  React.useEffect(() => {
    if (ownsVideo && (!(active && awake) || failed) && handoff.current?.playing) hold({ playing: false });
  }, [ownsVideo, active, awake, failed, hold, held]);
  // The original's element enters with the waiting place and leaves with its own (design 4.1.1 original row). A passive
  // effect: a presented surface that goes in the same commit reports where it stood from its own passive cleanup, which
  // React runs before this one.
  React.useEffect(() => {
    const el = ref.current;
    if (!displaysOriginal || el === null) return undefined;
    // The native element mounted with the player took `start` there.
    if (handoff.current !== null && handoff.current === startHandoff.current) handoff.current = null;
    else enter(el, (seconds) => { el.currentTime = seconds; }, () => el.play());
    const mountedFor = src;
    return () => {
      if (wanted.current.src !== mountedFor) return;
      // The transport's own cleanup has paused the element by now; whether it played is the last state it showed.
      hold({ time: el.currentTime, playing: originalPlaying.current, volume: el.volume, muted: el.muted });
    };
  }, [displaysOriginal, src, enter, hold]);
  // One clock per element, so a host following it is not restarted by every push.
  const clockOf = React.useRef<MediaPlaybackState['clock'] | null>(null);
  // Pushed whenever where the player stands, or the element under it, changes (`binding` marks a presented one entering).
  // The element is read here, in the commit that mounted it, and itself: the mirrored state lags one commit behind an
  // element that just entered.
  React.useEffect(() => {
    const el = current();
    // The element's sound is the player's, whoever changed it (its own controls included).
    if (el) sound.current = { volume: el.volume, muted: el.muted };
    const push = consumers.current.onPlayback;
    if (!push) return;
    if (clockOf.current === null || clockOf.current.element !== el) clockOf.current = { element: el, read: () => standing().time };
    push({ ...standing(), duration: p.duration, clock: clockOf.current });
  }, [current, standing, binding, src, p.currentTime, p.playing, p.volume, p.muted, p.duration, held]);
  const [originalFailedFor, setOriginalFailedFor] = React.useState<string | null>(null);
  const t = useTranslation();
  const pointer = useSeekPointer(p.seekFraction, videoControls);
  React.useLayoutEffect(() => {
    if (controlsHidden) pointer.capture.current?.release();
  }, [controlsHidden, pointer.capture]);
  const [inlineControls, setInlineControls] = React.useState<HTMLDivElement | null>(null);
  const themedControls = videoControls?.surface === 'popover';
  // Zoomed past the cover preview, the original cover is loaded off-screen (a
  // poster has no load or error event of its own). Until it arrives the
  // stretched preview is hidden under the skeleton; a cover that fails gives
  // the poster back its preview (inner#1472).
  const coverOutcome = useOriginalCover(fullPoster ? poster : undefined);
  const showsOriginalCover = fullPoster && coverOutcome !== 'failed';
  // A poster has no error event of its own, so the cover's preview is tried
  // off-screen and the original stands in when it is missing (inner#1320).
  const shownPoster =
    usePreviewSrc(poster, { probe: true, enabled: !showsOriginalCover }).src ?? undefined;
  // The poster's preview has loaded once its width is recorded; the video's
  // own data ends the wait for a poster that has none.
  const posterLoaded = usePreviewWidth(poster) !== null;
  // The cover address the presented player's own cover image has loaded or failed at.
  const [coverSettledFor, setCoverSettledFor] = React.useState<string | null>(null);
  const [frameFor, setFrameFor] = React.useState<string | null>(null);
  const loading = size !== undefined && !posterLoaded && frameFor !== src;
  // The poster shows until the video first plays (HTML's "show poster" flag);
  // after that the element paints the video's own frames.
  const [startedFor, setStartedFor] = React.useState<string | null>(null);
  const awaitsCover = showsOriginalCover && coverOutcome === 'loading' && startedFor !== src;
  // Under the skeleton the video is hidden: a half-loaded or stretched poster
  // would show through it.
  const covered = loading || awaitsCover;
  // #1622: the hover-preview variant drops volume (a portaled Popover) so it
  // can live inside an auto-close HoverCard.
  const showVolume = variant !== 'preview';
  // The times give way only in the full player, which shares its row with the
  // volume button; the preview row has room for them.
  const timeCls =
    variant === 'preview'
      ? 'shrink-0 text-2xs tabular-nums'
      : 'hidden shrink-0 text-2xs tabular-nums @min-[16rem]:inline';

  // Video controls on the video sit on a dark scrim (light-on-video); audio
  // controls, and video controls moved into a document popover
  // (`videoControls.surface === 'popover'`), sit on a themed surface and take
  // the themed hover and ring. On the scrim the glyphs are white because the control bar itself carries `text-white`
  // and these buttons ship `variant={null}`, so no variant colour is layered
  // over it.
  // The focus ring is the one thing the video branch has to restate. `Button`
  // rings in `--ring`, a themed colour read against a themed surface — and this
  // bar's surface is the video's own dark scrim in either theme, so in light
  // theme the ring is dark on dark and a keyboard user cannot see where they
  // are.
  const btnCls = `inline-flex ${BUTTON_SIZE} shrink-0 items-center justify-center rounded-chrome ${
    isVideo && !themedControls
      ? 'hover:bg-white/20 focus-visible:ring-white'
      : 'hover:bg-accent hover:text-accent-foreground'
  }`;

  const playButton = (
    <Button
      type='button'
      variant={null}
      size={null}
      onClick={p.togglePlay}
      disabled={unavailable}
      aria-label={p.playing ? 'Pause' : 'Play'}
      data-testid='play-toggle'
      className={btnCls}
    >
      {p.playing ? <Pause className='h-4 w-4' /> : <Play className='h-4 w-4' />}
    </Button>
  );

  const volumeControl = (
    <MediaVolumeControl volume={p.volume} muted={p.muted} disabled={unavailable} onVolume={p.setVolumeLevel} className={btnCls} />
  );

  const videoControlsRow = (
    <DirectionRegion
      // Time runs left to right in every language, in the target the row moves to as well.
      dir='ltr'
      data-testid='controls'
      data-media-playback=''
      inert={controlsHidden}
      data-controls-surface={themedControls ? 'popover' : 'video'}
      onFocusCapture={() => { if (!pointer.migrating.current) videoControls?.onFocusChange?.(true, null); }}
      onBlurCapture={(event) => {
        if (!pointer.migrating.current && !event.currentTarget.contains(event.relatedTarget)) videoControls?.onFocusChange?.(false, event.relatedTarget);
      }}
      className={themedControls ? 'nodrag flex w-full items-center gap-2 px-2 py-1 text-popover-foreground' : `nodrag absolute z-10 inset-x-0 bottom-0 flex items-center gap-2 bg-gradient-to-t from-black/70 via-black/50 via-60% to-transparent px-2 pb-1.5 pt-6 text-white transition-[translate,visibility] ${controlsHidden ? 'invisible translate-y-full' : controlsOnHover ? HOVER_CONTROLS : ''}`}
    >
      {playButton}
      <span
        data-testid='time-current'
        className={timeCls}
      >
        {formatSeconds(p.currentTime)}
      </span>
      <Slider
        data-testid='seek'
        disabled={unavailable}
        onPointerDown={pointer.onPointerDown}
        onPointerMove={pointer.onPointerMove}
        onPointerUp={pointer.onPointerUp}
        onPointerCancel={pointer.onPointerCancel}
        onLostPointerCapture={pointer.onLostPointerCapture}
        aria-label='Seek'
        min={0}
        max={100}
        step={0.1}
        value={[p.progress * 100]}
        onValueChange={([v]) => p.seekFraction(v / 100)}
        className={videoControls === undefined ? 'nokey min-w-0 flex-1' : 'nokey min-w-10 flex-1'}
      />
      <span
        data-testid='time-total'
        className={timeCls}
      >
        {formatSeconds(p.duration)}
      </span>
      {showVolume ? <span className='hidden @min-[11rem]:contents'>{volumeControl}</span> : null}
      {variant === 'full' && onPickFrame !== undefined ? <FrameCaptureMenu className={btnCls} onPickFrame={onPickFrame} /> : null}
    </DirectionRegion>
  );

  const controlsOverVideo = !controlsHidden && (videoControls === undefined || videoControls.destination === 'inline');
  const placedControls = videoControls === undefined ? videoControlsRow : (
    <>
      <div ref={setInlineControls} className='absolute inset-x-0 bottom-0' />
      <MediaControlsPortal
        destination={controlsHidden ? null : videoControls.destination === 'inline' ? inlineControls : videoControls.destination}
        capture={pointer.capture}
        migrating={pointer.migrating}
        preserveFocus={videoControls.preserveFocus}
      >{videoControlsRow}</MediaControlsPortal>
    </>
  );

  if (ownsVideo && videoSource != null) {
    const original = presentedSizeOf(videoSource.presentation);
    const loadingOwner = snapshot?.status !== 'ready';
    // The skeleton waits on a renderer only while one is loading; with none (at rest, released, inactive) nothing else
    // would end the wait, so the cover shown, preview or original, ends it through its own load or error.
    const withoutRenderer = snapshot === null || snapshot.status === 'detached';
    const skeleton = loadingOwner && (withoutRenderer ? shownPoster === undefined || coverSettledFor !== shownPoster : !posterLoaded);
    return <div className='group/player @container relative' data-testid='media-player' style={{ aspectRatio: `${original.width}/${original.height}` }}
      onPointerEnter={awake ? undefined : reach} onFocus={awake ? undefined : reach}>
      <VideoPresentationSurface source={videoSource} active={active && awake} onBinding={acceptBinding} onPresentedFrame={acceptFrame} onEvicted={rest} onLeave={acceptLeave}>
        {loadingOwner && shownPoster ? <img src={shownPoster} alt='' className='pointer-events-none absolute inset-0 h-full w-full object-contain'
          onLoad={() => setCoverSettledFor(shownPoster)} onError={() => setCoverSettledFor(shownPoster)} /> : null}
        {skeleton ? <Skeleton data-testid='media-skeleton' className='pointer-events-none absolute inset-0 rounded-none' /> : null}
        {placedControls}
        {/* data-controls says whether the control bar covers the bottom of the video, for an overlay that must keep clear of it. */}
        <div ref={overlayHost} data-testid='video-tool-overlay-host' data-controls={controlsOverVideo ? 'shown' : 'hidden'} className='group/media-overlay pointer-events-none absolute inset-0'>{children}</div>
        {snapshot?.status === 'failed' ? <p className='pointer-events-none absolute inset-0 grid place-content-center bg-card p-3 text-center text-xs text-status-error-foreground'>{t('canvas.miniTool.videoUI.mediaError')}</p> : null}
      </VideoPresentationSurface>
    </div>;
  }

  if (isVideo) {
    return (
      // Sized as a container: narrower players drop the times, then the
      // volume, keeping play and seek (the breakpoints a
      // responsive Video.js or Plyr player uses the same way).
      <div className='group/player @container relative' data-testid='media-player'>
        {/* eslint-disable-next-line jsx-a11y/media-has-caption -- user-uploaded asset; no caption track until caption authoring lands. */}
        <video
          ref={ref as React.RefObject<HTMLVideoElement>}
          src={src}
          poster={shownPoster}
          playsInline
          // Explicit contract — the spec leaves the missing-value default to
          // the UA. Metadata covers the duration display + dimension badge
          // without downloading the full file per node (#1772).
          preload='metadata'
          data-testid='media-element'
          width={size?.width}
          height={size?.height}
          className={cn('block w-full', size !== undefined && 'h-auto', covered && 'opacity-0')}
          onPlay={() => setStartedFor(src)}
          onError={() => setOriginalFailedFor(src)}
          onLoadedData={() => setFrameFor(src)}
          onLoadedMetadata={(e) => {
            setFrameFor(src);
            const v = e.currentTarget;
            if (v.videoWidth > 0 && v.videoHeight > 0) {
              onDimensions?.({ width: v.videoWidth, height: v.videoHeight });
            }
          }}
        />
        {covered ? (
          <Skeleton
            data-testid='media-skeleton'
            className='pointer-events-none absolute inset-0 rounded-none'
          />
        ) : null}
        {placedControls}
        {displaysOriginal && preparation !== undefined ? <VideoPreparationNotice {...preparation} originalFailed={originalFailedFor === src} poster={poster} /> : null}
      </div>
    );
  }

  return (
    <div className='flex flex-col gap-2' data-testid='media-player'>
      {/* eslint-disable-next-line jsx-a11y/media-has-caption -- user-uploaded asset; no caption track until caption authoring lands. */}
      <audio
        ref={ref as React.RefObject<HTMLAudioElement>}
        src={src}
        // Same contract as the video element above (#1772).
        preload='metadata'
        data-testid='media-element'
        className='sr-only'
      />
      <DirectionRegion dir='ltr'><Waveform src={src} progress={p.progress} /></DirectionRegion>
      <DirectionRegion
        dir='ltr'
        data-testid='controls'
        className='nodrag flex items-center gap-2 text-popover-foreground'
      >
        {playButton}
        <span
          data-testid='time-current'
          className='shrink-0 text-2xs tabular-nums text-muted-foreground'
        >
          {formatSeconds(p.currentTime)}
        </span>
        <Slider
          data-testid='seek'
          aria-label='Seek'
          min={0}
          max={100}
          step={0.1}
          value={[p.progress * 100]}
          onValueChange={([v]) => p.seekFraction(v / 100)}
          className='nokey min-w-0 flex-1'
        />
        <span
          data-testid='time-total'
          className='shrink-0 text-2xs tabular-nums text-muted-foreground'
        >
          {formatSeconds(p.duration)}
        </span>
        {showVolume ? volumeControl : null}
      </DirectionRegion>
    </div>
  );
}
