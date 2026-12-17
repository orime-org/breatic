// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';

import type { ChatAttachedChip, ModelCatalog, NodeType } from '@breatic/shared';
import type { CanvasNodeView } from '@web/data/yjs/canvas-space';
import { PREVIEW_ROWS, previewOf } from '@web/pages/project/chat/attachment-preview';
import { itemForPick } from '@web/spaces/canvas/attach-nodes';

const file = (type: ChatAttachedChip['type'], snapshot: Record<string, unknown>): ChatAttachedChip => ({
  id: `f-${type}`,
  type,
  name: `x.${type}`,
  data_snapshot: snapshot,
});

const node = (id: string, type: string, data: Record<string, unknown> = {}) => ({
  id,
  type,
  position: { x: 0, y: 0 },
  data: { name: id, ...data },
});

const canvas = (nodes: ReturnType<typeof node>[]): ChatAttachedChip => ({
  id: 'c',
  type: 'canvas',
  name: '',
  data_snapshot: { nodes, edges: [] },
});

describe('previewOf', () => {
  it('previews an uploaded image, video and audio by their address', () => {
    expect(previewOf(file('image', { url: 'https://a/i.png' }))).toEqual({ kind: 'image', src: 'https://a/i.png' });
    expect(previewOf(file('video', { url: 'https://a/v.mp4' }))).toEqual({ kind: 'video', src: 'https://a/v.mp4' });
    expect(previewOf(file('audio', { url: 'https://a/a.mp3' }))).toEqual({ kind: 'audio', src: 'https://a/a.mp3' });
  });

  it('previews an uploaded document by its words', () => {
    expect(previewOf(file('text', { text: 'hello' }))).toEqual({ kind: 'text', text: 'hello' });
  });

  it('has nothing to preview before a file has an address or words', () => {
    expect(previewOf(undefined)).toBeNull();
    expect(previewOf(file('image', {}))).toBeNull();
    expect(previewOf(file('text', { text: '' }))).toBeNull();
  });

  it('previews one media or text node the way its kind previews', () => {
    expect(previewOf(canvas([node('a', 'image', { content: 'https://a/i.png' })]))).toEqual({
      kind: 'image',
      src: 'https://a/i.png',
    });
    expect(previewOf(canvas([node('v', 'video', { content: 'https://a/v.mp4', coverUrl: 'https://a/c.jpg' })]))).toEqual({
      kind: 'video',
      src: 'https://a/v.mp4',
      poster: 'https://a/c.jpg',
    });
    expect(previewOf(canvas([node('m', 'audio', { content: 'https://a/a.mp3' })]))).toEqual({
      kind: 'audio',
      src: 'https://a/a.mp3',
    });
    expect(previewOf(canvas([node('t', 'text', { body: 'script' })]))).toEqual({ kind: 'text', text: 'script' });
  });

  it('lists several nodes as rows with a thumbnail where one exists', () => {
    const preview = previewOf(
      canvas([
        node('g', 'group'),
        node('a', 'image', { content: 'https://a/i.png' }),
        node('v', 'video', { content: 'https://a/v.mp4', coverUrl: 'https://a/c.jpg' }),
        node('t', 'text', { body: 'script' }),
      ]),
    );
    expect(preview).toEqual({
      kind: 'nodes',
      rows: [
        { id: 'g', kind: 'group', name: 'g' },
        { id: 'a', kind: 'image', name: 'a', thumbnail: 'https://a/i.png' },
        { id: 'v', kind: 'video', name: 'v', thumbnail: 'https://a/c.jpg' },
        { id: 't', kind: 'text', name: 't' },
      ],
      more: 0,
    });
  });

  it('lists a single node of another kind as one row', () => {
    expect(previewOf(canvas([node('w', 'web')]))).toEqual({
      kind: 'nodes',
      rows: [{ id: 'w', kind: 'web', name: 'w' }],
      more: 0,
    });
  });

  it('lists at most the row limit and counts the rest', () => {
    const many = Array.from({ length: PREVIEW_ROWS + 3 }, (_, i) => node(`n${i}`, 'text'));
    const preview = previewOf(canvas(many));
    expect(preview?.kind).toBe('nodes');
    if (preview?.kind !== 'nodes') return;
    expect(preview.rows.map((r) => r.id)).toEqual(many.slice(0, PREVIEW_ROWS).map((n) => n.id));
    expect(preview.more).toBe(3);
  });

  it('names an unnamed node by its type', () => {
    const unnamed = { ...node('a', 'image'), data: { name: '' } };
    const preview = previewOf(canvas([unnamed, node('b', 'text')]));
    expect(preview?.kind === 'nodes' && preview.rows[0]?.name).toBe('image');
  });

  it('lists nodes a stored message carries without their data', () => {
    const chip: ChatAttachedChip = {
      id: 'c',
      type: 'canvas',
      name: '',
      data_snapshot: { nodes: [{ id: 'a' }, { id: 'b' }, null, 'x'], edges: [] },
    };
    expect(previewOf(chip)).toEqual({
      kind: 'nodes',
      rows: [
        { id: 'a', kind: '', name: '' },
        { id: 'b', kind: '', name: '' },
      ],
      more: 0,
    });
  });
});

describe('previewOf — an annotation assigned to an Agent', () => {
  it('shows every comment with who wrote it', () => {
    const chip = { id: 'a', type: 'annotation', name: 'warmer', data_snapshot: { comments: [{ author: 'Ann', text: 'warmer' }, { author: 'Bo', text: 'agreed' }] } };
    expect(previewOf(chip as never)).toEqual({ kind: 'text', text: 'Ann: warmer\nBo: agreed' });
  });
});

describe('what the card of a picked piece of the canvas previews', () => {
  const view = (id: string, type: NodeType, data: Record<string, unknown>): CanvasNodeView =>
    ({ id, type, position: { x: 0, y: 0 }, data }) as unknown as CanvasNodeView;
  const doc = new Y.Doc();
  const scriptData = doc.getMap<unknown>('t1');
  const body = new Y.XmlFragment();
  scriptData.set('body', body);
  const line = (text: string): Y.XmlElement => {
    const block = new Y.XmlElement('paragraph');
    block.insert(0, [new Y.XmlText(text)]);
    return block;
  };
  body.insert(0, [line('Line one'), line('Line two')]);
  const graph = {
    nodes: [
      view('t1', 'text', { name: 'Script' }),
      view('a1', 'annotation', { content: 'Check the colours here', replies: [] }),
      view('i1', 'image', { name: 'Cover', content: 'https://cdn.example/c.png' }),
    ],
    edges: [],
  };
  const readers = {
    dataOf: (id: string): Y.Map<unknown> | null => (id === 't1' ? scriptData : null),
    catalog: { image: [], video: [], audio: [], tts: [], three_d: [], total: 0, credit_multiplier: 1 } as unknown as ModelCatalog,
    firstVoiceOf: (): undefined => undefined,
  };
  const pick = (ids: string[]) => previewOf(itemForPick(graph, ids, readers)?.chip);

  it('shows a text node its words', () => {
    expect(pick(['t1'])).toEqual({ kind: 'text', text: 'Line one\nLine two' });
  });

  it('shows a single image node its picture', () => {
    expect(pick(['i1'])).toEqual({ kind: 'image', src: 'https://cdn.example/c.png' });
  });

  it('lists a note under the name its card shows', () => {
    const preview = pick(['a1', 'i1']);
    expect(preview?.kind === 'nodes' && preview.rows.map((r) => r.name)).toEqual(['Check the colours here', 'Cover']);
  });
});
