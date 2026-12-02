// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Which references travel with a submit — the rule both Generate panels read.
 *
 * It began as two copies, character for character down to the sanitiser and
 * its reason, and moved here when the video panel's copy was found (#1927).
 * Tested on its own because it is now the only place either panel decides
 * what reaches the provider. Since #2156 each mentioned row travels in the
 * list of its own kind, under the param the model reads that kind from.
 */

import { resetLocales, setLocale, setLocaleMessages, t as translate, type NodeType, type ReferencePool } from '@breatic/shared';
import { afterEach, describe, it, expect } from 'vitest';

import type { NodeRef, NodeViewOf } from '@web/data/yjs/node-view';
import {
  mentionDurations,
  mentionTokens,
  mentionedReferenceUrls,
  missingReferenceKind,
  poolCounts,
  poolParams,
} from '@web/spaces/canvas/generate/reference-urls';
import { LOCALE_CATALOGS } from '@web/test-utils/locale-catalogs';

/**
 * A canvas node carrying whatever a case needs it to.
 * @param id - Node id.
 * @param type - The node type.
 * @param data - The node's view data.
 * @returns The node the derivation reads.
 */
function node<T extends NodeType>(id: string, type: T, data: NodeViewOf[T]): NodeRef {
  return { id, type, data } as NodeRef;
}

/** An image node with a URL. */
const IMAGE_A = node('a', 'image', { handling: false, content: 'https://cdn/a.png' });
/** A second image node, so order is observable. */
const IMAGE_B = node('b', 'image', { handling: false, content: 'https://cdn/b.png' });
/** A video node. */
const CLIP = node('v', 'video', { handling: false, content: 'https://cdn/v.mp4' });
/** An audio node. */
const TRACK = node('s', 'audio', { handling: false, content: 'https://cdn/s.mp3' });

/**
 * Rail rows for the given source ids, in rail order.
 * @param ids - Source node ids.
 * @returns The minimal rows the derivation reads.
 */
function rows(...ids: string[]): { sourceNodeId: string }[] {
  return ids.map((sourceNodeId) => ({ sourceNodeId }));
}

/**
 * The URLs a set of mentioned rows sends.
 * @param ids - The rows, in rail order.
 * @param mentioned - The ids the prompt mentions.
 * @param nodes - The canvas nodes.
 * @returns The URLs, by kind.
 */
function mentioned(
  ids: string[],
  mentioned: string[],
  nodes: Array<NodeRef>,
): ReturnType<typeof mentionedReferenceUrls> {
  return mentionedReferenceUrls({
    references: rows(...ids),
    atMentioned: new Set(mentioned),
    nodes,
  });
}

describe('mentionedReferenceUrls — rows', () => {
  it('sends the mentioned rows, and only those', () => {
    // Connecting an image offers it; mentioning it uses it. A connected image
    // nobody mentioned must not be paid for in every generation.
    expect(mentioned(['a', 'b'], ['b'], [IMAGE_A, IMAGE_B]).image).toEqual(['https://cdn/b.png']);
  });

  it('keeps rail order, not mention order', () => {
    expect(mentioned(['a', 'b'], ['b', 'a'], [IMAGE_A, IMAGE_B]).image).toEqual([
      'https://cdn/a.png',
      'https://cdn/b.png',
    ]);
  });

  it('sorts each row into the list of its own kind', () => {
    expect(mentioned(['a', 'v', 's'], ['a', 'v', 's'], [IMAGE_A, CLIP, TRACK])).toEqual({
      image: ['https://cdn/a.png'],
      video: ['https://cdn/v.mp4'],
      audio: ['https://cdn/s.mp3'],
    });
  });

  it('sends nothing for a text row, an empty one, a malformed one or a missing one', () => {
    const text = node('t', 'text', { handling: false });
    const empty = node('e', 'image', { handling: false, content: '' });
    const malformed = node('m', 'image', {
      handling: false,
      content: { url: 'x' } as unknown as string,
    });
    expect(
      mentioned(['t', 'e', 'm', 'ghost'], ['t', 'e', 'm', 'ghost'], [text, empty, malformed]),
    ).toEqual({ image: [], video: [], audio: [] });
  });
});

describe('the pool in a task', () => {
  const urls = { image: ['https://cdn/a.png'], video: ['https://cdn/v.mp4'], audio: [] };
  const seedance: ReferencePool = {
    image: { param: 'images', cap: 30 },
    video: { param: 'videos', cap: 10 },
    audio: { param: 'audios', cap: 10 },
  };

  it('sends each kind under the param the model reads it from, and no empty list', () => {
    expect(poolParams(seedance, urls)).toEqual({
      images: ['https://cdn/a.png'],
      videos: ['https://cdn/v.mp4'],
    });
    expect(poolParams({ image: { param: 'elements', cap: 3 } }, urls)).toEqual({
      elements: ['https://cdn/a.png'],
    });
  });

  it('leaves behind a kind the model takes nothing of', () => {
    expect(poolParams({ image: { param: 'images', cap: undefined } }, urls)).toEqual({
      images: ['https://cdn/a.png'],
    });
  });

  it('counts each kind against its own cap', () => {
    expect(poolCounts(seedance, urls)).toEqual([
      { kind: 'image', count: 1, cap: 30 },
      { kind: 'video', count: 1, cap: 10 },
      { kind: 'audio', count: 0, cap: 10 },
    ]);
  });
});

describe('mentionTokens — how each mentioned chip is written into the prompt, by neutral reference provider respells per upstream', () => {
  /** A pool that names its chips per kind, counted from 1. */
  const h3: ReferencePool = {
    image: { param: 'images', cap: 9, mention: '<Picture {n}>' },
    video: { param: 'videos', cap: 3, mention: '<Video {n}>' },
  };
  const nodes = [IMAGE_A, IMAGE_B, CLIP, TRACK];

  it('numbers each kind on its own, in rail order, the way the lists are sent', () => {
    // The rail reads a, v, b: pictures are counted apart from clips, and the
    // number is the place in the list that goes to the vendor.
    const tokens = mentionTokens(h3, {
      references: rows('a', 'v', 'b'),
      atMentioned: new Set(['b', 'v', 'a']),
      nodes,
    });
    expect(tokens).toEqual({
      a: '{{ref:images:1}}',
      v: '{{ref:videos:1}}',
      b: '{{ref:images:2}}',
    });
  });

  it('writes the same reference whatever the model spells its mentions as, counted from 1', () => {
    const gemini: ReferencePool = { image: { param: 'images', cap: 10, mention: '<IMAGE_REF_{i}>' } };
    const tokens = mentionTokens(gemini, {
      references: rows('a', 'b'),
      atMentioned: new Set(['a', 'b']),
      nodes,
    });
    expect(tokens).toEqual({ a: '{{ref:images:1}}', b: '{{ref:images:2}}' });
  });

  it('writes nothing for what is not sent: unmentioned, not taken, or unnamed', () => {
    // A row nobody mentioned skips its number; the track is a kind this model
    // takes nothing of; the clip travels but its model names no spelling.
    const quiet: ReferencePool = {
      image: { param: 'images', cap: undefined, mention: 'image {n}' },
      video: { param: 'videos', cap: undefined, mention: undefined },
    };
    const tokens = mentionTokens(quiet, {
      references: rows('a', 'b', 'v', 's'),
      atMentioned: new Set(['b', 'v', 's']),
      nodes,
    });
    expect(tokens).toEqual({ b: '{{ref:images:1}}' });
  });
});

describe('mentionDurations — how long the mentioned clips and tracks run', () => {
  const pool: ReferencePool = {
    image: { param: 'images', cap: undefined },
    video: { param: 'videos', cap: undefined },
    audio: { param: 'audios', cap: undefined },
  };
  const clip = (id: string, duration?: number): NodeRef =>
    node(id, 'video', { handling: false, content: `https://cdn/${id}.mp4`, duration });
  const track = (id: string, duration?: number): NodeRef =>
    node(id, 'audio', { handling: false, content: `https://cdn/${id}.mp3`, duration });

  it('lists each kind\'s lengths in the order its files are sent, under its param', () => {
    const durations = mentionDurations(pool, {
      references: rows('v2', 'a', 'v1', 's'),
      atMentioned: new Set(['v1', 'v2', 'a', 's']),
      nodes: [clip('v1', 4), clip('v2', 9.5), IMAGE_A, track('s', 12)],
    });
    expect(durations).toEqual({ videos: [9.5, 4], audios: [12] });
  });

  it('leaves out a kind while any of its files has no known length', () => {
    // A partial list would be priced as if the unknown clip were free.
    const durations = mentionDurations(pool, {
      references: rows('v1', 'v2'),
      atMentioned: new Set(['v1', 'v2']),
      nodes: [clip('v1', 4), clip('v2')],
    });
    expect(durations).toEqual({});
  });
});

describe('the reference a refusal asks for', () => {
  const pool: ReferencePool = {
    image: { param: 'images', cap: 6 },
    video: { param: 'videos', cap: 3 },
    audio: { param: 'audios', cap: 3 },
  };

  it('names the one kind a single param or a one-kind group needs', () => {
    expect(missingReferenceKind(pool, ['videos'])).toBe('video');
    expect(missingReferenceKind(pool, ['images', 'style_images'])).toBe('image');
  });

  it('asks for an image or a video when audio does not count, as on Seedance 2.0 Fast', () => {
    expect(missingReferenceKind(pool, ['images', 'videos', 'style_images'])).toBe('imageOrVideo');
  });

  it('asks for any reference when every kind counts, or the params are not the pool', () => {
    expect(missingReferenceKind(pool, ['images', 'videos', 'audios', 'style_images'])).toBe('other');
    expect(missingReferenceKind(pool, ['image'])).toBe('other');
    expect(missingReferenceKind(pool, [])).toBe('other');
  });
});

describe('the missing-reference sentence', () => {
  afterEach(() => resetLocales());

  it.each(LOCALE_CATALOGS)('%s names an image or a video in its own words', (tag, catalog) => {
    setLocaleMessages(tag, catalog as Record<string, unknown>);
    setLocale(tag);
    const key = 'canvas.generatePanel.errorNoReferenceMention';
    const either = translate(key, { kind: 'imageOrVideo' });
    expect(either, tag).not.toBe(translate(key, { kind: 'other' }));
    expect(either, tag).not.toMatch(/[{}]/);
  });
});
