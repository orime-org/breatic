// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import * as React from 'react';
import { formatDecimal } from '@web/lib/format-decimal';
import { secondsText } from '@web/lib/seconds-text';
import { DirectionRegion } from '@web/components/DirectionRegion';
import { FilmStrip } from '@web/spaces/canvas/mini-tool/FilmStrip';
import { Slider } from '@web/components/ui/slider';
import { fieldSeconds, VideoNumericInput } from '@web/spaces/canvas/mini-tool/video/VideoNumericInput';
import { useTranslation } from '@web/i18n/use-translation';
import { cn } from '@web/lib/utils';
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
  /** A range to highlight: outside it is dimmed, inside it is outlined, and the row below reads its length. */
  range?: { start: number; end: number };
  /**
   * Edits the range: a bar at each end sits on the track and is dragged, and Start and End fields under the track take a
   * typed time. A drag is shown locally and committed once, on release; a typed time is snapped to `rangeStep`.
   */
  onRangeChange?: (range: { start: number; end: number }) => void;
  /** Names the range in the row below and on the bars. */
  rangeLabel?: string;
  /** Seconds one range step moves: one grid frame when the grid is known, so an arrow key or a typed time lands on a frame. */
  rangeStep?: number;
  /**
   * Keeps a span the range may hold, given the end the user moved (a segment retake's shortest and longest, inner#2262):
   * applied while a bar or a dragged-out span moves and to every span committed; a typed Start or End is kept when its
   * field settles (blur or Enter), so a limit never rewrites a number half typed. Every span is kept when left out.
   */
  rangeWithin?: (range: { start: number; end: number }, moved: 'start' | 'end') => { start: number; end: number };
  /** The latest time the End field takes; the duration when left out. */
  rangeEndMax?: number;
  /** Reports a range field whose text is not a time it takes, keyed by the field's test id. */
  onRangeInvalidChange?: (key: string, invalid: boolean, overMax?: boolean) => void;
  /** Said right under the range fields while one holds text that is no time it takes. */
  rangeError?: string;
  /** Marks both range fields invalid whatever they hold, as a range found outside the selected version is. */
  rangeMarked?: boolean;
  /** Whether the range takes edits. */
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
}

/** A span being dragged out along the track, released with whether a press that did not move seeks. */
interface DragOut { release: (seek: boolean) => void }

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
 * Seconds as the strip's labels write them, the unit kept with its number.
 * @param seconds - The time.
 * @returns The label.
 * @throws {never} Never.
 */
export function secondsLabel(seconds: number): string {
  return secondsText(formatDecimal(Math.max(0, seconds), 2, 2));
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
 * A medium's track with the shared playhead, the one time strip of every tool that picks a span (inner#2263): pressing
 * the track seeks the source player, dragging along it reports a range when the caller takes one, the range's two bars
 * sit on the track and alone take the pointer there, and the rows below read the range's Start, End and length, or the
 * start, the playhead time and the end.
 * @param props - What the track shows, the source's clock and the seek command.
 * @returns The strip.
 * @throws {never} Never.
 */
export function PlaybackStrip(props: PlaybackStripProps): React.JSX.Element {
  const { background, duration, onSeek, onRangeChange, rangeLabel, children } = props;
  const t = useTranslation();
  const presentedTime = useShownTime(props.liveClock, props.presentedTime);
  const track = React.useRef<HTMLDivElement>(null);
  // A thumb being dragged is shown locally and committed once on release, so a drag is one edit.
  const [dragged, setDragged] = React.useState<{ start: number; end: number } | null>(null);
  // With `rangeWithin`, a field holds what is typed and the span is kept when the field settles (blur or Enter), so a
  // limit never rewrites a number half typed; any number is taken there, below zero or past the end, and moved to the
  // nearest span the range may hold. The settled field is remounted on what was kept; the other field follows a
  // changed span by itself and stays in place, so focus moving into it is kept.
  const [settles, setSettles] = React.useState({ start: 0, end: 0 });
  React.useEffect(() => setDragged(null), [props.range?.start, props.range?.end]);
  // A keyboard step commits inside Radix's value updater, before the same values arrive as a change (react-slider 1.4.7
  // updateValues), so the change right after a commit is the commit itself and is not shown as a drag.
  const committed = React.useRef<string | null>(null);
  const range = dragged ?? props.range;
  const label = props.formatTime ?? secondsLabel;
  const step = props.rangeStep;
  /**
   * A time on the range step, written to six places so a frame time compares equal to the one it names.
   * @param time - The time.
   * @returns The snapped time.
   * @throws {never} Never.
   */
  const snap = (time: number): number => (step === undefined || step <= 0 ? time : Number((Math.round(time / step) * step).toFixed(6)));
  const endMax = props.rangeEndMax ?? duration;
  /**
   * The span the range may hold (`rangeWithin`).
   * @param span - The span.
   * @param span.start - Its start in seconds.
   * @param span.end - Its end in seconds.
   * @param moved - The end the user moved.
   * @returns The span kept.
   * @throws {never} Never.
   */
  const within = (span: { start: number; end: number }, moved: 'start' | 'end'): { start: number; end: number } => props.rangeWithin?.(span, moved) ?? span;
  /**
   * A span as it may be kept (design §5.4.2): the end the user set on the step, the media's end kept as it is, both inside
   * the media and at least one step apart. A typed end that comes too close stops one step from the other, so the field
   * shows what is stored; a dragged span that is too short is null and not committed.
   * @param start - The start.
   * @param end - The end.
   * @param moved - Which end the user set; both for a span dragged out.
   * @returns The span, or null.
   * @throws {never} Never.
   */
  const spanOf = (start: number, end: number, moved: 'start' | 'end' | 'both'): { start: number; end: number } | null => {
    const gap = step !== undefined && step > 0 ? step : 0;
    /**
     * Whether two ends are closer than a step; times are written to six places (`snap`), so within that.
     * @param a - The start.
     * @param b - The end.
     * @returns Whether they are too close.
     * @throws {never} Never.
     */
    const short = (a: number, b: number): boolean => b - a < gap - 1e-6;
    let a = Math.max(0, moved === 'end' ? start : snap(start));
    let b = Math.min(endMax, moved === 'start' || end >= endMax - 1e-6 ? end : snap(end));
    if (moved === 'start' && short(a, b)) a = Number((b - gap).toFixed(6));
    if (moved === 'end' && short(a, b)) b = Math.min(endMax, Number((a + gap).toFixed(6)));
    return a >= 0 && b > a && !short(a, b) ? within({ start: a, end: b }, moved === 'start' ? 'start' : 'end') : null;
  };
  const settling = props.rangeWithin !== undefined;
  /**
   * Keeps the span a settled field asks for, that end moved to the nearest the range may hold; a field left on the value
   * it was given, or a span equal to the stored one, writes nothing. The field is shown again on what is stored when its
   * text would not follow by itself: text that is not a number, or a typed number whose end the span kept where it was.
   * @param moved - The field that settled.
   * @param value - The number it shows, null when its text is not one.
   * @throws {never} Never.
   */
  const settle = (moved: 'start' | 'end', value: number | null): void => {
    const { range: kept, onRangeChange: keep } = props;
    if (kept === undefined || keep === undefined || value === fieldSeconds(kept[moved])) return;
    const span = value === null ? null : moved === 'start' ? spanOf(value, kept.end, 'start') : spanOf(kept.start, value, 'end');
    const next = span !== null && (span.start !== kept.start || span.end !== kept.end) ? span : kept;
    if (next !== kept) keep(next);
    if (value === null || next[moved] === kept[moved]) setSettles((count) => ({ ...count, [moved]: count[moved] + 1 }));
  };
  // The span being dragged out along the track: a release or an unmount keeps it, a cancelled pointer, Escape or
  // leaving the window drops it (design §5.4.1).
  const drag = React.useRef<DragOut | null>(null);
  const latest = React.useRef(props);
  latest.current = props;
  React.useEffect(() => () => drag.current?.release(false), []);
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
    // A press on a range bar is the bar's drag.
    if (event.target instanceof Element && event.target.closest('[role="slider"]') !== null) return;
    const from = timeAt(event.clientX);
    if (from === null) return;
    // A disabled range takes no new span; the press still moves the player.
    if (onRangeChange === undefined || props.disabled === true || drag.current !== null) {
      onSeek?.(from);
      return;
    }
    const { pointerId } = event;
    const startX = event.clientX;
    let dragging = false;
    let last: { start: number; end: number } | null = null;
    const ends = new AbortController();
    /**
     * Ends the drag; a release keeps the span dragged out, or seeks for a press that did not move.
     * @param keep - Whether the span is kept.
     * @param seek - Whether a press that did not move seeks.
     * @throws {never} Never.
     */
    const end = (keep: boolean, seek: boolean): void => {
      ends.abort();
      drag.current = null;
      setDragged(null);
      if (!keep) return;
      if (!dragging) { if (seek) onSeek?.(from); return; }
      const span = last === null ? null : spanOf(last.start, last.end, 'both');
      if (span !== null) latest.current.onRangeChange?.(span);
    };
    drag.current = { release: (seek) => end(true, seek) };
    window.addEventListener('pointermove', (move) => {
      if (move.pointerId !== pointerId) return;
      if (!dragging && Math.abs(move.clientX - startX) < DRAG_RANGE_MIN_PX) return;
      dragging = true;
      const to = timeAt(move.clientX);
      if (to === null) return;
      last = within({ start: snap(Math.min(from, to)), end: snap(Math.max(from, to)) }, to < from ? 'start' : 'end');
      setDragged(last);
    }, { signal: ends.signal });
    window.addEventListener('pointerup', (up) => { if (up.pointerId === pointerId) end(true, true); }, { signal: ends.signal });
    window.addEventListener('pointercancel', (up) => { if (up.pointerId === pointerId) end(false, false); }, { signal: ends.signal });
    window.addEventListener('blur', () => end(false, false), { signal: ends.signal });
    // While the drag runs only Escape counts, and it drops the span; no other key reaches the canvas or the panel.
    window.addEventListener('keydown', (key) => {
      key.stopPropagation();
      key.preventDefault();
      if (key.key === 'Escape') end(false, false);
    }, { signal: ends.signal, capture: true });
  };
  return <DirectionRegion dir='ltr' className='nodrag nowheel grid gap-1.5' data-testid='video-playback-strip'>
    {props.marks === undefined ? null : <div data-testid='video-playback-marks' className='relative mx-px -mb-1.5 h-6'>{props.marks}</div>}
    <div ref={track} data-testid='video-playback-track' className={cn('relative h-12 select-none overflow-hidden rounded-chrome border border-border bg-muted', range !== undefined && props.disabled === true && 'opacity-50')} onPointerDown={seekAt}>
      {background}
      {range === undefined ? null : <>
        <span data-testid='video-playback-before' className='pointer-events-none absolute inset-y-0 inset-s-0 bg-background/70' style={{ width: percent(range.start, duration) }} />
        <span data-testid='video-playback-after' className='pointer-events-none absolute inset-y-0 inset-e-0 bg-background/70' style={{ width: percent(duration - range.end, duration) }} />
        <span data-testid='video-playback-range' className='pointer-events-none absolute inset-y-0 border border-status-selected' style={{ left: percent(range.start, duration), width: percent(range.end - range.start, duration) }} />
      </>}
      {/* The track clips at its padding edge: the head moves over a layer one pixel narrower, so its 1px line is drawn
          at any time, the end included, and its cap over a layer inset by half the cap, so the cap is drawn whole. */}
      {presentedTime === null ? null : <>
        <span className='pointer-events-none absolute inset-y-0 inset-s-0 inset-e-px'><span data-testid='video-playback-head' className='absolute inset-y-0 border-s border-primary' style={{ left: percent(presentedTime, duration) }} /></span>
        <span className='pointer-events-none absolute inset-x-1 top-0 h-2'><span data-testid='video-playback-cap' className='absolute -ms-1 size-2 bg-primary' style={{ left: percent(presentedTime, duration) }} /></span>
      </>}
      {children}
      {/* The bars sit on the track. Only they take the pointer: Radix moves the nearest thumb to any press on its root
          (onSlideStart), and a press on the bare track seeks or drags out a range. */}
      {range === undefined || onRangeChange === undefined ? null : <Slider aria-label={rangeLabel} value={[range.start, range.end]} min={0} max={duration} step={step ?? 0.01} minStepsBetweenThumbs={1} disabled={props.disabled}
        // The track is dimmed as a whole when disabled.
        className='pointer-events-none absolute inset-0 h-full py-0 data-[disabled]:opacity-100' trackClassName='opacity-0'
        // The bar takes presses across 24px, as the selection frame's handles do (selection-frame.css): its 4px inside
        // plus 10px either side.
        thumbClassName="pointer-events-auto relative h-11 w-1.5 cursor-ew-resize rounded-chrome-sm border border-background bg-status-selected text-status-selected after:absolute after:inset-y-0 after:-inset-x-[10px] after:content-[''] hover:scale-100"
        onValueChange={([start, end]) => {
          if (committed.current === `${start}:${end}`) return;
          setDragged(within({ start: start!, end: end! }, start === props.range?.start ? 'end' : 'start'));
        }}
        onValueCommit={([start, end]) => {
          committed.current = `${start}:${end}`;
          queueMicrotask(() => { committed.current = null; });
          setDragged(null);
          const span = spanOf(start!, end!, start === props.range?.start ? 'end' : end === props.range?.end ? 'start' : 'both');
          if (span !== null) onRangeChange(span);
        }} />}
    </div>
    {range === undefined || onRangeChange === undefined ? null : <DirectionRegion dir='interface' data-testid='video-range-fields' className='grid grid-cols-[1fr_1fr_auto] items-end gap-2'>
      <label className='grid gap-1 text-xs'><span className='font-medium text-muted-foreground'>{t('canvas.miniTool.videoUI.rangeStart')}</span>
        <VideoNumericInput key={`start-${settles.start}`} value={fieldSeconds(range.start)} label={t('canvas.miniTool.videoUI.rangeStart')} testId='video-range-start' min={settling ? -Infinity : 0}
          {...(settling ? {} : { max: fieldSeconds(range.end), exclusiveMax: true })}
          storedUnmarked marked={props.rangeMarked} disabled={props.disabled === true} onInvalidChange={props.onRangeInvalidChange}
          onChange={(start) => { if (settling) return; const span = spanOf(start, range.end, 'start'); if (span !== null) onRangeChange(span); }}
          {...(settling ? { onSettle: (value: number | null) => settle('start', value) } : {})} /></label>
      <label className='grid gap-1 text-xs'><span className='font-medium text-muted-foreground'>{t('canvas.miniTool.videoUI.rangeEnd')}</span>
        <VideoNumericInput key={`end-${settles.end}`} value={fieldSeconds(range.end)} label={t('canvas.miniTool.videoUI.rangeEnd')} testId='video-range-end'
          {...(settling ? { min: -Infinity } : { min: fieldSeconds(range.start), exclusiveMin: true, max: fieldSeconds(props.rangeEndMax ?? duration) })}
          storedUnmarked marked={props.rangeMarked} disabled={props.disabled === true} onInvalidChange={props.onRangeInvalidChange}
          onChange={(end) => { if (settling) return; const span = spanOf(range.start, end, 'end'); if (span !== null) onRangeChange(span); }}
          {...(settling ? { onSettle: (value: number | null) => settle('end', value) } : {})} /></label>
      {/* The length closes the fields' row, at their precision (the approved demo). */}
      <span data-testid='video-range-length' className='pb-2.5 text-xs tabular-nums text-muted-foreground'>{props.formatTime === undefined ? <bdi>{secondsText(formatDecimal(fieldSeconds(range.end - range.start)))}</bdi> : label(range.end - range.start)}</span>
    </DirectionRegion>}
    {range === undefined || onRangeChange === undefined || props.rangeError === undefined ? null : <p data-testid='video-invalid-number' dir='auto' className='text-xs text-status-error-foreground'>{props.rangeError}</p>}
    {range !== undefined && onRangeChange !== undefined ? null : <div data-testid='video-playback-times' className={`flex text-xs tabular-nums text-muted-foreground ${range === undefined ? 'justify-between' : 'justify-center'}`}>
      {range !== undefined ? <span>{[rangeLabel, label(range.end - range.start)].filter((part) => part !== undefined).join(' · ')}</span>
        : <><span>{label(0)}</span><span>{presentedTime === null ? '' : `${t('canvas.miniTool.videoUI.playhead')} · ${label(presentedTime)}`}</span><span>{label(duration)}</span></>}
    </div>}
  </DirectionRegion>;
}
