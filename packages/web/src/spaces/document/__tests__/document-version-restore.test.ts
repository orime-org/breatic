// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Saving and restoring a document snapshot (inner#1129 design §7.4, §7.5).
 *
 * A snapshot is the body's ProseMirror JSON with its comment marks; a restore
 * replaces the whole body with it as one local edit and one undo step, and
 * leaves the comment threads alone (A4, A5, A6). These run on the real body
 * editor, its schema and its undo manager.
 */

import { afterEach, describe, expect, it } from 'vitest';
import fc from 'fast-check';
import * as Y from 'yjs';
import { documentBodyFragment } from '@breatic/shared';

import { clearAllDocSizes } from '@web/data/yjs/doc-size';
import { docName } from '@web/data/yjs/manager';
import { enterSize } from '@web/data/yjs/__tests__/helpers/size-v2-harness';
import { buildDocumentEditor } from '@web/spaces/document/build-document-editor';
import { createDocumentUndo } from '@web/spaces/document/document-undo-blocknote';
import { restoreSnapshot, snapshotOf, withLineAlignment } from '@web/spaces/document/document-version-restore';
import { ARABIC } from '@web/spaces/document/__tests__/rtl-fixtures';
import { tableBlock } from '@web/spaces/document/__tests__/table-fixtures';

type Editor = ReturnType<typeof buildDocumentEditor>;
type Json = Record<string, unknown>;
type Threads = ReadonlyMap<string, { resolved?: boolean; deletedAt?: unknown }>;

const mounted: Editor[] = [];
/** A Space document name the size state can refuse. */
const SPACE = docName.documentSpace('p1', 'd1');

afterEach(() => {
  clearAllDocSizes();
  for (const editor of mounted.splice(0)) editor.unmount();
  document.body.innerHTML = '';
});

/** Mounts the body editor with its production undo. */
function open(blocks: unknown[]): { editor: Editor; undo: Y.UndoManager } {
  const doc = new Y.Doc();
  const { manager, extension } = createDocumentUndo(doc);
  const editor = buildDocumentEditor({ fragment: documentBodyFragment(doc), extensions: [extension] });
  const host = document.createElement('div');
  document.body.appendChild(host);
  editor.mount(host);
  mounted.push(editor);
  editor.replaceBlocks(editor.document, blocks as never);
  manager.clear();
  return { editor, undo: manager };
}

const json = (editor: Editor): Json => editor.prosemirrorState.doc.toJSON() as Json;
const text = (editor: Editor): string => editor.prosemirrorState.doc.textContent;

/** Types words at the end of the first text run, as the user would. */
function type(editor: Editor, words: string): void {
  const view = editor.prosemirrorView!;
  let end = -1;
  view.state.doc.descendants((node, pos) => {
    if (end < 0 && node.isText) end = pos + node.nodeSize;
    return end < 0;
  });
  view.dispatch(view.state.tr.insertText(words, end));
}

/** Puts a comment mark for a thread on the first run of `words`. */
function comment(editor: Editor, words: string, threadId: string): void {
  const view = editor.prosemirrorView!;
  let at = -1;
  view.state.doc.descendants((node, pos) => {
    if (at < 0 && node.isText && node.text!.includes(words)) at = pos + node.text!.indexOf(words);
    return at < 0;
  });
  view.dispatch(view.state.tr.addMark(at, at + words.length, view.state.schema.marks.comment!.create({ threadId, orphan: false })));
}

/** Every comment mark: its thread, its words and whether it is orphaned. */
function marks(editor: Editor): { threadId: string; text: string; orphan: boolean }[] {
  const out: { threadId: string; text: string; orphan: boolean }[] = [];
  editor.prosemirrorState.doc.descendants((node) => {
    for (const mark of node.marks) {
      if (mark.type.name === 'comment') out.push({ threadId: mark.attrs.threadId as string, text: node.text ?? '', orphan: mark.attrs.orphan === true });
    }
    return true;
  });
  return out;
}

const NO_THREADS: Threads = new Map();

describe('restoreSnapshot', () => {
  it('replaces the whole body with the snapshot, media and tables included', () => {
    const saved = open([
      { type: 'heading', props: { level: 2 }, content: 'Title' },
      { type: 'bulletListItem', content: 'item', children: [{ type: 'paragraph', content: 'child' }] },
      tableBlock({ rows: [{ cells: [{ blocks: [{ type: 'paragraph', content: 'a' }, { type: 'image', props: { url: 'https://assets.example.invalid/a.png', caption: 'A' } }] }, 'b'] }] }),
      { type: 'video', props: { url: 'https://assets.example.invalid/v.mp4' } },
      { type: 'audio', props: { url: 'https://assets.example.invalid/s.mp3' } },
    ]).editor;
    const { content } = snapshotOf(saved.prosemirrorState.doc);
    const { editor, undo } = open([{ type: 'paragraph', content: 'something else' }]);

    expect(restoreSnapshot({ editor, undoManager: undo, space: null, content, threads: NO_THREADS })).toBe('restored');

    expect(json(editor)).toEqual(json(saved));
  });

  it('restores a column holding only its empty line, though the body has since lost that line (inner#1314)', () => {
    const group = (second: unknown[]): unknown => ({
      id: 'g',
      type: 'docColumnList',
      children: [
        { id: 'c1', type: 'docColumn', children: [{ id: 'a', type: 'paragraph', content: 'a' }] },
        { id: 'c2', type: 'docColumn', children: second },
      ],
    });
    const saved = open([{ id: 'lead', type: 'paragraph', content: 'lead' }, group([{ id: 'p1', type: 'paragraph' }])]).editor;
    const { content } = snapshotOf(saved.prosemirrorState.doc);
    const { editor, undo } = open([{ id: 'lead', type: 'paragraph', content: 'lead' }, group([{ id: 'x', type: 'paragraph', content: 'x' }])]);

    expect(restoreSnapshot({ editor, undoManager: undo, space: null, content, threads: NO_THREADS })).toBe('restored');

    expect(json(editor)).toEqual(json(saved));
  });

  it('is one undo step, apart from the typing just before and after it', () => {
    const { editor, undo } = open([{ type: 'paragraph', content: 'before' }]);
    const { content } = snapshotOf(open([{ type: 'paragraph', content: 'snap' }]).editor.prosemirrorState.doc);
    type(editor, ' typed');

    restoreSnapshot({ editor, undoManager: undo, space: null, content, threads: NO_THREADS });
    type(editor, '!');

    expect(text(editor)).toBe('snap!');
    editor.undo();
    expect(text(editor)).toBe('snap');
    editor.undo();
    expect(text(editor)).toBe('before typed');
  });

  it.each([
    ['F', 'full'],
    ['O', 'over_ceiling'],
    ['Z', 'resyncing'],
  ] as const)('writes nothing and says why when the Space\'s size state %s refuses an add', (code, reason) => {
    const { editor, undo } = open([{ type: 'paragraph', content: 'live' }]);
    const { content } = snapshotOf(open([{ type: 'paragraph', content: 'snap' }]).editor.prosemirrorState.doc);
    const before = json(editor);
    enterSize(SPACE, code);

    expect(restoreSnapshot({ editor, undoManager: undo, space: SPACE, content, threads: NO_THREADS })).toEqual({ ok: false, reason });

    expect(json(editor)).toEqual(before);
    expect(undo.undoStack.length).toBe(0);
  });

  it('restores while the Space only warns that it is nearly full', () => {
    const { editor, undo } = open([{ type: 'paragraph', content: 'live' }]);
    const { content } = snapshotOf(open([{ type: 'paragraph', content: 'snap' }]).editor.prosemirrorState.doc);
    enterSize(SPACE, 'W');

    expect(restoreSnapshot({ editor, undoManager: undo, space: SPACE, content, threads: NO_THREADS })).toBe('restored');
    expect(text(editor)).toBe('snap');
  });

  it('writes nothing when the body already equals the snapshot', () => {
    const { editor, undo } = open([{ type: 'paragraph', content: 'same' }]);
    const before = json(editor);

    expect(restoreSnapshot({ editor, undoManager: undo, space: null, content: snapshotOf(editor.prosemirrorState.doc).content, threads: NO_THREADS })).toBe('unchanged');

    expect(json(editor)).toEqual(before);
    expect(undo.undoStack.length).toBe(0);
  });

  it('puts comments back where the snapshot had them and leaves later ones unanchored', () => {
    const { editor, undo } = open([{ type: 'paragraph', content: 'alpha beta gamma' }]);
    comment(editor, 'beta', 'kept');
    comment(editor, 'alpha', 'resolved-later');
    comment(editor, 'gamma', 'deleted-later');
    const { content } = snapshotOf(editor.prosemirrorState.doc);
    // After the snapshot: the text moves on and a new comment arrives.
    editor.replaceBlocks(editor.document, [{ type: 'paragraph', content: 'rewritten words' }] as never);
    comment(editor, 'words', 'added-later');
    const threads: Threads = new Map([
      ['kept', {}],
      ['resolved-later', { resolved: true }],
      ['deleted-later', { deletedAt: 1 }],
      ['added-later', {}],
    ]);

    restoreSnapshot({ editor, undoManager: undo, space: null, content, threads });

    expect(marks(editor)).toEqual([
      { threadId: 'resolved-later', text: 'alpha', orphan: true },
      { threadId: 'kept', text: 'beta', orphan: false },
      { threadId: 'deleted-later', text: 'gamma', orphan: true },
    ]);
  });

  it('orphans a comment whose thread no longer exists, and frees one that was reopened', () => {
    const { editor, undo } = open([{ type: 'paragraph', content: 'one two' }]);
    comment(editor, 'one', 'gone');
    comment(editor, 'two', 'reopened');
    const { content } = snapshotOf(editor.prosemirrorState.doc);
    const orphaned = JSON.parse(JSON.stringify(content).replace('"threadId":"reopened","orphan":false', '"threadId":"reopened","orphan":true')) as Json;
    editor.replaceBlocks(editor.document, [{ type: 'paragraph', content: 'x' }] as never);

    restoreSnapshot({ editor, undoManager: undo, space: null, content: orphaned, threads: new Map([['reopened', {}]]) });

    expect(marks(editor).map((m) => [m.threadId, m.orphan])).toEqual([['gone', true], ['reopened', false]]);
  });

  it('refuses content the body schema cannot hold and leaves the body as it was', () => {
    const { editor, undo } = open([{ type: 'paragraph', content: 'kept' }]);
    const before = json(editor);
    const foreign = { type: 'doc', content: [{ type: 'blockGroup', content: [{ type: 'notABlock' }] }] };

    expect(() => restoreSnapshot({ editor, undoManager: undo, space: null, content: foreign, threads: NO_THREADS })).toThrow();
    expect(() => restoreSnapshot({ editor, undoManager: undo, space: null, content: { type: 'doc', content: [] }, threads: NO_THREADS })).toThrow();

    expect(json(editor)).toEqual(before);
    expect(undo.undoStack.length).toBe(0);
  });

  it('restores random bodies exactly, and one undo takes the restore back', () => {
    const words = fc.stringMatching(/^[a-z]{1,5}$/);
    const block = fc.oneof(
      words.map((content) => ({ type: 'paragraph', content })),
      words.map((content) => ({ type: 'heading', props: { level: 3 }, content })),
      fc.tuple(words, words).map(([content, kid]) => ({ type: 'numberedListItem', content, children: [{ type: 'paragraph', content: kid }] })),
      fc.tuple(words, words).map(([a, b]) => tableBlock({ rows: [{ cells: [a, b] }] })),
      fc.nat(9).map((n) => ({ type: 'image', props: { url: `https://assets.example.invalid/${n}.png` } })),
    );
    const body = fc.array(block, { minLength: 1, maxLength: 5 });
    fc.assert(fc.property(body, body, fc.boolean(), (from, to, commented) => {
      const saved = open(to).editor;
      if (commented) comment(saved, saved.prosemirrorState.doc.textContent.slice(0, 1), 't');
      const { content } = snapshotOf(saved.prosemirrorState.doc);
      const { editor, undo } = open(from);
      const before = json(editor);

      const result = restoreSnapshot({ editor, undoManager: undo, space: null, content, threads: new Map([['t', {}]]) });

      expect(json(editor)).toEqual(json(saved));
      if (result === 'restored') {
        editor.undo();
        expect(json(editor)).toEqual(before);
      }
      for (const e of mounted.splice(0)) e.unmount();
    }), { numRuns: 25 });
  });
});

describe('snapshotOf', () => {
  const pending = { type: 'image', props: { uploadId: 'u1', url: '', caption: 'Pending' } };

  it('leaves out blocks still uploading, counting them', () => {
    const { editor } = open([
      { type: 'paragraph', content: 'kept' },
      pending,
      { type: 'video', props: { uploadId: 'u2', url: 'https://assets.example.invalid/done.mp4' } },
    ]);

    const { content, leftOut } = snapshotOf(editor.prosemirrorState.doc);

    expect(leftOut).toBe(1);
    expect(JSON.stringify(content)).not.toContain('"u1"');
    expect(JSON.stringify(content)).toContain('done.mp4');
    expect(() => editor.pmSchema.nodeFromJSON(content).check()).not.toThrow();
  });

  it('keeps a table cell valid when its only block was uploading', () => {
    const { editor } = open([tableBlock({ rows: [{ cells: [{ blocks: [pending] }, 'b'] }] })]);

    const { content, leftOut } = snapshotOf(editor.prosemirrorState.doc);

    expect(leftOut).toBe(1);
    const node = editor.pmSchema.nodeFromJSON(content);
    expect(() => node.check()).not.toThrow();
    expect(node.textContent).toBe('b');
  });

  it('drops a nested group whose only child was uploading, and a body of nothing else stays valid', () => {
    const { editor } = open([{ type: 'bulletListItem', content: 'item', children: [pending] }]);
    const nested = snapshotOf(editor.prosemirrorState.doc);
    expect(nested.leftOut).toBe(1);
    expect(() => editor.pmSchema.nodeFromJSON(nested.content).check()).not.toThrow();

    const only = open([pending]).editor;
    const alone = snapshotOf(only.prosemirrorState.doc);
    expect(alone.leftOut).toBe(1);
    expect(() => only.pmSchema.nodeFromJSON(alone.content).check()).not.toThrow();
  });

  it('drops a column whose only block was uploading, and lays out a group left with one column (inner#1314)', () => {
    const { editor } = open([
      { type: 'paragraph', content: 'lead' },
      {
        type: 'docColumnList',
        children: [
          { type: 'docColumn', children: [{ type: 'paragraph', content: 'left' }] },
          { type: 'docColumn', children: [pending] },
        ],
      },
    ]);

    const { content, leftOut } = snapshotOf(editor.prosemirrorState.doc);

    expect(leftOut).toBe(1);
    const node = editor.pmSchema.nodeFromJSON(content);
    expect(() => node.check()).not.toThrow();
    const lines: string[] = [];
    node.firstChild!.forEach((block) => lines.push(`${block.type.name}:${block.textContent}`));
    expect(lines).toEqual(['blockContainer:lead', 'blockContainer:left']);
  });

  it('keeps a group whose other columns stay, without the emptied one (inner#1314)', () => {
    const { editor } = open([
      {
        type: 'docColumnList',
        children: [
          { type: 'docColumn', children: [{ type: 'paragraph', content: 'one' }] },
          { type: 'docColumn', children: [pending] },
          { type: 'docColumn', children: [{ type: 'paragraph', content: 'three' }] },
        ],
      },
    ]);

    const node = editor.pmSchema.nodeFromJSON(snapshotOf(editor.prosemirrorState.doc).content);

    expect(() => node.check()).not.toThrow();
    const group = node.firstChild!.firstChild!;
    expect(group.type.name).toBe('docColumnList');
    expect(group.childCount).toBe(2);
    expect(group.textContent).toBe('onethree');
  });

  it('reads a group left with no columns as nothing (inner#1314)', () => {
    const { editor } = open([{ type: 'paragraph', content: 'lead' }]);
    const schema = editor.pmSchema;
    const doc = schema.nodes['doc']!.create(null, schema.nodes['blockGroup']!.create(null, [
      editor.prosemirrorState.doc.firstChild!.firstChild!,
      schema.nodes['docColumnList']!.create({ id: 'g' }),
    ]));

    const node = schema.nodeFromJSON(snapshotOf(doc).content);

    expect(() => node.check()).not.toThrow();
    expect(node.firstChild!.childCount).toBe(1);
  });

  it('keeps what is nested under a block still uploading, in its place', () => {
    const { editor } = open([
      { type: 'paragraph', content: 'before' },
      { ...pending, children: [{ type: 'paragraph', content: 'child one' }, { type: 'paragraph', content: 'child two' }] },
      { type: 'paragraph', content: 'after' },
    ]);

    const { content, leftOut } = snapshotOf(editor.prosemirrorState.doc);

    expect(leftOut).toBe(1);
    const node = editor.pmSchema.nodeFromJSON(content);
    expect(() => node.check()).not.toThrow();
    const lines: string[] = [];
    node.firstChild!.forEach((block) => lines.push(block.textContent));
    expect(lines).toEqual(['before', 'child one', 'child two', 'after']);
  });

  it('says which side of a line its alignments name (inner#2466)', () => {
    const { editor } = open([{ type: 'paragraph', content: 'kept' }]);

    const { content } = snapshotOf(editor.prosemirrorState.doc);

    expect(content['lineAlignment']).toBe(true);
    expect(() => editor.pmSchema.nodeFromJSON(content).check()).not.toThrow();
  });

  it('does not change the body it reads', () => {
    const { editor } = open([{ type: 'paragraph', content: 'kept' }, pending]);
    const before = json(editor);

    snapshotOf(editor.prosemirrorState.doc);

    expect(json(editor)).toEqual(before);
  });
});

/**
 * Each line's alignment, by its words.
 * @param node - A snapshot's JSON.
 * @returns They, table cells and nested blocks included.
 */
function alignments(node: Json): Record<string, unknown> {
  const children = (node['content'] as Json[] | undefined) ?? [];
  const words = children.map((child) => (child['text'] as string | undefined) ?? '').join('');
  const own = words === '' ? {} : { [words]: (node['attrs'] as Json)['textAlignment'] };
  return Object.assign(own, ...children.map(alignments));
}

describe('withLineAlignment (inner#2466)', () => {
  const at = (textAlignment: string, content: unknown, type = 'paragraph'): Record<string, unknown> => ({ type, content, props: { textAlignment } });

  /** A snapshot of every kind of line, taken before `left` came to mean the side a line starts at. */
  function before(): Json {
    const { editor } = open([
      at('right', ARABIC.lead),
      at('left', ARABIC.below),
      at('right', 'English'),
      at('right', `12 — «${ARABIC.a1}» 4K`),
      at('right', `HDR ${ARABIC.a1}`),
      at('right', '2026'),
      at('center', ARABIC.b1, 'heading'),
      at('justify', ARABIC.a2, 'heading'),
      { ...at('right', `${ARABIC.lead} 1`, 'heading'), children: [at('right', `${ARABIC.lead} 2`, 'bulletListItem')] },
      at('right', [{ type: 'math', props: { source: 'x^2' } }, ` ${ARABIC.b2}`]),
      { type: 'image', props: { url: 'https://assets.example.invalid/a.png', caption: ARABIC.lead, textAlignment: 'right' } },
      tableBlock({ rows: [{ cells: [{ blocks: [at('right', `${ARABIC.lead} 3`)] }, { blocks: [at('right', 'cell')] }] }] }),
    ]);
    const { lineAlignment: _mark, ...content } = snapshotOf(editor.prosemirrorState.doc).content;
    return content;
  }

  it('moves only a right-aligned line that reads right to left, in blocks, nested blocks and cells', () => {
    const content = before();

    expect(alignments(withLineAlignment(content))).toEqual({
      ...alignments(content),
      [ARABIC.lead]: 'left',
      [`12 — «${ARABIC.a1}» 4K`]: 'left',
      [`${ARABIC.lead} 1`]: 'left',
      [`${ARABIC.lead} 2`]: 'left',
      [` ${ARABIC.b2}`]: 'left',
      [`${ARABIC.lead} 3`]: 'left',
    });
  });

  it('changes nothing else, a right-aligned picture included, and leaves what it reads as it was', () => {
    const content = before();
    const read = JSON.stringify(content);
    const { editor } = open([]);
    const bare = (json: Json): string => JSON.stringify(editor.pmSchema.nodeFromJSON(json).toJSON()).replace(/"textAlignment":"\w+"/g, '');

    const converted = withLineAlignment(content);

    expect(JSON.stringify(content)).toBe(read);
    expect(bare(converted)).toBe(bare(content));
    expect(JSON.stringify(converted)).toMatch(/"type":"image","attrs":\{[^}]*"textAlignment":"right"/);
  });

  it('leaves a snapshot that says so alone', () => {
    const content = { ...before(), lineAlignment: true };

    expect(withLineAlignment(content)).toEqual(content);
  });
});
