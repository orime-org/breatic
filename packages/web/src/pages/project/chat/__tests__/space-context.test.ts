// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * How a Space's content is packed for the Agent (inner#1413), now that the
 * Agent reads it itself (inner#2258): a canvas fitted by level of detail with
 * the selected nodes kept whole longest, a document read block by block and
 * cut at a limit; and the Space list a message carries, cut to its limit.
 */

import { QueryClient } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import type { ModelCatalog } from '@breatic/shared';
import { documentBodyFragment, documentCommentThreads, spaceRequestAnswerSchema } from '@breatic/shared';

import type { ProjectSpace } from '@web/data/yjs/project-meta';
import { COMMENT_MARK } from '@web/spaces/document/document-comment-extension';

const synced = vi.hoisted(() => new Set<string>());
const editors = vi.hoisted(() => new Map<string, unknown>());

vi.mock('@web/data/yjs/collab-socket', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  readDocFacts: (name: string) => ({ hasEverSynced: synced.has(name), authFailure: null }),
}));
vi.mock('@web/spaces/document/document-editor-cache', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  peekDocumentEditor: (name: string) => editors.get(name),
}));

const { addEdge, addNode, setNodeMode } = await import('@web/data/yjs/canvas-space');
const { canvasGraphs } = await import('@web/stores/canvas-graph');
const { _resetForTests, docName, getDoc } = await import('@web/data/yjs/manager');
const { modelCatalogQuery } = await import('@web/data/model-catalog-query');
const { buildDocumentEditor } = await import('@web/spaces/document/build-document-editor');
const { readTopBlocks } = await import('@web/spaces/document/document-blocks-read');
const { anchoredMediaIds } = await import('@web/spaces/document/document-comment-media');
const { clipDocument, clipSpaceContext, fitCanvasContent, readCanvas, readSpaceContext } = await import('@web/pages/project/chat/space-context');
type ReadBlock = import('@web/spaces/document/document-blocks-read').ReadBlock;
type DocumentEditor = ReturnType<typeof buildDocumentEditor>;

const PID = 'p1';
const CATALOG = {
  image: [], video: [], audio: [], tts: [], three_d: [], total: 0, credit_multiplier: 1,
} as unknown as ModelCatalog;

const canvas: ProjectSpace = { id: 'c1', name: 'Cast', type: 'canvas', createdAt: 1 };
const doc: ProjectSpace = { id: 'd1', name: 'Storyboard', type: 'document', createdAt: 2 };
const timeline: ProjectSpace = { id: 't1', name: 'Edit', type: 'timeline', createdAt: 3 };
const spaces = [canvas, doc, timeline];

/**
 * A client with the catalog cached, as a canvas that has drawn once holds it.
 * @returns The client.
 */
function warmClient(): QueryClient {
  const client = new QueryClient();
  client.setQueryData(modelCatalogQuery().queryKey, CATALOG);
  return client;
}

/**
 * Mark a canvas Space open and synced in this tab.
 * @returns Its document name.
 */
function openCanvas(): string {
  const name = docName.canvasSpace(PID, canvas.id);
  getDoc(name);
  synced.add(name);
  return name;
}

/**
 * Mark a document Space open and synced, with an editor holding some Markdown.
 * @param markdown - What the document holds.
 * @returns Its document name.
 */
async function openDocument(markdown: string): Promise<string> {
  const name = docName.documentSpace(PID, doc.id);
  getDoc(name);
  synced.add(name);
  const editor = buildDocumentEditor({ fragment: documentBodyFragment(new Y.Doc()), extensions: [] });
  if (markdown !== '') editor.replaceBlocks(editor.document, await editor.tryParseMarkdownToBlocks(markdown));
  editors.set(name, { editor });
  return name;
}

/** The open canvas as the Agent reads it, packed to a limit, as `state: 'read'`. */
type PackedCanvas = ReturnType<typeof fitCanvasContent> & { state: 'read' };

/**
 * The open canvas read and packed to a limit, the way a read of it is.
 * @param max - How many characters may go.
 * @returns What goes.
 */
function packCanvas(max: number): PackedCanvas {
  const read = readCanvas(getDoc(docName.canvasSpace(PID, canvas.id)), canvas.id, warmClient(), CATALOG, () => null);
  return { state: 'read', ...fitCanvasContent(read, max, { id: canvas.id, name: canvas.name }) };
}

beforeEach(() => {
  _resetForTests();
  synced.clear();
  editors.clear();
});

describe('reading a canvas for the Agent with each first voice (implementation adversary round 1, G1)', () => {
  it('names an audio node\'s first voice through the reader it is given, so the read and the press agree', () => {
    const speech = {
      name: 'speech', display_name: 'Speech', modality: 'audio', mode: ['tts'], description: '', guide: '', tier: 'optional',
      generation_time: 10, takes_prompt: true, params: { voice_id: { description: '', default: null, remote_source: 'voices' } },
      availability: { upstreams: [] },
    };
    const catalog = { ...CATALOG, audio: [speech], total: 1 } as unknown as ModelCatalog;
    const name = openCanvas();
    addNode(PID, canvas.id, { id: 'a1', type: 'audio', position: { x: 0, y: 0 }, data: { name: 'Voice', createdAt: 1, createdBy: 'u1', locked: false, attachments: [] } });
    setNodeMode(PID, canvas.id, 'a1', 'tts', 'speech', {});

    const read = readCanvas(getDoc(name), canvas.id, warmClient(), catalog, () => ({ id: 'first' }));

    const fitted = fitCanvasContent(read, 100_000, { id: canvas.id, name: canvas.name });
    expect(fitted.canvas?.nodes[0]?.generation?.params).toMatchObject({ voice_id: 'first' });
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('the Space list', () => {
  it('lists every Space newest first by name and kind when no tab is open, with none current', () => {
    const got = readSpaceContext({ projectId: PID, activeSpace: undefined, spaces });

    expect(got.spaces).toEqual([
      { id: 't1', name: 'Edit', kind: 'timeline' },
      { id: 'd1', name: 'Storyboard', kind: 'document' },
      { id: 'c1', name: 'Cast', kind: 'canvas' },
    ]);
    expect(got.currentId).toBeUndefined();
  });
});

describe('an open canvas', () => {
  /**
   * Put text nodes on the open canvas.
   * @param ids - Their ids.
   */
  const addNodes = (ids: readonly string[]): void => {
    for (const id of ids) {
      addNode(PID, canvas.id, {
        id,
        type: 'text',
        position: { x: 0, y: 0 },
        data: { name: `Node ${id}`, createdAt: 1, createdBy: 'u1', locked: false, attachments: [] },
      });
    }
  };

  /**
   * The open canvas as the Agent reads it, cut to a limit.
   * @param max - How many characters may go.
   * @returns The content and its full length.
   */
  const sent = (max: number): { content: string; total: number } => {
    const packed = packCanvas(max);
    return { content: packed.content, total: packed.total_chars };
  };

  it('carries its nodes and links as compact JSON', () => {
    openCanvas();
    addNodes(['n1']);

    const { content, total } = sent(100_000);

    expect(content).not.toContain('\n');
    expect(total).toBe(content.length);
    expect(JSON.parse(content)).toMatchObject({ edges: [], nodes: [{ id: 'n1', type: 'text', data: { name: 'Node n1' } }] });
  });

  /**
   * The open canvas as the Agent reads it, cut to a limit.
   * @param max - How many characters may go.
   * @returns What goes.
   */
  const sentWith = (max: number): PackedCanvas => packCanvas(max);

  /**
   * Mark nodes selected on a canvas, as the canvas does when the user selects them.
   * @param spaceId - The canvas.
   * @param ids - The selected nodes.
   */
  const select = (spaceId: string, ids: readonly string[]): void => {
    canvasGraphs.of(spaceId).getState().setFlowNodes(() =>
      ids.map((id) => ({ id, position: { x: 0, y: 0 }, data: {}, selected: true })),
    );
  };

  /**
   * Put a node with a long prompt on the open canvas.
   * @param id - Its id.
   * @param createdAt - When it was made.
   * @param parentId - Its group, if any.
   */
  const addLongNode = (id: string, createdAt: number, parentId?: string): void => {
    addNode(PID, canvas.id, {
      id,
      type: 'text',
      position: { x: 0, y: 0 },
      ...(parentId ? { parentId } : {}),
      data: { name: `Node ${id}`, createdAt, createdBy: 'u1', locked: false, attachments: [], prompt: 'a quiet street '.repeat(60) } as never,
    });
  };

  /**
   * What went for one node.
   * @param current - What went for the open Space.
   * @param id - The node.
   * @returns Its entry.
   */
  const entryOf = (current: PackedCanvas, id: string): Record<string, unknown> | undefined =>
    (JSON.parse(current.content) as { nodes: Array<Record<string, unknown>> }).nodes.find((n) => n.id === id);

  /**
   * Whether what went for the canvas is a read the server takes.
   * @param current - What went.
   * @returns True when it parses.
   */
  const accepted = (current: PackedCanvas): boolean =>
    spaceRequestAnswerSchema.safeParse({
      toolCallId: 'req-1',
      spaces: [{ id: canvas.id, name: canvas.name, kind: 'canvas', ...current }],
    }).success;

  it('says nothing was done when the canvas fits', () => {
    openCanvas();
    addNodes(['n1']);

    const current = sentWith(100_000);

    expect(current).toMatchObject({ state: 'read', detail: { slim: false, texts_cut: 0, nodes_not_listed: 0 } });
    expect(accepted(current)).toBe(true);
  });

  it('keeps the nodes the user selected whole while the others go slim', () => {
    openCanvas();
    addLongNode('a', 1);
    addLongNode('b', 2);
    addLongNode('c', 3);
    select(canvas.id, ['b']);
    const whole = sentWith(100_000);
    const total = whole.total_chars;

    const current = sentWith(total - 50);

    expect(current).toMatchObject({ detail: { selected_total: 1, selected_whole: 1, slim: true } });
    expect(entryOf(current, 'b')).toEqual(entryOf(whole, 'b'));
    expect(entryOf(current, 'a')).not.toHaveProperty('position');
    expect(accepted(current)).toBe(true);
  });

  it('reads the selection of the canvas that is open, not of one the user looked at before', () => {
    openCanvas();
    addLongNode('a', 1);
    addLongNode('b', 2);
    select(canvas.id, ['a']);
    select('elsewhere', ['b']);

    expect(sentWith(100_000)).toMatchObject({ detail: { selected_total: 1, selected_whole: 1 } });
  });

  it('counts a selected group with its members', () => {
    openCanvas();
    addNode(PID, canvas.id, {
      id: 'g',
      type: 'group',
      position: { x: 0, y: 0 },
      data: { name: 'Group', createdAt: 0, createdBy: 'u1', locked: false, attachments: [] },
    });
    addLongNode('a', 1, 'g');
    addLongNode('b', 2);
    select(canvas.id, ['g']);

    expect(sentWith(100_000)).toMatchObject({ detail: { selected_total: 2, selected_whole: 2 } });
  });

  it('goes as empty past even its bare outline, saying every node, group and link was left out', () => {
    openCanvas();
    addNode(PID, canvas.id, {
      id: 'g',
      type: 'group',
      position: { x: 0, y: 0 },
      data: { name: 'Group', createdAt: 0, createdBy: 'u1', locked: false, attachments: [] },
    });
    addLongNode('a', 1, 'g');
    addLongNode('b', 2);
    addLongNode('c', 3);
    addEdge(PID, canvas.id, { id: 'b->c', source: 'b', target: 'c', createdAt: 4 });
    select(canvas.id, ['g']);

    const current = sentWith(5);

    expect(current.content).toBe('');
    expect(current.total_chars).toBeGreaterThan(5);
    expect(current.detail).toEqual({
      selected_total: 2,
      selected_whole: 0,
      slim: false,
      texts_cut: 0,
      names_only: 0,
      nodes_not_listed: 3,
      groups_not_listed: 1,
      edges_not_listed: 1,
    });
    expect(accepted(current)).toBe(true);
  });

  it('is empty, and says nothing was done, when it holds nothing that can be handed over', () => {
    openCanvas();

    const current = sentWith(100_000);

    expect(current).toMatchObject({ state: 'read', content: '', total_chars: 0, detail: { selected_total: 0, slim: false } });
    expect(accepted(current)).toBe(true);
  });
});

describe('an open document', () => {
  /**
   * The blocks read from the open document.
   * @returns What each top-level block holds.
   */
  const readBlocks = (): ReadBlock[] => {
    const name = docName.documentSpace(PID, doc.id);
    const editor = (editors.get(name) as { editor: DocumentEditor }).editor;
    return readTopBlocks(editor, anchoredMediaIds(documentCommentThreads(getDoc(name))));
  };

  it('carries each top-level block as Markdown with its id, type and plain text', async () => {
    const name = await openDocument('# Scene 1\n\nThe **hero** reads [the map](https://example.com).');
    const ids = (editors.get(name) as { editor: { document: Array<{ id: string }> } }).editor.document.map((b) => b.id);

    const blocks = readBlocks();

    expect(blocks.map((b) => [b.id, b.type, b.text])).toEqual([
      [ids[0], 'heading', 'Scene 1'],
      [ids[1], 'paragraph', 'The hero reads the map.'],
    ]);
    expect(blocks[0]?.markdown).toBe('# Scene 1');
    expect(blocks[1]?.markdown).toContain('**hero**');
  });

  it('reads a table cell by cell and a list item with the items under it', async () => {
    await openDocument('| Shot | Action |\n| --- | --- |\n| Close | She turns |\n\n* Props\n  * A map');

    expect(readBlocks().map((b) => b.text)).toEqual(['Shot\nAction\nClose\nShe turns', 'Props\nA map']);
  });

  it('numbers each item of an ordered list as the editor shows it', async () => {
    await openDocument('1. Wide\n2. Medium\n3. Close');

    expect(readBlocks().map((b) => b.markdown)).toEqual(['1. Wide', '2. Medium', '3. Close']);
  });

  it('marks a block whose colour, alignment or underline Markdown cannot carry', async () => {
    const name = await openDocument('Plain **bold** words\n\nColoured\n\nCentred\n\nUnderlined');
    const editor = (editors.get(name) as { editor: DocumentEditor }).editor;
    const [, coloured, centred, underlined] = editor.document;
    editor.updateBlock(coloured!, { props: { textColor: 'red' } } as never);
    editor.updateBlock(centred!, { props: { textAlignment: 'center' } } as never);
    editor.updateBlock(underlined!, { content: [{ type: 'text', text: 'Underlined', styles: { underline: true } }] } as never);

    expect(readBlocks().map((b) => b.lossy)).toEqual([false, true, true, true]);
  });

  it('marks a table with a column width and a passage with a comment on it', async () => {
    const name = await openDocument('| A | B |\n| --- | --- |\n| 1 | 2 |\n\nCommented words');
    const editor = (editors.get(name) as { editor: DocumentEditor }).editor;
    const view = editor.prosemirrorView!;
    let cellAt = -1;
    let wordsAt = -1;
    view.state.doc.descendants((node, pos) => {
      if (cellAt < 0 && (node.type.name === 'docTableHeader' || node.type.name === 'docTableCell')) cellAt = pos;
      if (wordsAt < 0 && node.isText && node.text === 'Commented words') wordsAt = pos;
      return true;
    });
    const cell = view.state.doc.nodeAt(cellAt)!;
    const comment = view.state.schema.marks[COMMENT_MARK]!.create({ threadId: 't1', orphan: false });
    view.dispatch(
      view.state.tr
        .setNodeMarkup(cellAt, undefined, { ...cell.attrs, colwidth: [240] })
        .addMark(wordsAt, wordsAt + 'Commented words'.length, comment),
    );

    expect(readBlocks().map((b) => b.lossy)).toEqual([true, true]);
  });

  it('marks a block whose picture carries a comment, read from the Space\'s own comments', async () => {
    const name = await openDocument('Before');
    const editor = (editors.get(name) as { editor: DocumentEditor }).editor;
    editor.insertBlocks([{ id: 'pic', type: 'image', props: { url: 'https://cdn.test/a.png', name: 'a.png' } }] as never, editor.document[0]!, 'after');
    const thread = new Y.Map<unknown>();
    thread.set('metadata', { mediaBlockId: 'pic' });
    documentCommentThreads(getDoc(name)).set('t1', thread);

    const [before] = editor.document as { id: string }[];

    expect(readBlocks().map((b) => [b.id, b.lossy])).toEqual([[before!.id, false], ['pic', true]]);
  });

  it('marks a coloured table, whose colour its Markdown does not carry', async () => {
    const name = await openDocument('| A | B |\n| --- | --- |\n| 1 | 2 |\n\n| C | D |\n| --- | --- |\n| 3 | 4 |');
    const editor = (editors.get(name) as { editor: DocumentEditor }).editor;
    const view = editor.prosemirrorView!;
    let tableAt = -1;
    view.state.doc.descendants((node, pos) => {
      if (tableAt < 0 && node.type.name === 'docTable') tableAt = pos;
      return tableAt < 0;
    });
    const table = view.state.doc.nodeAt(tableAt)!;
    view.dispatch(view.state.tr.setNodeMarkup(tableAt, undefined, { ...table.attrs, textColor: 'red' }));

    expect(readBlocks().map((b) => b.lossy)).toEqual([true, false]);
  });

  it('leaves a table with merged cells unmarked: its Markdown is an HTML table, which keeps the spans', async () => {
    const name = await openDocument('| A | B |\n| --- | --- |\n| 1 | 2 |\n\n| C | D |\n| --- | --- |\n| 3 | 4 |');
    const editor = (editors.get(name) as { editor: DocumentEditor }).editor;
    const view = editor.prosemirrorView!;
    let cellAt = -1;
    view.state.doc.descendants((node, pos) => {
      if (cellAt < 0 && (node.type.name === 'docTableHeader' || node.type.name === 'docTableCell')) cellAt = pos;
      return cellAt < 0;
    });
    const cell = view.state.doc.nodeAt(cellAt)!;
    view.dispatch(view.state.tr.setNodeMarkup(cellAt, undefined, { ...cell.attrs, colspan: 2 }));

    expect(readBlocks().map((b) => b.lossy)).toEqual([false, false]);
  });

  it('leaves out blocks that hold nothing', async () => {
    await openDocument('Before\n\n\n\nAfter');
    const name = docName.documentSpace(PID, doc.id);
    const editor = (editors.get(name) as { editor: DocumentEditor }).editor;
    editor.insertBlocks([{ type: 'paragraph' }] as never, editor.document[0]!, 'after');

    expect(readBlocks().map((b) => b.text)).toEqual(['Before', 'After']);
  });

  it('holds no blocks when it holds only whitespace', async () => {
    await openDocument('');

    expect(readBlocks()).toEqual([]);
  });
});

describe('cutting what was read to the limits', () => {
  const limits = { spaceListMaxItems: 2, selectedNodesMaxItems: 100 };

  it('keeps the newest Spaces and says how many there are', () => {
    const cut = clipSpaceContext(readSpaceContext({ projectId: PID, activeSpace: undefined, spaces }), limits);

    expect(cut.spaces?.map((s) => s.id)).toEqual(['t1', 'd1']);
    expect(cut.spaces_total).toBe(3);
    expect(cut).not.toHaveProperty('current_space_id');
  });

  /**
   * A read block, its plain text standing in for its Markdown.
   * @param id - Its id.
   * @param markdown - What it reads as.
   * @returns The block.
   */
  const block = (id: string, markdown: string): ReadBlock => ({ id, type: 'paragraph', markdown, text: markdown, lossy: false });

  /** A document as one read of it goes. */
  interface CutDocument {
    id: string;
    name: string;
    kind: 'document';
    state: 'read';
    content: string;
    total_chars: number;
    blocks: ReturnType<typeof clipDocument>['blocks'];
  }

  /**
   * A document cut to a limit, as a read of it goes.
   * @param blocks - What the document holds.
   * @param max - The limit.
   * @returns The document as it goes.
   */
  const cutDocument = (blocks: ReadBlock[], max: number): CutDocument => {
    const clipped = clipDocument(blocks, max);
    return { id: 'd1', name: 'Storyboard', kind: 'document', state: 'read', content: clipped.content, total_chars: clipped.total, blocks: clipped.blocks };
  };

  it('numbers each block in the content and lists the blocks it shows', () => {
    const got = cutDocument([block('a', 'One'), block('b', 'Two')], 1000);

    expect(got).toEqual({
      id: 'd1',
      name: 'Storyboard',
      kind: 'document',
      state: 'read',
      content: '<!-- b:1 -->\nOne\n\n<!-- b:2 -->\nTwo',
      total_chars: 34,
      blocks: [
        { id: 'a', type: 'paragraph', text: 'One', lossy: false, partial: false },
        { id: 'b', type: 'paragraph', text: 'Two', lossy: false, partial: false },
      ],
    });
  });

  it('cuts the block that crosses the limit, whichever it is, and sends none after it', () => {
    const got = cutDocument([block('a', 'One'), block('b', 'A long second block'), block('c', 'Three')], 33);

    expect(got).toMatchObject({ content: '<!-- b:1 -->\nOne\n\n<!-- b:2 -->\nA ', total_chars: 70 });
    expect(got.blocks).toEqual([
      { id: 'a', type: 'paragraph', text: 'One', lossy: false, partial: false },
      { id: 'b', type: 'paragraph', text: '', lossy: false, partial: true },
    ]);
  });

  it('cuts the first block when it alone is over the limit', () => {
    const got = cutDocument([block('a', '分镜表格子很长'), block('b', 'Two')], 16);

    expect(got).toMatchObject({ content: '<!-- b:1 -->\n分镜表' });
    expect(got.blocks).toEqual([
      { id: 'a', type: 'paragraph', text: '', lossy: false, partial: true },
    ]);
  });

  it('sends nothing of a block whose marker the limit cuts through', () => {
    const got = cutDocument([block('a', 'One'), block('b', 'Two')], 20);

    expect(got).toMatchObject({ content: '<!-- b:1 -->\nOne', total_chars: 34 });
    expect(got.blocks.map((b) => b.id)).toEqual(['a']);
  });

  it('does not leave half of a character when the limit falls inside one', () => {
    const got = cutDocument([block('a', 'abc😀d')], 17);

    expect(got).toMatchObject({ content: '<!-- b:1 -->\nabc' });
  });

  it('goes as empty when it holds no blocks', () => {
    expect(cutDocument([], 10)).toMatchObject({ content: '', total_chars: 0, blocks: [] });
  });

  it('passes the server check', () => {
    const current = cutDocument([block('a', 'One')], 1000);

    expect(spaceRequestAnswerSchema.safeParse({ toolCallId: 'req-1', spaces: [current] }).success).toBe(true);
  });
});
