// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * inner#2226 — what a batch download takes from a selection and what each
 * file is called inside the zip.
 */

import { describe, it, expect } from 'vitest';

import {
  archivePartName,
  extensionForType,
  planDownload,
  safeFileName,
  startsNewPart,
  uniqueName,
  zipName,
} from '@web/spaces/canvas/batch-download';
import type { ClipboardNode } from '@web/spaces/canvas/node-clipboard';

const PNG = 'https://assets.example.com/image/2026-11-29/a1.png';
const MP4 = 'https://assets.example.com/video/2026-11-29/v1.mp4';
const BARE = 'https://assets.example.com/audio/2026-11-29/no-extension';

/**
 * A text body snapshot holding these lines.
 * @param lines - One paragraph per line.
 * @returns The snapshot.
 */
function body(...lines: string[]): unknown {
  return {
    $y: 'xml',
    children: lines.map((line) => ({ el: 'paragraph', attrs: {}, children: [{ text: [{ insert: line }] }] })),
  };
}

/**
 * A captured node.
 * @param id - Its id.
 * @param type - Its type.
 * @param x - Its left.
 * @param y - Its top.
 * @param data - Its data.
 * @returns The node.
 */
function node(id: string, type: ClipboardNode['type'], x: number, y: number, data: Record<string, unknown> = {}): ClipboardNode {
  return { id, type, position: { x, y }, height: 100, data };
}

describe('planDownload — which nodes become files', () => {
  it('takes media with content and text with words, in reading order', () => {
    const files = planDownload([
      node('v', 'video', 400, 0, { name: 'Shot 2', content: MP4 }),
      node('i', 'image', 0, 0, { name: 'Shot 1', content: PNG }),
      node('t', 'text', 0, 300, { name: 'Voice', body: body('Morning.', 'She opens the door.') }),
    ]);

    expect(files).toEqual([
      { base: 'Shot 1', extension: '.png', source: { kind: 'url', url: PNG } },
      { base: 'Shot 2', extension: '.mp4', source: { kind: 'url', url: MP4 } },
      { base: 'Voice', extension: '.txt', source: { kind: 'text', text: 'Morning.\nShe opens the door.' } },
    ]);
  });

  it('reads a Group\'s members row by row, not by the Group\'s own height', () => {
    const group: ClipboardNode = { id: 'g', type: 'group', position: { x: -24, y: -24 }, height: 500, data: { name: 'Scene' } };
    const files = planDownload([
      group,
      node('d', 'image', 300, 300, { name: 'D', content: PNG }),
      node('c', 'image', 0, 300, { name: 'C', content: PNG }),
      node('b', 'image', 300, 0, { name: 'B', content: PNG }),
      node('a', 'image', 0, 0, { name: 'A', content: PNG }),
    ]);

    expect(files.map((f) => f.base)).toEqual(['A', 'B', 'C', 'D']);
  });

  it('leaves out empty media, empty text, Groups and notes', () => {
    const files = planDownload([
      node('i', 'image', 0, 0, { name: 'Empty' }),
      node('t', 'text', 200, 0, { body: body('', '') }),
      node('g', 'group', 400, 0, { name: 'Scene' }),
      node('n', 'annotation', 600, 0, { content: 'a note' }),
    ]);

    expect(files).toEqual([]);
  });

  it('names an unnamed node after its type and leaves the extension open when the address has none', () => {
    expect(planDownload([node('a', 'audio', 0, 0, { content: BARE })])).toEqual([
      { base: 'Audio', extension: '', source: { kind: 'url', url: BARE } },
    ]);
  });
});

describe('file names', () => {
  it('takes the extension from the content type when the address gave none', () => {
    expect(extensionForType('image/png')).toBe('.png');
    expect(extensionForType('video/mp4')).toBe('.mp4');
    expect(extensionForType('audio/mpeg')).toBe('.mp3');
    // A model draws SVG (inner#2082).
    expect(extensionForType('image/svg+xml')).toBe('.svg');
    expect(extensionForType('application/octet-stream')).toBe('');
    expect(extensionForType(null)).toBe('');
  });

  it('strips characters a file name cannot hold, falling back when nothing is left', () => {
    expect(safeFileName('a/b\\c:d*e?f"g<h>i|j\u0001k', 'Image')).toBe('abcdefghijk');
    expect(safeFileName(' /:* ', 'Image')).toBe('Image');
  });

  it('numbers a repeated name from (2), ignoring case', () => {
    const taken = new Set<string>();

    expect(uniqueName(taken, 'Shot 1', '.png')).toBe('Shot 1.png');
    expect(uniqueName(taken, 'shot 1', '.png')).toBe('shot 1 (2).png');
    expect(uniqueName(taken, 'Shot 1', '.png')).toBe('Shot 1 (3).png');
    expect(uniqueName(taken, 'Shot 1', '.mp4')).toBe('Shot 1.mp4');
  });

  it('keeps a name that already ends in its extension, as a file name copied from the document does', () => {
    const taken = new Set<string>();

    expect(uniqueName(taken, 'cover.PNG', '.png')).toBe('cover.PNG');
    expect(uniqueName(taken, 'cover.png', '.png')).toBe('cover (2).png');
  });

  it('names the zip after the Group or the Space', () => {
    expect(zipName('Scene: one', 'Canvas')).toBe('Scene one.zip');
    expect(zipName('', 'Canvas')).toBe('Canvas.zip');
  });
});

describe('archive parts — one zip up to the limit, the next after it, as Google Drive splits a download', () => {
  it('starts a new part when the next file would take a part past the limit', () => {
    expect(startsNewPart(400, 1, 300, 1000)).toBe(false);
    expect(startsNewPart(700, 2, 500, 1000)).toBe(true);
  });

  it('gives a file larger than the limit a part of its own', () => {
    expect(startsNewPart(0, 0, 5000, 1000)).toBe(false);
    expect(startsNewPart(100, 1, 5000, 1000)).toBe(true);
    expect(startsNewPart(5000, 1, 100, 1000)).toBe(true);
  });

  it('keeps everything in one part when there is no limit', () => {
    expect(startsNewPart(1e12, 9, 1e12, Infinity)).toBe(false);
  });

  it('names the first part as the archive and the rest -2, -3', () => {
    expect(archivePartName('Scene.zip', 1)).toBe('Scene.zip');
    expect(archivePartName('Scene.zip', 2)).toBe('Scene-2.zip');
    expect(archivePartName('Scene.zip', 3)).toBe('Scene-3.zip');
  });
});
