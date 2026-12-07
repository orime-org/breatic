// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import * as React from 'react';
import { FilmStrip } from '@web/spaces/canvas/mini-tool/FilmStrip';
import { Slider } from '@web/components/ui/slider';
import { useTranslation } from '@web/i18n/use-translation';
import type { VideoPresentationSource } from '@web/spaces/canvas/video-presentation/types';

/** The source player's live clock, which the playback views (the strip, the cut button, the tracked box) read every animation frame while the source plays. */
export interface VideoPlaybackLiveClock {
  /** The source player's element, whose play, pause and end start and stop each view's reading. */
  element: HTMLMediaElement;
  /** The presented time now, null while no frame is shown. */
  read: () => number | null;
}

/** A playback strip of any medium: the track draws what the caller gives it under the head. */
export interface PlaybackStripProps {
  /** What the track shows under the head: a video's filmstrip, an audio's waveform. */
  background: React.ReactNode;
  /** The strip's length in seconds. */
  duration: number;
  /** The source player's presented time, null while no frame is shown. */
  presentedTime: number | null;
  /** Lets the head and the middle label follow playback, which the panel does not re-render for. */
  liveClock?: VideoPlaybackLiveClock;
  /** Seeks the source player; without it the strip only shows. */
  onSeek?: (time: number) => void;
  /** A range to highlight: outside it is dimmed, inside it is outlined, and the row below reads its length; the panel's Start and End fields hold its ends. */
  range?: { start: number; end: number };
  /** Edits the range with a two-thumb slider under the strip, committed once a thumb is released. */
  onRangeChange?: (range: { start: number; end: number }) => void;
  /** Names the range in the row below and on the slider. */
  rangeLabel?: string;
  /** Seconds one range slider step moves: one grid frame when the grid is known, so an arrow key moves a whole frame. */
  rangeStep?: number;
  /** Whether the range slider takes edits. */
  disabled?: boolean;
  /** How the labels under the strip write a time; seconds (`secondsLabel`) when left out. */
  formatTime?: (seconds: number) => string;
  /** Marks drawn on the strip above the filmstrip, such as split's cut handles. */
  children?: React.ReactNode;
  /**
   * Marks the user presses, in a row right above the track and lined up with its inner edges: the track clips, so a
   * mark at either end of this row is drawn whole. Placed by the same share of the duration as the head.
   */
  marks?: React.ReactNode;
  /**
   * Reports a range dragged out along the track, from the press to where the
   * pointer is, while the drag goes on; a press that does not move seeks.
   */
  onDragRange?: (range: { start: number; end: number }) => void;
}

/** A video's playback strip: the filmstrip under the head. */
export interface VideoPlaybackStripProps extends Omit<PlaybackStripProps, 'background'> {
  /** The source video. */
  src: string;
  /** The selected version, whose playback file the filmstrip decodes. */
  source: VideoPresentationSource | null;
  /** The source's width over its height. */
  aspect: number;
}

/** How far a press moves along the track, in pixels, before it drags out a range rather than seeking. */
const DRAG_RANGE_MIN_PX = 4;

/**
 * Seconds as the strip's labels write them.
 * @param seconds - The time.
 * @returns The label.
 * @throws {never} Never.
 */
export function secondsLabel(seconds: number): string {
  return `${Math.max(0, seconds).toFixed(2)} s`;
}

/**
 * A share of the strip's length as a CSS percentage.
 * @param seconds - The time.
 * @param duration - The strip's length.
 * @returns The percentage.
 * @throws {never} Never.
 */
function percent(seconds: number, duration: number): string {
  return `${duration > 0 ? Math.max(0, Math.min(1, seconds / duration)) * 100 : 0}%`;
}

/**
 * The time a playback view shows: the live clock read every animation frame while the source plays, otherwise the given
 * presented time, so only the playback views re-render per frame and the panel keeps its pause-and-seek cadence.
 * @param clock - The source player's live clock.
 * @param presentedTime - The presented time the panel last rendered with.
 * @returns The time to show, null while no frame is shown.
 * @throws {never} Never.
 */
export function useShownTime(clock: VideoPlaybackLiveClock | undefined, presentedTime: number | null): number | null {
  // undefined while not following playback.
  const [live, setLive] = React.useState<number | null | undefined>(undefined);
  React.useEffect(() => {
    if (clock === undefined) return undefined;
    const { element, read } = clock;
    let frame: number | null = null;
    /**
     * Reads the clock and asks for the next frame.
     * @throws {never} Never.
     */
    const step = (): void => { frame = requestAnimationFrame(step); setLive(read()); };
    /**
     * Follows playback from the next frame unless already following or paused.
     * @throws {never} Never.
     */
    const start = (): void => { if (frame === null && !element.paused) frame = requestAnimationFrame(step); };
    /**
     * Stops following and hands the head back to the given presented time.
     * @throws {never} Never.
     */
    const stop = (): void => { if (frame !== null) cancelAnimationFrame(frame); frame = null; setLive(undefined); };
    const starts = ['play', 'playing'];
    const stops = ['pause', 'ended'];
    for (const event of starts) element.addEventListener(event, start);
    for (const event of stops) element.addEventListener(event, stop);
    start();
    return () => {
      for (const event of starts) element.removeEventListener(event, start);
      for (const event of stops) element.removeEventListener(event, stop);
      stop();
    };
  }, [clock]);
  return live === undefined ? presentedTime : live;
}

/**
 * The source's filmstrip with the shared playhead (demo video-controls.tsx PlaybackStrip).
 * @param props - The source, its clock and the seek command.
 * @param props.src - The source video.
 * @param props.source - The selected version, whose playback file the filmstrip decodes.
 * @param props.aspect - The source's width over its height.
 * @returns The strip.
 * @throws {never} Never.
 */
export function VideoPlaybackStrip({ src, source, aspect, ...strip }: VideoPlaybackStripProps): React.JSX.Element {
  return <PlaybackStrip {...strip} background={<FilmStrip src={src} source={source} duration={strip.duration} aspect={aspect} />} />;
}

/**
 * A medium's track with the shared playhead: pressing the track seeks the source player, dragging along it reports a
 * range when the caller takes one, and the row below reads the start, the playhead time and the end, or a range's length.
 * @param props - What the track shows, the source's clock and the seek command.
 * @returns The strip.
 * @throws {never} Never.
 */
export function PlaybackStrip(props: PlaybackStripProps): React.JSX.Element {
  const { background, duration, onSeek, onRangeChange, onDragRange, rangeLabel, children } = props;
  const t = useTranslation();
  const presentedTime = useShownTime(props.liveClock, props.presentedTime);
  const track = React.useRef<HTMLDivElement>(null);
  // A thumb being dragged is shown locally and committed once on release, so a drag is one edit.
  const [dragged, setDragged] = React.useState<{ start: number; end: number } | null>(null);
  React.useEffect(() => setDragged(null), [props.range?.start, props.range?.end]);
  const range = dragged ?? props.range;
  const label = props.formatTime ?? secondsLabel;
  /**
   * The time under a pointer on the track as it is laid out on screen.
   * @param clientX - The pointer's x.
   * @returns The time, or null while the track has no width.
   * @throws {never} Never.
   */
  const timeAt = (clientX: number): number | null => {
    if (track.current === null) return null;
    const box = track.current.getBoundingClientRect();
    return box.width <= 0 ? null : Math.max(0, Math.min(1, (clientX - box.left) / box.width)) * duration;
  };
  /**
   * Seeks to the pressed place, and with a range taker follows the drag: once the pointer has moved a few pixels the
   * press reports the range from where it began instead of seeking.
   * @param event - The press.
   * @throws {never} Never.
   */
  const seekAt = (event: React.PointerEvent<HTMLDivElement>): void => {
    if (event.button !== 0) return;
    const from = timeAt(event.clientX);
    if (from === null) return;
    if (onDragRange === undefined) {
      onSeek?.(from);
      return;
    }
    const startX = event.clientX;
    let dragging = false;
    const listeners = new AbortController();
    window.addEventListener('pointermove', (move) => {
      if (!dragging && Math.abs(move.clientX - startX) < DRAG_RANGE_MIN_PX) return;
      dragging = true;
      const to = timeAt(move.clientX);
      if (to !== null) onDragRange({ start: Math.min(from, to), end: Math.max(from, to) });
    }, { signal: listeners.signal });
    window.addEventListener('pointerup', () => {
      listeners.abort();
      if (!dragging) onSeek?.(from);
    }, { signal: listeners.signal });
  };
  return <div className='nodrag nowheel grid gap-1.5' data-testid='video-playback-strip'>
    {props.marks === undefined ? null : <div data-testid='video-playback-marks' className='relative mx-px -mb-1.5 h-6'>{props.marks}</div>}
    <div ref={track} data-testid='video-playback-track' className='relative h-12 select-none overflow-hidden rounded-chrome border border-border bg-muted' onPointerDown={seekAt}>
      {background}
      {range === undefined ? null : <>
        <span data-testid='video-playback-before' className='pointer-events-none absolute inset-y-0 left-0 bg-background/70' style={{ width: percent(range.start, duration) }} />
        <span data-testid='video-playback-after' className='pointer-events-none absolute inset-y-0 right-0 bg-background/70' style={{ width: percent(duration - range.end, duration) }} />
        <span data-testid='video-playback-range' className='pointer-events-none absolute inset-y-0 border border-status-selected' style={{ left: percent(range.start, duration), width: percent(range.end - range.start, duration) }} />
      </>}
      {/* The track clips at its padding edge: the head moves over a layer one pixel narrower, so its 1px line is drawn
          at any time, the end included. */}
      {presentedTime === null ? null : <span className='pointer-events-none absolute inset-y-0 left-0 right-px'><span data-testid='video-playback-head' className='absolute inset-y-0 border-l border-primary' style={{ left: percent(presentedTime, duration) }}><span className='absolute -left-1 top-0 size-2 bg-primary' /></span></span>}
      {children}
    </div>
    {range === undefined || onRangeChange === undefined ? null : <Slider aria-label={rangeLabel} value={[range.start, range.end]} min={0} max={duration} step={props.rangeStep ?? 0.01} minStepsBetweenThumbs={1} disabled={props.disabled}
      onValueChange={([start, end]) => setDragged({ start: start!, end: end! })} onValueCommit={([start, end]) => { setDragged(null); onRangeChange({ start: start!, end: end! }); }} />}
    <div data-testid='video-playback-times' className={`flex text-xs tabular-nums text-muted-foreground ${range === undefined ? 'justify-between' : 'justify-center'}`}>
      {range !== undefined ? <span>{[rangeLabel, label(range.end - range.start)].filter((part) => part !== undefined).join(' · ')}</span>
        : <><span>{label(0)}</span><span>{presentedTime === null ? '' : `${t('canvas.miniTool.videoUI.playhead')} · ${label(presentedTime)}`}</span><span>{label(duration)}</span></>}
    </div>
  </div>;
}
