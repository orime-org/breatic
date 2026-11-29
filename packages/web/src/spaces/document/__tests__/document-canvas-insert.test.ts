// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * inner#2226 — the canvas toolbar's Insert into Document landing in the body:
 * at the end, in reading order, as one undo step, with its media handed to
 * the body's uploads the way a canvas paste hands them.
 */

import { describe, it, expect, afterEach, vi, type Mock } from 'vitest';

import type { ClipboardNode, ClipboardPayload } from '@web/spaces/canvas/node-clipboard';
import { insertCanvasAtEnd } from '@web/spaces/document/document-canvas-insert';
import { setTableFullscreen, tableFullscreenIn } from '@web/spaces/document/document-table-fullscreen';
import type { CanvasPasteSink } from '@web/spaces/document/document-canvas-paste-handler';

import { open, shape, type, caretIn, unmountAll } from './paste-harness';
import { tableBlock } from './table-fixtures';

const OURS = 'https://cdn.example/2026-11-29/a.png';

afterEach(unmountAll);

/**
 * A text body snapshot.
 * @param lines - Its lines.
 * @returns The snapshot.
 */
function body(...lines: string[]): unknown {
  return { $y: 'xml', children: lines.map((line) => ({ el: 'paragraph', attrs: {}, children: [{ text: [{ insert: line }] }] })) };
}

/**
 * A payload of these nodes.
 * @param nodes - The nodes.
 * @returns The payload.
 */
function payload(...nodes: ClipboardNode[]): ClipboardPayload {
  return { version: 2, picked: nodes.map((n) => n.id), nodes, edges: [] } as ClipboardPayload;
}

/**
 * The sink the body hands canvas media to.
 * @returns Its spies.
 */
function sink(): { start: Mock<CanvasPasteSink['start']>; notPasted: Mock<CanvasPasteSink['notPasted']> } {
  return { start: vi.fn<CanvasPasteSink['start']>(), notPasted: vi.fn<CanvasPasteSink['notPasted']>() };
}

const TEXT: ClipboardNode = { id: 't', type: 'text', position: { x: 0, y: 0 }, height: 100, data: { body: body('one', 'two') } };
const IMAGE: ClipboardNode = { id: 'i', type: 'image', position: { x: 400, y: 0 }, height: 100, data: { name: 'Shot', content: OURS } };

describe('insertCanvasAtEnd', () => {
  it('appends after the last block wherever the caret is', () => {
    const { editor, manager } = open([{ type: 'paragraph', content: 'first' }, { type: 'paragraph', content: 'last' }]);
    caretIn(editor, 0);

    const result = insertCanvasAtEnd({ editor, undoManager: manager }, payload(TEXT), sink());

    expect(result).toMatchObject({ outcome: 'inserted' });
    expect(shape(editor)).toEqual(['paragraph:first', 'paragraph:last', 'paragraph:one', 'paragraph:two']);
  });

  it('takes the place of an empty last paragraph', () => {
    const { editor, manager } = open([{ type: 'paragraph', content: 'first' }, { type: 'paragraph', content: '' }]);

    insertCanvasAtEnd({ editor, undoManager: manager }, payload(TEXT), sink());

    expect(shape(editor)).toEqual(['paragraph:first', 'paragraph:one', 'paragraph:two']);
  });

  it('writes media as pending blocks and starts their uploads from our addresses', () => {
    const { editor, manager } = open([{ type: 'paragraph', content: 'first' }]);
    const to = sink();

    insertCanvasAtEnd({ editor, undoManager: manager }, payload(TEXT, IMAGE), to);

    // The editor may keep an empty paragraph after a trailing media block for the caret.
    expect(shape(editor).slice(0, 4)).toEqual(['paragraph:first', 'paragraph:one', 'paragraph:two', 'image[pending|Shot]']);
    expect(shape(editor).slice(4).every((label) => label === 'paragraph:')).toBe(true);
    expect(to.start).toHaveBeenCalledTimes(1);
    expect(to.start).toHaveBeenCalledWith(expect.any(String), { kind: 'ours', url: OURS });
  });

  it('is taken away whole by one undo, leaving the typing before it', () => {
    const { editor, manager } = open([{ type: 'paragraph', content: 'first' }]);
    caretIn(editor, 0);
    type(editor, ' typed');

    insertCanvasAtEnd({ editor, undoManager: manager }, payload(TEXT, IMAGE), sink());
    manager.undo();

    expect(shape(editor)).toEqual(['paragraph:first typed']);
  });

  it('ends a table full screen first, so what it writes reaches the body before its uploads start', () => {
    const { editor, manager } = open([{ type: 'paragraph', content: 'first' }, tableBlock({ rows: [{ cells: ['a1', 'b1'] }] })]);
    const table = (editor.document as { id: string; type: string }[]).find((block) => block.type === 'docTable')!.id;
    setTableFullscreen(editor, { table, scrollTop: 0, offset: 0 });
    const to = sink();

    const result = insertCanvasAtEnd({ editor, undoManager: manager }, payload(IMAGE), to);

    expect(result).toMatchObject({ outcome: 'inserted' });
    expect(tableFullscreenIn(editor.prosemirrorState).table).toBeNull();
    expect(shape(editor)).toContain('image[pending|Shot]');
    expect(to.start).toHaveBeenCalledTimes(1);
  });

  it('says nothing went in, and starts no upload, when the editor lets the write through to nowhere', () => {
    const { editor, manager } = open([{ type: 'paragraph', content: 'first' }]);
    vi.spyOn(editor, 'insertBlocks').mockImplementation(() => [] as never);
    const to = sink();

    expect(insertCanvasAtEnd({ editor, undoManager: manager }, payload(TEXT, IMAGE), to)).toEqual({ outcome: 'notWritten' });
    expect(to.start).not.toHaveBeenCalled();
  });

  it('tells how many nodes could not go in', () => {
    const { editor, manager } = open([{ type: 'paragraph', content: 'first' }]);
    const to = sink();
    const empty: ClipboardNode = { id: 'e', type: 'image', position: { x: 0, y: 500 }, data: {} };

    insertCanvasAtEnd({ editor, undoManager: manager }, payload(TEXT, empty), to);

    expect(to.notPasted).toHaveBeenCalledWith(1);
  });

  it('writes nothing and says so when nothing in the selection can go in', () => {
    const { editor, manager } = open([{ type: 'paragraph', content: 'first' }]);
    const group: ClipboardNode = { id: 'g', type: 'group', position: { x: 0, y: 0 }, data: {} };

    expect(insertCanvasAtEnd({ editor, undoManager: manager }, payload(group), sink())).toEqual({ outcome: 'nothing' });
    expect(shape(editor)).toEqual(['paragraph:first']);
  });

  it('refuses media when the body has no uploads to hand them to', () => {
    const { editor, manager } = open([{ type: 'paragraph', content: 'first' }]);

    expect(insertCanvasAtEnd({ editor, undoManager: manager }, payload(TEXT, IMAGE), null)).toEqual({ outcome: 'noUploads' });
    expect(shape(editor)).toEqual(['paragraph:first']);
  });
});
