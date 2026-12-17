// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * A Timeline as the Agent reads it (inner#1451 design 5.2, 5.4): tracks top
 * to bottom under the names the screen gives them, each clip at the length it
 * plays with its time, what part of its material it uses, its sound, its place
 * in the frame and its state; clips the screen does not show are named apart.
 * Over the limit every clip goes brief, then the listing stops at a second the
 * model can read on from.
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { setLocale, sharedSpaceSchema, t, type TimelineClip, type TimelineDocumentV1, type TimelineSource, type TimelineWebResolution } from '@breatic/shared';

import { readTimeline, type TimelineReadSource } from '@web/pages/project/chat/timeline-read';

const FPS = { num: 24, den: 1 };
const FRAME = { width: 1920, height: 1080 };
const IDENTITY = { frameX: 0, frameY: 0, scaleX: 1, scaleY: 1, rotation: 0 };
const EMPTY_WEB: TimelineWebResolution = { sources: {}, executions: {} };

/**
 * A registered video or sound of this many seconds.
 * @param id - Its id.
 * @param kind - Video or sound.
 * @param seconds - Its length.
 * @returns The source.
 */
function media(id: string, kind: 'video' | 'audio', seconds: number): TimelineSource {
  const common = { id, url: `https://assets.example.com/${id}.${kind === 'video' ? 'mp4' : 'mp3'}`, name: `${id}.${kind === 'video' ? 'mp4' : 'mp3'}`, timebase: FPS, extentFrames: seconds * 24, durationSeconds: String(seconds), durationOrigin: 'registered' };
  return (kind === 'video'
    ? { ...common, kind, coverUrl: null, mimeType: 'video/mp4', width: 1920, height: 1080 }
    : { ...common, kind, mimeType: 'audio/mpeg' }) as unknown as TimelineSource;
}

/** A registered picture. */
const PICTURE = { id: 'p1', kind: 'image', url: 'https://assets.example.com/p1.png', name: 'p1.png', mimeType: 'image/png', width: 800, height: 600 } as unknown as TimelineSource;

/**
 * A clip placed on a track, in seconds.
 * @param id - Its id.
 * @param trackId - Its track.
 * @param from - Its start, in seconds.
 * @param length - How long it plays, in seconds.
 * @param fields - Kind and kind-specific fields.
 * @returns The clip.
 */
function clip(id: string, trackId: string, from: number, length: number, fields: Record<string, unknown>): TimelineClip {
  return { id, trackId, startFrame: from * 24, sourceInFrame: 0, durationFrames: length * 24, rate: { num: 1, den: 1 }, gain: 1, mute: false, transform: IDENTITY, ...fields } as unknown as TimelineClip;
}

/**
 * A document holding these clips and sources on the main track and one more.
 * @param clips - The clips.
 * @param sources - The sources.
 * @returns The document.
 */
function documentOf(clips: TimelineClip[], sources: TimelineSource[] = []): TimelineDocumentV1 {
  return {
    schemaVersion: 3,
    settings: { ...FRAME, fps: FPS },
    tracks: { 'visual-1': { id: 'visual-1', order: 0 }, v2: { id: 'v2', order: 1 }, v3: { id: 'v3', order: 2 } },
    clips: Object.fromEntries(clips.map((c) => [c.id, c])),
    sources: Object.fromEntries(sources.map((s) => [s.id, s])),
  } as unknown as TimelineDocumentV1;
}

/**
 * What the read is given.
 * @param document - The stored document.
 * @param over - Anything else to set.
 * @returns The source.
 */
function sourceOf(document: TimelineDocumentV1, over: Partial<TimelineReadSource> = {}): TimelineReadSource {
  return { document, damaged: [], web: EMPTY_WEB, uploadState: () => 'unfinished', selectedClipId: null, t, ...over };
}

type Read = { frame: unknown; duration: { seconds: number; frames: number }; tracks: Array<{ name: string; id: string; gaps?: number[][]; clips: Array<Record<string, unknown>> }>; not_shown?: Array<{ id: string; reason: string }> };

/**
 * Read and parse the content.
 * @param source - What the read is given.
 * @param max - The limit.
 * @param seconds - A span to read.
 * @returns The parsed content, and the rest of the result.
 */
function read(source: TimelineReadSource, max = 100_000, seconds?: { from: number; to?: number }): { body: Read; result: ReturnType<typeof readTimeline> } {
  const result = readTimeline(source, max, seconds);
  return { body: JSON.parse(result.content) as Read, result };
}

/**
 * One clip of the read by id.
 * @param body - The parsed content.
 * @param id - The clip.
 * @returns Its entry.
 */
function entryOf(body: Read, id: string): Record<string, unknown> | undefined {
  return body.tracks.flatMap((track) => track.clips).find((c) => c.id === id);
}

beforeEach(() => { setLocale('en'); });
afterEach(() => { setLocale('en'); });

describe('the frame, the length and the tracks', () => {
  it('says the frame size, the rate and the length the Timeline plays', () => {
    const { body } = read(sourceOf(documentOf([clip('a', 'visual-1', 0, 12, { kind: 'video', sourceId: 's1' })], [media('s1', 'video', 20)])));

    expect(body.frame).toEqual({ width: 1920, height: 1080, fps: 24 });
    expect(body.duration).toEqual({ seconds: 12, frames: 288 });
  });

  it('lists every track top to bottom under the name the screen gives it, an empty one too', () => {
    const { body } = read(sourceOf(documentOf([])));

    expect(body.tracks.map((track) => [track.id, track.name])).toEqual([['v3', 'Track 3'], ['v2', 'Track 2'], ['visual-1', 'Main track']]);
    expect(body.tracks.every((track) => track.clips.length === 0)).toBe(true);
  });

  it('says an empty Timeline is empty', () => {
    const { body, result } = read(sourceOf(documentOf([])));

    expect(body.duration).toEqual({ seconds: 0, frames: 0 });
    expect(result.record).toEqual({ detail: 'full', clips_total: 0, clips_listed: 0 });
  });

  it('names the tracks in the user\'s language', () => {
    setLocale('zh-CN');
    const { body } = read(sourceOf(documentOf([])));

    expect(body.tracks.at(-1)?.name).toBe('主轨');
  });
});

describe('each clip', () => {
  it('goes by the name the track shows, with its time in seconds and frames', () => {
    const { body } = read(sourceOf(documentOf([clip('a', 'visual-1', 2, 10, { kind: 'video', sourceId: 's1' })], [media('s1', 'video', 20)])));

    expect(entryOf(body, 'a')).toMatchObject({ kind: 'video', name: 's1.mp4', seconds: [2, 12], frames: [48, 288] });
  });

  it('gives a video or a sound its address, the seconds of it used and its length, leaving out a normal speed, volume and place', () => {
    const doc = documentOf([clip('a', 'visual-1', 0, 4, { kind: 'video', sourceId: 's1', sourceInFrame: 48 })], [media('s1', 'video', 20)]);
    const entry = entryOf(read(sourceOf(doc)).body, 'a');

    expect(entry?.source).toEqual({ url: 'https://assets.example.com/s1.mp4', seconds: [2, 6], length: 20 });
    for (const field of ['speed', 'volume', 'muted', 'placement']) expect(entry).not.toHaveProperty(field);
  });

  it('says a speed, a volume in percent, a mute and a place in the frame when they are not the default', () => {
    const doc = documentOf([clip('a', 'visual-1', 0, 4, {
      kind: 'video', sourceId: 's1', rate: { num: 2, den: 1 }, gain: 0.8, mute: true,
      transform: { frameX: 0.1, frameY: -0.05, scaleX: 0.5, scaleY: 0.5, rotation: 15 },
    })], [media('s1', 'video', 20)]);
    const entry = entryOf(read(sourceOf(doc)).body, 'a');

    expect(entry).toMatchObject({ volume: 80, muted: true, placement: { x: 192, y: -54, scale_x: 50, scale_y: 50, rotation: 15 } });
    expect((entry?.source as Record<string, unknown>).speed).toBe(2);
    expect((entry?.source as Record<string, unknown>).seconds).toEqual([0, 8]);
  });

  it('gives a picture its address only', () => {
    const entry = entryOf(read(sourceOf(documentOf([clip('p', 'v2', 0, 3, { kind: 'image', sourceId: 'p1' })], [PICTURE]))).body, 'p');

    expect(entry?.source).toEqual({ url: 'https://assets.example.com/p1.png' });
  });

  it('gives a text its words and its size in pixels of the frame', () => {
    const entry = entryOf(read(sourceOf(documentOf([clip('x', 'v3', 0, 3, { kind: 'text', text: { body: 'Summer is here\nline two', size: 0.1 } })]))).body, 'x');

    expect(entry).toMatchObject({ kind: 'text', name: 'Summer is here', text: 'Summer is here\nline two', text_size: 108 });
  });

  it('gives a web copy the seconds of the animation it plays and its length, and no address', () => {
    const web: TimelineWebResolution = {
      sources: { r1: { executionId: 'e1', spaceId: 'm1', origin: 'web_animation_space', kind: 'web_animation_create', request: 'Logo slides in', durationFrames: 240, fps: FPS, viewport: FRAME } },
      executions: {},
    } as unknown as TimelineWebResolution;
    const doc = documentOf([clip('w', 'v2', 0, 4, { kind: 'web-animation', sourceInFrame: 96, contentBinding: { baseSourceResultId: 'r1', operationId: null } })]);
    const entry = entryOf(read(sourceOf(doc, { web })).body, 'w');

    expect(entry?.source).toEqual({ seconds: [4, 8], length: 10 });
    expect(JSON.stringify(entry)).not.toContain('http');
  });

  it('marks the clip the user has selected', () => {
    const doc = documentOf([clip('a', 'visual-1', 0, 4, { kind: 'video', sourceId: 's1' }), clip('b', 'visual-1', 4, 4, { kind: 'video', sourceId: 's1' })], [media('s1', 'video', 20)]);
    const { body } = read(sourceOf(doc, { selectedClipId: 'b' }));

    expect(entryOf(body, 'b')?.selected).toBe(true);
    expect(entryOf(body, 'a')).not.toHaveProperty('selected');
  });
});

describe('what lies between and under clips', () => {
  it('names the gaps on a track, from the start to its first clip as well', () => {
    const doc = documentOf([clip('a', 'visual-1', 2, 10, { kind: 'video', sourceId: 's1' }), clip('b', 'visual-1', 14, 4, { kind: 'video', sourceId: 's1' })], [media('s1', 'video', 20)]);
    const main = read(sourceOf(doc)).body.tracks.find((track) => track.id === 'visual-1');

    expect(main?.gaps).toEqual([[0, 2], [12, 14]]);
  });

  it('says which seconds of a clip a later clip on its track covers, which are neither seen nor heard', () => {
    const doc = documentOf([clip('a', 'v2', 0, 10, { kind: 'video', sourceId: 's1' }), clip('b', 'v2', 4, 2, { kind: 'image', sourceId: 'p1' })], [media('s1', 'video', 20), PICTURE]);
    const { body } = read(sourceOf(doc));

    expect(entryOf(body, 'a')?.covered).toEqual([[4, 6]]);
    expect(entryOf(body, 'b')).not.toHaveProperty('covered');
  });
});

describe('clips that are not ready or not shown', () => {
  it('says the state the screen shows for an upload placeholder', () => {
    const upload = (id: string): TimelineClip => clip(id, 'v2', 0, 3, { kind: 'upload', upload: { uploadId: `u-${id}`, name: `${id}.mp4`, kind: 'video', durationSeconds: 3 } });
    const states = { 'u-a': 'uploading', 'u-b': 'failed', 'u-c': 'unfinished' } as const;
    const doc = documentOf([upload('a'), upload('b'), upload('c')]);
    const { body } = read(sourceOf(doc, { uploadState: (c) => states[c.upload.uploadId as keyof typeof states] }));

    expect(entryOf(body, 'a')).toMatchObject({ kind: 'video', name: 'a.mp4', status: 'uploading' });
    expect(entryOf(body, 'b')?.status).toBe('failed');
    expect(entryOf(body, 'c')?.status).toBe('unfinished');
  });

  it('says a web copy whose result cannot be resolved is unavailable', () => {
    const doc = documentOf([clip('w', 'v2', 0, 4, { kind: 'web-animation', contentBinding: { baseSourceResultId: 'gone', operationId: null } })]);

    expect(entryOf(read(sourceOf(doc)).body, 'w')?.status).toBe('unavailable');
  });

  it('names apart the clips the screen does not show, and why, while the rest reads on', () => {
    const doc = documentOf([clip('a', 'visual-1', 0, 4, { kind: 'video', sourceId: 'missing' }), clip('b', 'visual-1', 4, 4, { kind: 'video', sourceId: 's1' })], [media('s1', 'video', 20)]);
    const { body } = read(sourceOf(doc, { damaged: ['z'] }));

    expect(body.not_shown).toEqual(expect.arrayContaining([{ id: 'a', reason: 'missing_source' }, { id: 'z', reason: 'damaged' }]));
    expect(entryOf(body, 'a')).toBeUndefined();
    expect(entryOf(body, 'b')).toBeDefined();
  });
});

/**
 * A long Timeline: one clip after another on the main track.
 * @param count - How many clips.
 * @returns The read source.
 */
function longTimeline(count: number): TimelineReadSource {
  const clips = Array.from({ length: count }, (_, i) => clip(`c${String(i).padStart(4, '0')}`, 'visual-1', i * 2, 2, { kind: 'video', sourceId: 's1' }));
  return sourceOf(documentOf(clips, [media('s1', 'video', 20)]));
}

describe('a Timeline longer than the limit', () => {
  it('goes whole when it fits', () => {
    const { result } = read(longTimeline(3));

    expect(result.record).toEqual({ detail: 'full', clips_total: 3, clips_listed: 3 });
    expect(result.total).toBe(result.content.length);
  });

  it('lists every clip briefly, by name and time, before leaving any out', () => {
    const whole = readTimeline(longTimeline(40), 1_000_000);
    const { body, result } = read(longTimeline(40), whole.content.length - 1);

    expect(result.record).toEqual({ detail: 'brief', clips_total: 40, clips_listed: 40 });
    expect(result.total).toBe(whole.content.length);
    for (const entry of body.tracks.flatMap((track) => track.clips)) {
      expect(Object.keys(entry).sort()).toEqual(['id', 'kind', 'name', 'seconds']);
    }
  });

  it('stops the listing at the start of the first clip left out, which the model reads on from', () => {
    const { body, result } = read(longTimeline(400), 6_000);
    const listed = body.tracks.flatMap((track) => track.clips);

    expect(result.content.length).toBeLessThanOrEqual(6_000);
    expect(result.record.clips_listed).toBe(listed.length);
    expect(result.record.clips_listed).toBeLessThan(400);
    expect(result.record.listed_until_seconds).toBe(listed.length * 2);
  });

  it('reads every clip when the model reads on from where each listing stopped', () => {
    fc.assert(fc.property(fc.integer({ min: 1, max: 300 }), fc.integer({ min: 2_000, max: 20_000 }), (count, max) => {
      const source = longTimeline(count);
      const seen = new Set<string>();
      let from: number | undefined;
      for (let round = 0; round < count + 1; round += 1) {
        const result = readTimeline(source, max, from === undefined ? undefined : { from });
        expect(result.content.length).toBeLessThanOrEqual(max);
        for (const entry of (JSON.parse(result.content) as Read).tracks.flatMap((track) => track.clips)) seen.add(String(entry.id));
        if (result.record.listed_until_seconds === undefined) break;
        from = result.record.listed_until_seconds;
      }
      expect(seen.size).toBe(count);
    }), { numRuns: 40 });
  });
});

describe('a span of seconds', () => {
  it('lists only the clips that play in it, and counts only those', () => {
    const { body, result } = read(longTimeline(10), 100_000, { from: 5, to: 9 });

    expect(body.tracks.flatMap((track) => track.clips).map((c) => c.id)).toEqual(['c0002', 'c0003', 'c0004']);
    expect(result.record).toEqual({ detail: 'full', clips_total: 3, clips_listed: 3 });
  });

  it('runs to the end when it names no end', () => {
    const { body } = read(longTimeline(10), 100_000, { from: 17 });

    expect(body.tracks.flatMap((track) => track.clips).map((c) => c.id)).toEqual(['c0008', 'c0009']);
  });
});

describe('a Timeline read with little or no room left (implementation adversary round 1)', () => {
  /**
   * Whether a read goes as the page sends it: the schema takes its listing record.
   * @param result - The read.
   * @returns True when a read Space carrying it parses.
   */
  const sendable = (result: ReturnType<typeof readTimeline>): boolean => sharedSpaceSchema.safeParse({
    id: 't1', name: 'Cut', kind: 'timeline', state: 'read', content: result.content, total_chars: result.total, timeline: result.record,
  }).success;

  it('never goes past the room it is given, even with none', () => {
    fc.assert(fc.property(fc.integer({ min: 0, max: 300 }), fc.integer({ min: 0, max: 20_000 }), (count, max) => {
      const result = readTimeline(longTimeline(count), max);
      expect(result.content.length).toBeLessThanOrEqual(max);
      expect(sendable(result)).toBe(true);
    }), { numRuns: 60 });
  });

  it('says where to read on from only when a clip was left out', () => {
    const empty = readTimeline(sourceOf(documentOf([])), 0);
    expect(empty.record).toEqual({ detail: 'brief', clips_total: 0, clips_listed: 0 });
    const none = readTimeline(longTimeline(10), 0);
    expect(none.record).toMatchObject({ clips_total: 10, clips_listed: 0, listed_until_seconds: 0 });
  });

  it('cuts a text clip\'s name, its first line, as short as its words when brief', () => {
    const line = 'x'.repeat(500);
    const clips = Array.from({ length: 30 }, (_, i) => clip(`t${String(i).padStart(3, '0')}`, 'v2', i * 3, 3, { kind: 'text', text: { body: line, size: 0.1 } }));
    const source = sourceOf(documentOf(clips));
    const whole = readTimeline(source, 1_000_000);
    const { body } = read(source, whole.content.length - 1);
    for (const entry of body.tracks.flatMap((track) => track.clips)) {
      expect(String(entry.name).length).toBeLessThan(100);
      expect(String(entry.text).length).toBeLessThan(100);
    }
  });
});

describe('a web copy whose animation is not resolved (implementation adversary round 3)', () => {
  it('says nothing of the part of the animation it plays, since only the animation knows its own rate', () => {
    const doc = documentOf([clip('w', 'v2', 0, 4, { kind: 'web-animation', sourceInFrame: 48, contentBinding: { baseSourceResultId: 'gone', operationId: null } })]);
    const entry = entryOf(read(sourceOf(doc)).body, 'w');

    expect(entry?.status).toBe('unavailable');
    expect(entry).not.toHaveProperty('source');
  });
});

describe('the rest of what a clip can be (audit)', () => {
  const resolved: TimelineWebResolution = {
    sources: { r1: { executionId: 'e1', spaceId: 'm1', origin: 'web_animation_space', kind: 'web_animation_create', request: 'Logo slides in', durationFrames: 240, fps: FPS, viewport: FRAME } },
    executions: {},
  } as unknown as TimelineWebResolution;

  it('gives a web copy played faster its speed', () => {
    const doc = documentOf([clip('w', 'v2', 0, 2, { kind: 'web-animation', rate: { num: 2, den: 1 }, contentBinding: { baseSourceResultId: 'r1', operationId: null } })]);
    const entry = entryOf(read(sourceOf(doc, { web: resolved })).body, 'w');

    expect(entry?.source).toEqual({ seconds: [0, 4], length: 10, speed: 2 });
  });

  it('says the state of a web copy whose run is still going', () => {
    const web = {
      sources: {},
      executions: { op1: { executionId: 'op1', request: 'Logo slides in', status: 'running', phase: 'writing', failureReason: null, acceptedDurationFrames: 96, fps: FPS, viewport: FRAME } },
    } as unknown as TimelineWebResolution;
    const doc = documentOf([clip('w', 'v2', 0, 4, { kind: 'web-animation', contentBinding: { baseSourceResultId: null, operationId: 'op1' } })]);

    expect(entryOf(read(sourceOf(doc, { web })).body, 'w')?.status).toBe('running');
  });

  it('names apart a clip on a track that is gone, and one whose material has nothing left to play', () => {
    const doc = documentOf(
      [clip('a', 'gone', 0, 4, { kind: 'video', sourceId: 's1' }), clip('b', 'visual-1', 0, 4, { kind: 'video', sourceId: 's1', sourceInFrame: 480 })],
      [media('s1', 'video', 20)],
    );
    const { body } = read(sourceOf(doc));

    expect(body.not_shown).toEqual(expect.arrayContaining([{ id: 'a', reason: 'no_track' }, { id: 'b', reason: 'nothing_to_play' }]));
  });
});
