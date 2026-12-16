// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The attachment an assignment sends (inner#2413 design 3.1, 3.2): `annotationChip(source, space)` turns a canvas sticky, a
 * media annotation thread or a Document comment thread into an `annotation` chip whose snapshot says which Space,
 * where in it (`AnnotationTarget`), what it quotes, every live comment with its author's name and time (mentions read
 * as "@name"), whether the thread is resolved, and `assigned: true`. It parses as `chatAttachedChipSchema` does.
 *
 * Source shape assumed (the design names only `annotationChip(source)`): one object per kind, discriminated by
 * `surface` as `AnnotationTarget` is, carrying `nameOf(userId)` for authors' names, and
 * - `canvas-sticky`: `nodeId` and `sticky` (the `AnnotationNodeView` the sticky draws);
 * - `canvas-media`: `nodeId`, `thread` (BlockNote `ThreadData`), `anchor` (where it points) and `quote` (its time, as the card shows it);
 * - `document`: `thread` and `quote` (the commented words or media, as the card shows it).
 * A comment's `at` may be epoch ms or ISO text; these cases read it through `new Date(at)`.
 */
import { describe, expect, it } from 'vitest';

import { bodyFromMentionText, chatAttachedChipSchema, mentionMarkdown } from '@breatic/shared';
import type { ThreadData } from '@blocknote/core/comments';
import type { AnnotationNodeView } from '@web/data/yjs/node-view';
import { annotationChip } from '@web/features/annotation-assign/annotation-chip';

const ANN = '11111111-1111-4111-8111-111111111111';
const BO = '22222222-2222-4222-8222-222222222222';
const NAMES: Record<string, string> = { [ANN]: 'Ann', [BO]: 'Bo' };
const nameOf = (userId: string): string => NAMES[userId] ?? '';

/** One comment of a thread, as BlockNote holds it. */
function comment(id: string, userId: string, text: string, at: number, deleted = false): ThreadData['comments'][number] {
  return {
    type: 'comment',
    id,
    userId,
    createdAt: new Date(at),
    updatedAt: new Date(at),
    reactions: [],
    metadata: undefined,
    body: bodyFromMentionText(text),
    ...(deleted ? { deletedAt: new Date(at + 1) } : {}),
  } as unknown as ThreadData['comments'][number];
}

/** A thread with its comments. */
function thread(id: string, comments: ThreadData['comments'], resolved = false): ThreadData {
  return { type: 'thread', id, createdAt: new Date(1000), updatedAt: new Date(1000), comments, resolved, metadata: undefined } as unknown as ThreadData;
}

const STICKY: AnnotationNodeView = {
  content: `make the sky warmer ${mentionMarkdown(BO, 'Bo')}`,
  createdBy: ANN,
  createdAt: 1_765_000_000_000,
  replies: [{ id: 'r1', content: 'on it', createdBy: BO, createdAt: 1_765_000_060_000 }],
};

/** The snapshot of a chip, as these cases read it. */
interface Snapshot {
  spaceId: string;
  spaceName: string;
  target: unknown;
  assigned: boolean;
  quote?: string;
  comments: Array<{ author: string; text: string; at: number | string }>;
  resolved?: boolean;
}

/**
 * A chip's snapshot.
 * @param chip - The chip.
 * @returns Its snapshot.
 */
function snapshot(chip: { data_snapshot: Record<string, unknown> }): Snapshot {
  return chip.data_snapshot as unknown as Snapshot;
}

const BOARD = { spaceId: 's-canvas', spaceName: 'Board' };
/** Where the media annotation points: a pin on a frame of a video. */
const ANCHOR = { time: { start: 1, end: 3 }, frame: 1, pin: { x: 0.8, y: 0.2 }, marks: [] };

const stickyChip = () => annotationChip({ surface: 'canvas-sticky', nodeId: 'n1', sticky: STICKY, nameOf }, BOARD);
const mediaChip = (resolved = false) =>
  annotationChip({
    surface: 'canvas-media',
    nodeId: 'n2',
    anchor: ANCHOR,
    quote: '0:01.00 – 0:03.00',
    thread: thread('t-media', [comment('c1', ANN, 'cut here', 2000), comment('c2', BO, 'gone', 3000, true), comment('c3', BO, `yes ${mentionMarkdown(ANN, 'Ann')}`, 4000)], resolved),
    nameOf,
  }, BOARD);
const documentChip = (resolved = false) =>
  annotationChip({
    surface: 'document',
    quote: 'the opening line',
    thread: thread('t-doc', [comment('c1', ANN, 'shorter please', 5000)], resolved),
    nameOf,
  }, { spaceId: 's-doc', spaceName: 'Script' });

describe('annotationChip — what every chip is', () => {
  it('is an annotation chip the chat schema takes, for each of the three kinds', () => {
    for (const chip of [stickyChip(), mediaChip(), documentChip()]) {
      expect(chip.type).toBe('annotation');
      expect(chatAttachedChipSchema.safeParse(chip).success).toBe(true);
      expect(snapshot(chip).assigned).toBe(true);
    }
  });

  it('is named after the opening of its first comment, mentions read as "@name"', () => {
    expect(stickyChip().name).toBe('make the sky warmer @Bo');
    expect(mediaChip().name).toBe('cut here');
    expect(documentChip().name).toBe('shorter please');
  });

  it('cuts a long first comment to a short name', () => {
    const long = { ...STICKY, content: 'w'.repeat(400) };
    const chip = annotationChip({ surface: 'canvas-sticky', nodeId: 'n1', sticky: long, nameOf }, BOARD);
    expect(chip.name.length).toBeGreaterThan(0);
    expect(chip.name.length).toBeLessThan(400);
    expect('w'.repeat(400).startsWith(chip.name.replace(/…$/, ''))).toBe(true);
  });

  it('is named within what the server takes, also for words made of emoji', () => {
    for (const count of [127, 128, 140]) {
      const chip = annotationChip({ surface: 'canvas-sticky', nodeId: 'n1', sticky: { ...STICKY, content: '😀'.repeat(count) }, nameOf }, BOARD);
      expect(chatAttachedChipSchema.safeParse(chip).success).toBe(true);
    }
  });

  it('has an annotation- id fixed by where the annotation is, different for each annotation', () => {
    expect(stickyChip().id).toMatch(/^annotation-/);
    expect(stickyChip().id).toBe(stickyChip().id);
    expect(mediaChip().id).toBe(mediaChip().id);
    const all = new Set([stickyChip().id, mediaChip().id, documentChip().id]);
    expect(all.size).toBe(3);
    for (const id of all) expect(id.length).toBeLessThanOrEqual(128);
  });
});

describe('annotationChip — a canvas sticky', () => {
  it('names the Space and points at the sticky', () => {
    const s = snapshot(stickyChip());
    expect(s.spaceId).toBe('s-canvas');
    expect(s.spaceName).toBe('Board');
    expect(s.target).toEqual({ surface: 'canvas-sticky', nodeId: 'n1' });
  });

  it('carries the body and every reply with author names and times, mentions as "@name"', () => {
    const s = snapshot(stickyChip());
    expect(s.comments.map(({ author, text }) => ({ author, text }))).toEqual([
      { author: 'Ann', text: 'make the sky warmer @Bo' },
      { author: 'Bo', text: 'on it' },
    ]);
    expect(s.comments.map((c) => new Date(c.at).getTime())).toEqual([1_765_000_000_000, 1_765_000_060_000]);
  });

  it('quotes nothing and has no resolved state', () => {
    const s = snapshot(stickyChip());
    expect(s.quote ?? '').toBe('');
    expect(s.resolved).toBeUndefined();
  });
});

describe('annotationChip — a media annotation thread', () => {
  it('points at the node and the thread, and quotes where it points', () => {
    const s = snapshot(mediaChip());
    expect(s.target).toEqual({ surface: 'canvas-media', nodeId: 'n2', threadId: 't-media' });
    expect(s.quote).toBe('0:01.00 – 0:03.00');
  });

  it('says where on the medium it points: its time, frame, pin and drawings', () => {
    expect(mediaChip().data_snapshot.anchor).toEqual({ time: { start: 1, end: 3 }, frame: 1, pin: { x: 0.8, y: 0.2 }, marks: [] });
  });

  it('carries every live comment with author names, leaving deleted ones out', () => {
    const s = snapshot(mediaChip());
    expect(s.comments.map(({ author, text }) => ({ author, text }))).toEqual([
      { author: 'Ann', text: 'cut here' },
      { author: 'Bo', text: 'yes @Ann' },
    ]);
    expect(s.comments.map((c) => new Date(c.at).getTime())).toEqual([2000, 4000]);
  });

  it('says whether the thread is resolved', () => {
    expect(snapshot(mediaChip()).resolved).toBe(false);
    expect(snapshot(mediaChip(true)).resolved).toBe(true);
  });
});

describe('annotationChip — a Document comment thread', () => {
  it('points at the thread and quotes the words it is on', () => {
    const s = snapshot(documentChip());
    expect(s.spaceId).toBe('s-doc');
    expect(s.spaceName).toBe('Script');
    expect(s.target).toEqual({ surface: 'document', threadId: 't-doc' });
    expect(s.quote).toBe('the opening line');
  });

  it('carries its comments and resolved state', () => {
    const s = snapshot(documentChip(true));
    expect(s.comments.map(({ author, text }) => ({ author, text }))).toEqual([{ author: 'Ann', text: 'shorter please' }]);
    expect(s.resolved).toBe(true);
  });
});
