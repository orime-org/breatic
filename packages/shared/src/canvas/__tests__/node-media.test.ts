// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The six media fields a result puts on a node besides its content (#2184).
 *
 * Collab writes them when a result first lands and the canvas writes them when
 * a history row is restored; both go through this one function, so the same
 * result always leaves the node with the same fields.
 */

import * as Y from 'yjs';
import { describe, expect, it } from 'vitest';

import { missingNodeMedia, NODE_MEDIA_KEYS, nodeMediaEntries, nodeMediaOf, writeNodeMedia } from '@shared/canvas/node-media.js';

/**
 * A node's data map, attached to a document so writes behave as in the app.
 * @param seed - Fields the node already holds.
 * @returns The map.
 */
function nodeData(seed: Record<string, unknown> = {}): Y.Map<unknown> {
  const doc = new Y.Doc();
  const data = doc.getMap<unknown>('data');
  for (const [key, value] of Object.entries(seed)) data.set(key, value);
  return data;
}

const VIDEO = {
  coverUrl: 'https://cdn.example.com/cover.jpg',
  width: 1920,
  height: 1080,
  duration: 5.04,
  mimeType: 'video/mp4',
  size: 734_003,
};

describe('writeNodeMedia', () => {
  it('writes every field the result carries', () => {
    const data = nodeData();

    writeNodeMedia(data, VIDEO);

    expect(data.toJSON()).toEqual({
      coverUrl: 'https://cdn.example.com/cover.jpg',
      mediaWidth: 1920,
      mediaHeight: 1080,
      duration: 5.04,
      mimeType: 'video/mp4',
      size: 734_003,
    });
  });

  it('writes exactly the keys NODE_MEDIA_KEYS names', () => {
    const data = nodeData();

    writeNodeMedia(data, VIDEO);

    expect(Object.keys(data.toJSON()).sort()).toEqual([...NODE_MEDIA_KEYS].sort());
  });

  it('takes away a field the result has no value for', () => {
    const data = nodeData({ coverUrl: 'old.jpg', duration: 9, mediaWidth: 10 });

    writeNodeMedia(data, {
      coverUrl: null,
      width: 640,
      height: 480,
      duration: null,
      mimeType: 'image/png',
      size: 1024,
    });

    expect(data.toJSON()).toEqual({
      mediaWidth: 640,
      mediaHeight: 480,
      mimeType: 'image/png',
      size: 1024,
    });
  });

  it('leaves the fields it does not own alone', () => {
    const data = nodeData({ content: 'https://cdn.example.com/a.mp4', name: 'clip', width: 300 });

    writeNodeMedia(data, VIDEO);

    expect(data.get('content')).toBe('https://cdn.example.com/a.mp4');
    expect(data.get('name')).toBe('clip');
    expect(data.get('width')).toBe(300);
  });
});

describe('nodeMediaOf', () => {
  it('reads back what writeNodeMedia wrote', () => {
    const data = nodeData();
    writeNodeMedia(data, VIDEO);
    expect(nodeMediaOf(data.toJSON() as Record<string, unknown>)).toEqual(VIDEO);
  });

  it('reads a missing or mistyped field as null', () => {
    expect(nodeMediaOf({ coverUrl: 3, mediaWidth: '1920', size: 10 })).toEqual({
      coverUrl: null,
      width: null,
      height: null,
      duration: null,
      mimeType: null,
      size: 10,
    });
  });

  it('reads every key nodeMediaEntries writes', () => {
    const keys = nodeMediaEntries(VIDEO).map(([key]) => key);
    const data = Object.fromEntries(keys.map((key) => [key, key === 'coverUrl' || key === 'mimeType' ? 'x' : 1]));
    expect(Object.values(nodeMediaOf(data)).every((value) => value !== null)).toBe(true);
  });
});

describe('missingNodeMedia', () => {
  const FILE = 'https://cdn.example.com/a.mp4';
  const OTHER = 'https://cdn.example.com/b.mp4';
  const NONE = { coverUrl: null, width: null, height: null, duration: null, mimeType: 'video/mp4', size: 5 };
  /**
   * What is known of an address: everything of the file, nothing of another.
   * @param address - The address.
   * @returns The file's media fields.
   */
  const known = (address: string): typeof VIDEO | undefined => (address === FILE ? VIDEO : undefined);

  it('fills every record of a node that keeps the address: the node, a result cell, a slot and a mini-tool draft input', () => {
    const other = { status: 'done', result: { content: OTHER, ...NONE } };
    const failed = { status: 'failed', reason: 'refused' };
    const draft = {
      version: 1, revision: 'r1', source: { nodeId: 'n', canonicalURL: FILE, mediaInfo: { width: 1, height: 1, duration: 1, mimeType: 'video/mp4' } },
      inputs: [{ inputId: 'i1', url: FILE }, { inputId: 'i2', url: FILE, cover: 'own.png', mediaInfo: { duration: 3 } }, { inputId: 'i3', url: OTHER }],
    };

    expect(Object.fromEntries(missingNodeMedia({
      content: FILE, mimeType: 'video/webm',
      results: [other, failed, { status: 'done', result: { content: FILE, ...NONE } }],
      sourceVideo: { url: FILE }, drivingAudio: { url: FILE, duration: 2 }, leftAudio: { url: OTHER },
      'miniToolDraft:video.lip-sync': draft,
    }, known))).toEqual({
      coverUrl: VIDEO.coverUrl, mediaWidth: 1920, mediaHeight: 1080, duration: 5.04, size: 734_003,
      results: [other, failed, { status: 'done', result: { ...VIDEO, content: FILE, size: 5 } }],
      sourceVideo: { url: FILE, cover: VIDEO.coverUrl, duration: 5.04 },
      drivingAudio: { url: FILE, cover: VIDEO.coverUrl, duration: 2 },
      'miniToolDraft:video.lip-sync': {
        ...draft,
        inputs: [
          { inputId: 'i1', url: FILE, cover: VIDEO.coverUrl, mediaInfo: { width: 1920, height: 1080, duration: 5.04, mimeType: 'video/mp4' } },
          { inputId: 'i2', url: FILE, cover: 'own.png', mediaInfo: { width: 1920, height: 1080, duration: 3, mimeType: 'video/mp4' } },
          { inputId: 'i3', url: OTHER },
        ],
      },
    });
  });

  it('writes nothing where nothing is missing or nothing is known, and leaves values of other shapes alone', () => {
    const odd = { content: OTHER, results: 'x', body: { el: 'doc', children: [] }, styleImages: [FILE], firstFrame: FILE, 'miniToolDraft:video.erase': { version: 2 }, prompt: null };
    expect(missingNodeMedia(odd, known)).toEqual([]);
    expect(missingNodeMedia({ content: FILE, sourceVideo: { url: FILE } }, () => NONE).map(([key]) => key)).toEqual(['mimeType', 'size']);
    const full = Object.fromEntries([['content', FILE], ['sourceVideo', { url: FILE }], ...missingNodeMedia({ content: FILE, sourceVideo: { url: FILE } }, known)]);
    expect(missingNodeMedia(full, known)).toEqual([]);
  });

  it('keeps a mini-tool draft readable: a length of nothing is not written into it', () => {
    const draft = { inputs: [{ inputId: 'i1', url: FILE }] };
    expect(missingNodeMedia({ 'miniToolDraft:video.lip-sync': draft }, () => ({ ...NONE, mimeType: null, duration: 0 }))).toEqual([]);
  });
});
