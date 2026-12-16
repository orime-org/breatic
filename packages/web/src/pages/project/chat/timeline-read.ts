// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * A Timeline as the Agent reads it (inner#1451 design 5.2, 5.4): the frame,
 * the length, and the tracks top to bottom under the names the screen gives
 * them, each clip at the length it plays with what part of its material it
 * uses and whatever is not the default. Over the limit every clip goes brief,
 * then the listing stops at the start of the first clip left out, where the
 * model reads on from.
 */

import {
  compareTimelineIds, isPresentableTimelineClip, type t as translate, type TimelineClip,
  type TimelineDocumentV1, type TimelineRate, type TimelineUploadClip, type TimelineWebResolution,
} from '@breatic/shared';

import { arrangeTimelineClips, resolveTimelineClipExtent, timelineClipAbove, timelineClipSource } from '@web/data/yjs/timeline-arrangement';
import { cutText } from '@web/pages/project/chat/canvas-fit';
import { timelineClipKind, timelineClipName } from '@web/spaces/timeline/timeline-clip-name';
import { timelineTrackLabels } from '@web/spaces/timeline/timeline-track-labels';
import { shownTransformValue, timelineTransformValues } from '@web/spaces/timeline/timeline-transform-values';
import type { TimelineUploadView } from '@web/spaces/timeline/use-timeline-upload-views';
import { webClipView } from '@web/spaces/timeline/timeline-web-clip-view';

/** An upload placeholder's state as the screen shows it. */
export type TimelineUploadStatus = TimelineUploadView['state'];

/** What a Timeline is read from. */
export interface TimelineReadSource {
  /** The stored document. */
  document: TimelineDocumentV1;
  /** The clips whose records could not be read. */
  damaged: readonly string[];
  /** The resolution of its web copies' references. */
  web: TimelineWebResolution;
  /** An upload placeholder's state as the screen shows it. */
  uploadState: (clip: TimelineUploadClip) => TimelineUploadStatus;
  /** The clip selected on this page, if any. */
  selectedClipId: string | null;
  t: typeof translate;
}

/** How far a read Timeline's listing went. */
export interface TimelineListing {
  detail: 'full' | 'brief';
  clips_total: number;
  clips_listed: number;
  listed_until_seconds?: number;
}

/** What one read of a Timeline gives. */
export interface TimelineRead {
  content: string;
  /** How long the whole read is in full. */
  total: number;
  record: TimelineListing;
}

/** A span of seconds to read. */
export interface SecondsSpan { from: number; to?: number }

type Entry = Record<string, unknown>;

/** How many characters of a text a brief entry keeps. */
const BRIEF_TEXT = 80;

/**
 * Seconds rounded to the millisecond.
 * @param value - Seconds.
 * @returns The rounded value.
 * @throws {never} Never.
 */
const ms = (value: number): number => Math.round(value * 1000) / 1000;

/**
 * Seconds of a number of frames at a rate, to the millisecond: the one conversion the read and each message use.
 * @param frames - The frames.
 * @param rate - The rate.
 * @param round - How to round to the millisecond; to the nearest by default.
 * @returns The seconds.
 * @throws {never} Never.
 */
export const secondsOf = (frames: number, rate: TimelineRate, round: (value: number) => number = Math.round): number =>
  round((frames * rate.den * 1000) / rate.num) / 1000;

/**
 * Spans where a clip is not the one its track plays: under a clip that starts later, or at the same frame with the
 * smaller id (`pickTimelineClipAt`).
 * @param clip - The clip.
 * @param track - The clips on its track.
 * @returns The covered spans in frames, merged and in order.
 * @throws {never} Never.
 */
function coveredSpans(clip: TimelineClip, track: readonly TimelineClip[]): Array<[number, number]> {
  const end = clip.startFrame + clip.durationFrames;
  const spans = track
    .filter((other) => other !== clip && timelineClipAbove(other, clip))
    .map((other): [number, number] => [Math.max(clip.startFrame, other.startFrame), Math.min(end, other.startFrame + other.durationFrames)])
    .filter(([from, to]) => to > from)
    .sort((a, b) => a[0] - b[0]);
  const merged: Array<[number, number]> = [];
  for (const span of spans) {
    const last = merged.at(-1);
    if (last !== undefined && span[0] <= last[1]) last[1] = Math.max(last[1], span[1]);
    else merged.push([span[0], span[1]]);
  }
  return merged;
}

/**
 * The empty spans of a track, from 0 to its last clip's end.
 * @param track - Its clips, by start.
 * @returns The gaps in frames.
 * @throws {never} Never.
 */
function gapsOf(track: readonly TimelineClip[]): Array<[number, number]> {
  const gaps: Array<[number, number]> = [];
  let reached = 0;
  for (const clip of track) {
    if (clip.startFrame > reached) gaps.push([reached, clip.startFrame]);
    reached = Math.max(reached, clip.startFrame + clip.durationFrames);
  }
  return gaps;
}

/**
 * A clip in full: kind, name, time, the part of its material it uses, and whatever is not the default.
 * @param clip - The clip as it plays.
 * @param track - The clips on its track.
 * @param source - What the read is given.
 * @returns The entry.
 * @throws {never} Never.
 */
function fullEntry(clip: TimelineClip, track: readonly TimelineClip[], source: TimelineReadSource): Entry {
  const { document, web } = source;
  const fps = document.settings.fps;
  const entry = clipEntry(clip, source, true);
  const speed = clip.rate.num / clip.rate.den;
  /**
   * The seconds of its material a clip plays, from its in-point.
   * @param from - Its in-point, in seconds of the material.
   * @returns The span.
   */
  const used = (from: number): number[] => [from, ms(from + ((clip.durationFrames * fps.den) / fps.num) * speed)];
  if (clip.kind === 'video' || clip.kind === 'audio' || clip.kind === 'image') {
    const file = timelineClipSource(document.sources, clip);
    if (file !== undefined) {
      if (file.kind === 'image') entry.source = { url: file.url };
      else {
        const length = ms(Number(file.durationSeconds));
        entry.source = { url: file.url, seconds: used(secondsOf(clip.sourceInFrame, file.timebase)), length, ...(speed === 1 ? {} : { speed: ms(speed) }) };
      }
    }
  }
  // An unresolved copy's in-point is counted at its animation's rate, which only the resolution knows.
  const extent = clip.kind === 'web-animation' ? resolveTimelineClipExtent(document, web, clip) : undefined;
  if (extent !== undefined) {
    entry.source = {
      seconds: used(secondsOf(clip.sourceInFrame, extent.timebase)),
      length: secondsOf(extent.extentFrames, extent.timebase),
      ...(speed === 1 ? {} : { speed: ms(speed) }),
    };
  }
  if (clip.kind === 'video' || clip.kind === 'audio') {
    if (clip.gain !== 1) entry.volume = Math.round(clip.gain * 100);
    if (clip.mute) entry.muted = true;
  }
  const { transform } = clip;
  const moved = transform.frameX !== 0 || transform.frameY !== 0 || transform.scaleX !== 1 || transform.scaleY !== 1 || transform.rotation !== 0;
  if (moved && timelineClipKind(clip) !== 'audio') {
    const v = timelineTransformValues(transform, document.settings);
    entry.placement = {
      x: shownTransformValue('x', v.x), y: shownTransformValue('y', v.y), scale_x: shownTransformValue('scaleX', v.scaleX),
      scale_y: shownTransformValue('scaleY', v.scaleY), rotation: shownTransformValue('rotation', v.rotation),
    };
  }
  if (clip.kind === 'text') entry.text_size = Math.round(clip.text.size * document.settings.height);
  const covered = coveredSpans(clip, track);
  if (covered.length > 0) entry.covered = covered.map(([from, to]) => [secondsOf(from, fps), secondsOf(to, fps)]);
  return entry;
}

/**
 * A clip's name as its track shows it: a web copy by the title of what made it.
 * @param clip - The clip.
 * @param document - Its document.
 * @param web - The resolution of its document's web copies.
 * @param t - The translator.
 * @returns The name.
 * @throws {never} Never.
 */
export function timelineClipNameOf(clip: TimelineClip, document: TimelineDocumentV1, web: TimelineWebResolution, t: typeof translate): string {
  const webTitle = clip.kind === 'web-animation' ? webClipView(clip, web, t).title : null;
  return timelineClipName(clip, { assetName: timelineClipSource(document.sources, clip)?.name ?? null, webTitle }, t);
}

/**
 * A clip by kind, name, time and state; whole when `full`, otherwise with its name and text cut short.
 * @param clip - The clip as it plays.
 * @param source - What the read is given.
 * @param full - Whether it goes in full, with its frames and whole text.
 * @returns The entry.
 * @throws {never} Never.
 */
function clipEntry(clip: TimelineClip, source: TimelineReadSource, full: boolean): Entry {
  const { document, web, t } = source;
  const fps = document.settings.fps;
  const view = clip.kind === 'web-animation' ? webClipView(clip, web, t) : undefined;
  const name = timelineClipNameOf(clip, document, web, t);
  const end = clip.startFrame + clip.durationFrames;
  const entry: Entry = {
    id: clip.id,
    kind: timelineClipKind(clip),
    name: full ? name : cutText(name, BRIEF_TEXT),
    seconds: [secondsOf(clip.startFrame, fps), secondsOf(end, fps)],
  };
  if (full) entry.frames = [clip.startFrame, end];
  if (clip.kind === 'text') entry.text = full ? clip.text.body : cutText(clip.text.body, BRIEF_TEXT);
  if (clip.kind === 'upload') entry.status = source.uploadState(clip);
  if (view !== undefined && view.state !== 'ready') entry.status = view.state === 'unresolved' ? 'unavailable' : view.status;
  if (clip.id === source.selectedClipId) entry.selected = true;
  return entry;
}

/**
 * Why a stored clip is not on screen.
 * @param document - The stored document.
 * @param clip - The clip.
 * @returns The reason.
 * @throws {never} Never.
 */
function hiddenReason(document: TimelineDocumentV1, clip: TimelineClip): string {
  if (!Object.hasOwn(document.tracks, clip.trackId)) return 'no_track';
  return isPresentableTimelineClip(document, clip) ? 'nothing_to_play' : 'missing_source';
}

/**
 * Read a Timeline into at most `max` characters.
 * @param source - What it is read from.
 * @param max - How many characters may go.
 * @param span - The seconds to read; the whole Timeline when absent.
 * @returns The content, its length in full and how far the listing went.
 * @throws {never} Never.
 */
export function readTimeline(source: TimelineReadSource, max: number, span?: SecondsSpan): TimelineRead {
  const { document, web, t } = source;
  const fps = document.settings.fps;
  const arranged = arrangeTimelineClips(document, web);
  const shown = Object.values(arranged);
  const lastFrame = Math.max(0, ...shown.map((clip) => clip.startFrame + clip.durationFrames));
  const fromFrame = span === undefined ? 0 : (span.from * fps.num) / fps.den;
  const toFrame = span?.to === undefined ? Infinity : (span.to * fps.num) / fps.den;
  /**
   * Whether a clip plays in the span read.
   * @param clip - The clip.
   * @returns True when it does.
   */
  const inSpan = (clip: TimelineClip): boolean => clip.startFrame + clip.durationFrames > fromFrame && clip.startFrame < toFrame;
  /**
   * Clips by start, ties by id.
   * @param a - One clip.
   * @param b - The other.
   * @returns Negative when `a` comes first.
   */
  const byStart = (a: TimelineClip, b: TimelineClip): number => a.startFrame - b.startFrame || compareTimelineIds(a.id, b.id);
  const tracks = timelineTrackLabels(document.tracks, t).reverse().map(({ id, label }) => ({
    id, name: label, all: shown.filter((clip) => clip.trackId === id).sort(byStart),
  }));
  const listed = tracks.flatMap((track) => track.all).filter(inSpan).sort(byStart);
  const notShown = [
    ...Object.values(document.clips).filter((clip) => arranged[clip.id] === undefined).map((clip) => ({ id: clip.id, reason: hiddenReason(document, clip) })),
    ...source.damaged.map((id) => ({ id, reason: 'damaged' })),
  ];
  const head = {
    frame: { width: document.settings.width, height: document.settings.height, fps: ms(fps.num / fps.den) },
    duration: { seconds: secondsOf(lastFrame, fps), frames: lastFrame },
  };

  /**
   * The content with these clips, in full or brief.
   * @param keep - The clips to list.
   * @param full - Whether each goes in full.
   * @returns The JSON.
   * @throws {never} Never.
   */
  const write = (keep: ReadonlySet<TimelineClip>, full: boolean): string => JSON.stringify({
    ...head,
    tracks: tracks.map((track) => {
      const gaps = gapsOf(track.all).filter(([from, to]) => to > fromFrame && from < toFrame);
      return {
        name: track.name,
        id: track.id,
        ...(full && gaps.length > 0 ? { gaps: gaps.map(([from, to]) => [secondsOf(from, fps), secondsOf(to, fps)]) } : {}),
        clips: track.all.filter((clip) => keep.has(clip)).map((clip) => (full ? fullEntry(clip, track.all, source) : clipEntry(clip, source, false))),
      };
    }),
    ...(notShown.length > 0 ? { not_shown: notShown } : {}),
  });

  const every = new Set(listed);
  const whole = write(every, true);
  const counted = { clips_total: listed.length };
  if (whole.length <= max) return { content: whole, total: whole.length, record: { detail: 'full', ...counted, clips_listed: listed.length } };
  const brief = write(every, false);
  if (brief.length <= max) return { content: brief, total: whole.length, record: { detail: 'brief', ...counted, clips_listed: listed.length } };
  // The most clips, earliest first, whose brief listing fits; a longer prefix is never shorter.
  let low = 0;
  let high = listed.length - 1;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (write(new Set(listed.slice(0, mid)), false).length <= max) low = mid;
    else high = mid - 1;
  }
  const until = listed[low];
  const kept = write(new Set(listed.slice(0, low)), false);
  return {
    // Past the limit only when not even the tracks fit; it then goes empty, as a canvas does (`fitCanvasContent`).
    content: kept.length <= max ? kept : '',
    total: whole.length,
    record: {
      detail: 'brief', ...counted, clips_listed: low,
      // Rounded down, so reading on from it never starts after the clip it names.
      ...(until === undefined ? {} : { listed_until_seconds: secondsOf(until.startFrame, fps, Math.floor) }),
    },
  };
}
