// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * #904 验收 A10: undo never takes away what someone else wrote, and never
 * takes away what made a block that block.
 *
 * Tracking origins decides WHICH edits go on my stack; it says nothing about
 * what is destroyed when one of them is rolled back. Two people writing into
 * the same block share a container, and undoing my insert of that container
 * takes their text with it — synced to everyone, and absent from their undo
 * stack, so nobody can get it back.
 *
 * yjs guards that with a delete filter, and two things about it have to be
 * ours. The filter reads a set of node names and y-prosemirror's default holds
 * one — `paragraph` (`undo-plugin.js:45`). And the filter never sees the
 * container's ATTRIBUTES: an attribute is a map entry, so it fails the test for
 * a `ContentType` and stays deletable, which is how a heading came back without
 * its level and rendered as an h1.
 *
 * The blast radius grew with this migration. Three of the four props a block
 * can carry are new — `quoted`, `numbered`, `number` — and all three are
 * container attributes, so all three ride on this filter.
 */

import fc from 'fast-check';
import { describe, it, expect, afterEach, vi } from 'vitest';
import * as Y from 'yjs';
import { ySyncPluginKey } from 'y-prosemirror';
import { AllSelection, TextSelection } from '@tiptap/pm/state';
import { cellAround, CellSelection } from '@tiptap/pm/tables';
import { Mapping } from '@tiptap/pm/transform';

import { documentBodyFragment, encodeInitialSpaceContent } from '@breatic/shared';

import { buildDocumentEditor } from '@web/spaces/document/build-document-editor';
import {
  createDocumentUndo,
} from '@web/spaces/document/document-undo-blocknote';
import { deleteColumnAt, deleteRowAt, insertColumn, mergeSelectedCells, moveLineAt, splitCellAt } from '@web/spaces/document/document-table-run';
import { runBlockType } from '@web/spaces/document/document-block-run';
import { dropRowBeside } from '@web/spaces/document/document-column-drop';
import { moveRowTo } from '@web/spaces/document/document-drag-move';
import { moveRowsFromKeyboard } from '@web/spaces/document/document-keyboard-move';
import { wordsPut } from '@web/spaces/document/moved-words';
import { columnsBlock } from '@web/spaces/document/__tests__/column-fixtures';
import { pasteFormats, written } from '@web/spaces/document/__tests__/paste-harness';
import { tableBlock } from '@web/spaces/document/__tests__/table-fixtures';
import { clearAllDocSizes } from '@web/data/yjs/doc-size';
import { historyBeside } from '@web/data/yjs/history-beside';
import { nextHistoryStep } from '@web/data/yjs/history-step';
import { docName, getDoc, _resetForTests } from '@web/data/yjs/manager';
import { enterSize, realKind } from '@web/data/yjs/__tests__/helpers/history-fork-harness';
import { P_FULL } from '@web/data/yjs/__tests__/helpers/size-v2-fixtures';
import {
  clearDocument,
  documentSelectAllExtension,
} from '@web/spaces/document/document-select-all-guard';

const mounted: ReturnType<typeof buildDocumentEditor>[] = [];

afterEach(() => {
  mounted.splice(0).forEach((editor) => {
    editor.unmount();
  });
  clearAllDocSizes();
  _resetForTests();
});

/**
 * Every block-level node this document can hold.
 * @returns The block node names, excluding the document root itself.
 */
function blockNodeNames(): string[] {
  const { pmSchema } = buildDocumentEditor({
    fragment: documentBodyFragment(new Y.Doc()),
  });
  return Object.values(pmSchema.nodes)
    .filter((node) => node.isBlock && node.name !== 'doc')
    .map((node) => node.name)
    .sort();
}

/**
 * Plays out two people writing into one block, then undoes the first's edit.
 *
 * Built at the Yjs layer rather than through the editor, because that is the
 * only way to reach every block name in one loop: a list item holds text but a
 * group holds items, and the fallback block holds nothing at all.
 * @param blockName - The element both of them write into.
 * @returns What the shared body holds afterwards.
 */
function undoAfterAPeerAppends(blockName: string): string {
  const doc = new Y.Doc();
  const body = documentBodyFragment(doc);
  const { manager } = createDocumentUndo(doc);

  // Alice, on the origin the sync plugin stamps local edits with.
  doc.transact(() => {
    const block = new Y.XmlElement(blockName);
    block.insert(0, [new Y.XmlText('Plan')]);
    body.push([block]);
  }, ySyncPluginKey);

  // Bob, arriving over the wire — a different origin, so it is not on Alice's
  // stack and undoing it is not something she can do.
  doc.transact(() => {
    const block = body.get(0) as Y.XmlElement;
    (block.get(0) as Y.XmlText).insert(4, ' v2-from-bob');
  }, 'remote-peer');

  manager.undo();
  const after = body.toString();
  manager.destroy();
  doc.destroy();
  return after;
}

/**
 * The first text node anywhere under a node, in document order.
 *
 * Found by walking rather than by index, because how deep the text sits
 * depends on the block: BlockNote nests a content node inside a container, and
 * a list item nests further still.
 * @param node - Where to start looking.
 * @returns That text node, or null when the subtree holds none.
 */
function firstText(node: Y.XmlFragment | Y.XmlElement): Y.XmlText | null {
  for (let i = 0; i < node.length; i += 1) {
    const child: unknown = node.get(i);
    if (child instanceof Y.XmlText) {
      return child;
    }
    if (child instanceof Y.XmlElement) {
      const found = firstText(child);
      if (found !== null) {
        return found;
      }
    }
  }
  return null;
}

/**
 * The same scenario through a real editor, so the document has the shape
 * BlockNote produces — containers, content nodes and props included.
 * @param block - The block the first client writes.
 * @param peerText - What the second client appends into it.
 * @returns The shared body's markup after the first client undoes.
 */
async function undoThroughRealEditor(
  block: Readonly<Record<string, unknown>>,
  peerText: string,
): Promise<string> {
  const doc = new Y.Doc();
  const body = documentBodyFragment(doc);
  const { manager, extension: undoExtension } = createDocumentUndo(doc);
  const editor = buildDocumentEditor({
    fragment: body,
    extensions: [undoExtension],
  });
  const root = document.createElement('div');
  document.body.appendChild(root);
  editor.mount(root);
  mounted.push(editor);

  editor.replaceBlocks(editor.document, [block] as never);
  await new Promise((r) => setTimeout(r, 40));

  // Close the undo unit, so the peer's edit and the local one cannot be merged
  // into a single entry by the capture timeout.
  manager.stopCapturing();

  const text = firstText(body);
  if (text === null) {
    throw new Error('no text node in the body');
  }
  doc.transact(() => {
    text.insert(text.length, peerText);
  }, 'remote-peer');
  await new Promise((r) => setTimeout(r, 40));

  editor.undo();
  await new Promise((r) => setTimeout(r, 40));
  return body.toString();
}

describe('the set of protected names', () => {
  const blocks = blockNodeNames();

  it('has block types to protect at all', () => {
    // Guards the guard: a schema resolving to nothing would make every case
    // below pass vacuously.
    expect(blocks.length).toBeGreaterThan(1);
    expect(blocks).toContain('paragraph');
    expect(blocks).toContain('blockContainer');
  });

  it.each(blocks)('keeps a collaborator’s text inside a %s', (block) => {
    expect(undoAfterAPeerAppends(block)).toContain('v2-from-bob');
  });

  it.each(blocks)('still undoes the local edit inside a %s', (block) => {
    // The other half: protecting the container must not stop undo from doing
    // its job on what this client wrote.
    expect(undoAfterAPeerAppends(block)).not.toContain('Plan');
  });
});

describe('A10 — the block that survives comes back unchanged', () => {
  it('keeps the level of a heading', async () => {
    const after = await undoThroughRealEditor(
      { type: 'heading', props: { level: 3 }, content: 'Plan' },
      ' v2-from-bob',
    );
    expect(after).toContain('v2-from-bob');
    expect(after).toContain('level="3"');
  });

  it('keeps the three props this migration added', async () => {
    const after = await undoThroughRealEditor(
      {
        type: 'heading',
        props: { level: 2, quoted: true, numbered: true, number: 7 },
        content: 'Plan',
      },
      ' v2-from-bob',
    );
    expect(after).toContain('v2-from-bob');
    expect(after).toContain('quoted="true"');
    expect(after).toContain('numbered="true"');
    expect(after).toContain('number="7"');
  });
});

/**
 * A collaborator in a document of their own: yjs joins what one client writes in a row, whoever it was written for.
 * @param doc - The document they join.
 * @returns What has them write into its first text.
 */
function collaborator(doc: Y.Doc): (at: number, words: string) => void {
  const theirs = new Y.Doc();
  return (at, words) => {
    Y.applyUpdate(theirs, Y.encodeStateAsUpdate(doc, Y.encodeStateVector(theirs)));
    const text = firstText(documentBodyFragment(theirs))!;
    text.insert(Math.min(at, text.length), words);
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(theirs, Y.encodeStateVector(doc)), 'remote-peer');
  };
}

describe('a block the step gave another type, which replaces what it holds', () => {
  it.each(['heading', 'bulletListItem'])('keeps a collaborator\'s words with those around them in a %s, whichever way the history goes', async (type) => {
    const doc = new Y.Doc();
    const body = documentBodyFragment(doc);
    const { manager, extension } = createDocumentUndo(doc);
    const editor = buildDocumentEditor({ fragment: body, extensions: [extension] });
    editor.mount(document.body.appendChild(document.createElement('div')));
    mounted.push(editor);
    editor.replaceBlocks(editor.document, [{ type: 'paragraph', content: 'Zero words.' }, { type: 'paragraph', content: 'Tail.' }] as never);
    const text = (): string[] => editor.document.map((block) => { const { type: now, content } = block as { type: string; content: { text: string }[] }; return `${now}: ${content.map((run) => run.text).join('')}`; }).slice(0, 2);
    manager.clear();

    // With nobody in between it goes back and forth.
    editor.updateBlock(editor.document[0]!, { type } as never);
    manager.undo();
    expect(text()).toEqual(['paragraph: Zero words.', 'paragraph: Tail.']);
    manager.redo();
    expect(text()).toEqual([`${type}: Zero words.`, 'paragraph: Tail.']);

    collaborator(doc)(4, ' PEER');
    for (const go of ['undo', 'redo', 'undo'] as const) {
      manager[go]();
      expect(text()).toEqual([`${type}: Zero PEER words.`, 'paragraph: Tail.']);
    }
    expect(body.toString()).toContain('Zero PEER words.');
  });

  it('loses no word of a collaborator, whatever is typed, retyped, undone and redone around it', () => {
    const act = fc.oneof(
      fc.record({ do: fc.constantFrom('paragraph' as const, 'heading' as const, 'bulletListItem' as const, 'undo' as const, 'redo' as const, 'undo' as const) }),
      fc.record({ do: fc.constantFrom('type' as const, 'peer' as const), at: fc.nat(20) }),
    );
    fc.assert(fc.property(fc.array(act, { maxLength: 14 }), (acts) => {
      const doc = new Y.Doc();
      const body = documentBodyFragment(doc);
      const write = collaborator(doc);
      const { manager, extension } = createDocumentUndo(doc);
      const editor = buildDocumentEditor({ fragment: body, extensions: [extension] });
      const root = document.body.appendChild(document.createElement('div'));
      editor.mount(root);
      try {
        editor.replaceBlocks(editor.document, [{ type: 'paragraph', content: 'Zero words.' }, { type: 'paragraph', content: 'Tail.' }] as never);
        manager.clear();
        let peers = 0;
        for (const one of acts) {
          manager.stopCapturing();
          if (one.do === 'undo' || one.do === 'redo') manager[one.do]();
          else if (one.do === 'peer') {
            write(one.at, '#');
            peers += 1;
          } else if (one.do === 'type') {
            const { state } = editor.prosemirrorView!;
            editor.prosemirrorView!.dispatch(state.tr.insertText('o', 3 + Math.min(one.at, state.doc.resolve(3).parent.content.size)));
          } else editor.updateBlock(editor.document[0]!, { type: one.do } as never);
          expect(body.toString().split('#').length - 1).toBe(peers);
          expect(editor.prosemirrorState.doc.textContent.split('#').length - 1).toBe(peers);
          expect(body.toString()).toContain('Tail.');
        }
      } finally {
        editor.unmount();
        root.remove();
        manager.destroy();
      }
    }), { numRuns: 150 });
  }, 60_000);
});

describe('undo and redo of blocks a step made or gave another type (inner#2487)', () => {
  type Editor = ReturnType<typeof buildDocumentEditor>;

  /** A block of an editor's document; the schema's own types come out as `never`. */
  const blockAt = (editor: Editor, index: number): { id: string; type: string; children: { id: string }[] } => (editor.document as unknown as { id: string; type: string; children: { id: string }[] }[])[index]!;

  /**
   * Opens an editor on a document.
   * @param doc - The document.
   * @param extensions - What to register with it.
   * @returns The editor.
   */
  function open(doc: Y.Doc, extensions: ReturnType<typeof createDocumentUndo>['extension'][] = []): Editor {
    const editor = buildDocumentEditor({ fragment: documentBodyFragment(doc), extensions });
    editor.mount(document.body.appendChild(document.createElement('div')));
    mounted.push(editor);
    return editor;
  }

  /** The body, without what an editor fills in by itself. */
  const bodyOf = (doc: Y.Doc): string => documentBodyFragment(doc).toString().replaceAll(' number="undefined"', '');

  /**
   * Two users in one document that starts with two paragraphs.
   * @param doc - The first one's document.
   * @returns The user whose history it is, the other one, and the body.
   */
  function two(doc = new Y.Doc()): { me: Editor; peer: Editor; manager: Y.UndoManager; body: () => string } {
    const theirs = new Y.Doc();
    const { manager, extension } = createDocumentUndo(doc);
    const me = open(doc, [extension]);
    me.replaceBlocks(me.document, [{ type: 'paragraph', content: 'Zero words.' }, { type: 'paragraph', content: 'Tail.' }] as never);
    manager.clear();
    Y.applyUpdate(theirs, Y.encodeStateAsUpdate(doc));
    doc.on('update', (update, origin) => { if (origin !== 'peer') Y.applyUpdate(theirs, update, 'main'); });
    theirs.on('update', (update, origin) => { if (origin !== 'main') Y.applyUpdate(doc, update, 'peer'); });
    return { me, peer: open(theirs), manager, body: () => bodyOf(doc) };
  }

  const retype = (type: string, props?: object) => (editor: Editor): void => { editor.updateBlock(blockAt(editor, 0).id, { type, props } as never); };
  const dispatch = (edit: (tr: Editor['prosemirrorState']['tr'], schema: Editor['pmSchema']) => unknown) => (editor: Editor): void => {
    const view = editor.prosemirrorView!;
    const { tr } = view.state;
    edit(tr, view.state.schema as never);
    view.dispatch(tr);
  };
  const cut = dispatch((tr) => tr.delete(4, 8));
  const bold = dispatch((tr, schema) => tr.addMark(4, 8, schema.marks['bold']!.create()));
  const nestAfter = (index: number, content: string) => (editor: Editor): void => {
    editor.insertBlocks([{ type: 'paragraph', content }] as never, blockAt(editor, index).id, 'after');
    editor.setTextCursorPosition(blockAt(editor, index + 1).id);
    editor.nestBlock();
  };
  const addAfterFirst = (editor: Editor): void => { editor.insertBlocks([{ type: 'paragraph', content: 'Mine is new.' }] as never, blockAt(editor, 0).id, 'after'); };
  const cells = (...rows: string[][]): object => ({ type: 'table', content: { type: 'tableContent', rows: rows.map((row) => ({ cells: row })) } });

  it.each<[string,((editor: Editor) => void)[]]>([
    ['another type twice', [retype('heading'), retype('bulletListItem')]],
    ['another type three times', [retype('bulletListItem'), retype('numberedListItem'), retype('checkListItem')]],
    ['other levels', [retype('heading', { level: 1 }), retype('heading', { level: 2 }), retype('paragraph')]],
    ['words taken out of it', [retype('heading'), cut]],
    ['bold in it', [retype('heading'), bold]],
    ['typing around it', [dispatch((tr) => tr.insertText('XX', 5)), retype('heading'), cut, retype('paragraph')]],
    ['blocks nested in it', [nestAfter(0, 'Kid'), retype('heading'), (editor) => { editor.updateBlock(blockAt(editor, 0).children[0]!.id, { type: 'bulletListItem' } as never); }, retype('bulletListItem')]],
    ['the block gone', [retype('heading'), (editor) => { editor.removeBlocks([blockAt(editor, 0).id]); }]],
    ['a table in its place', [(editor) => { editor.replaceBlocks([blockAt(editor, 0).id], [cells(['a', 'b'], ['c', 'd'])] as never); }, (editor) => { editor.updateBlock(blockAt(editor, 0).id, cells(['a', 'bb'], ['c', 'd'], ['e', 'f']) as never); }]],
  ])('goes through every state one user left, back, forth and back: %s', (_what, steps) => {
    const { me, manager, body } = two();
    const states = [body()];
    for (const step of steps) {
      manager.stopCapturing();
      step(me);
      states.push(body());
    }
    const back = states.slice(0, -1).reverse();
    for (const [go, expected] of [['undo', back], ['redo', states.slice(1)], ['undo', back]] as const) {
      for (const state of expected) {
        manager[go]();
        expect(body()).toBe(state);
      }
    }
  });

  /** What a user did, and what somebody else did in it. */
  const changedByOthers: [string, (editor: Editor) => void, (editor: Editor) => void][] = [
    ['took words out of the block it gave another type', retype('heading'), cut],
    ['made words bold in it', retype('heading'), bold],
    ['gave it another level', retype('heading'), (editor) => { editor.updateBlock(blockAt(editor, 0).id, { props: { level: 3 } } as never); }],
    ['nested a block of their own in one it made', addAfterFirst, nestAfter(1, 'Theirs')],
    ['changed a cell of the table it made', (editor) => { editor.insertBlocks([cells(['a', 'b'])] as never, blockAt(editor, 0).id, 'after'); }, (editor) => {
      let at = 0;
      editor.prosemirrorState.doc.descendants((node, pos) => { if (node.text === 'a') at = pos + 1; });
      dispatch((tr) => tr.insertText('PEER', at))(editor);
    }],
  ];

  it.each(changedByOthers)('leaves it all as it is, whichever way the history goes, once somebody else %s', (_what, mine, theirs) => {
    const { me, peer, manager, body } = two();
    mine(me);
    theirs(peer);
    const left = body();
    for (const go of ['undo', 'redo', 'undo'] as const) {
      manager[go]();
      expect(body()).toBe(left);
      expect(bodyOf(documentOf(peer))).toBe(left);
    }
  });

  it.each(changedByOthers)('is judged for a full Space as what it writes, once somebody else %s', (_what, mine, theirs) => {
    const name = docName.documentSpace('p1', 's1');
    const { me, peer, manager } = two(getDoc(name));
    mine(me);
    theirs(peer);
    enterSize(name, P_FULL);
    const judged = nextHistoryStep(manager, 'undo');
    const wrote = realKind(manager, 'undo');
    expect(judged).toBe(wrote === 'none' ? 'remove' : wrote);
  });

  /** The document an editor writes. */
  const documentOf = (editor: Editor): Y.Doc => ySyncPluginKey.getState(editor.prosemirrorState).doc as Y.Doc;

  it('undoes the rest of a step somebody else changed one block of', () => {
    const { me, peer, manager, body } = two();
    me.insertBlocks([{ type: 'paragraph', content: 'One.' }, { type: 'paragraph', content: 'Two.' }] as never, blockAt(me, 1).id, 'after');
    dispatch((tr) => { tr.doc.descendants((node, pos) => { if (node.text === 'One.') tr.insertText('PEER ', pos); }); })(peer);
    manager.undo();
    expect(body()).toContain('PEER One.');
    expect(body()).not.toContain('Two.');
  });

  it('still takes back a block somebody else only commented on', () => {
    const { me, peer, manager, body } = two();
    addAfterFirst(me);
    dispatch((tr, schema) => { tr.doc.descendants((node, pos) => { if (node.text === 'Mine is new.') tr.addMark(pos, pos + 4, schema.marks['comment']!.create({ threadId: 't1', orphan: false })); }); })(peer);
    expect(body()).toContain('comment');
    manager.undo();
    expect(body()).not.toContain('Mine');
  });

  it('keeps what the user goes on to write in a block somebody else has changed apart from what made it', () => {
    const { me, peer, manager, body } = two();
    retype('heading')(me);
    cut(peer);
    const left = body();
    dispatch((tr) => tr.insertText('MINE', 5))(me);
    manager.undo();
    expect(body()).toBe(left);
    manager.undo();
    expect(body()).toBe(left);
  });

  /** Each block's words, with those of the blocks in it. */
  const outline = (editor: Editor): string => {
    type Block = { type: string; props: { colspan?: number }; content?: { text: string }[]; children: Block[] };
    const one = ({ type, props, content, children }: Block): string => {
      const inside = children.map(one).join(type === 'docTableRow' ? ' | ' : ', ');
      if (type === 'docTableRow') return `[${inside}]`;
      if (type === 'docTableCell') return `${(props.colspan ?? 1) > 1 ? `x${props.colspan} ` : ''}${inside}`;
      return `${(content ?? []).map(({ text }) => text).join('')}${inside === '' ? '' : `(${inside})`}`;
    };
    return (editor.document as unknown as Block[]).map(one).join('; ');
  };
  /** Types into the words given. */
  const typeAt = (words: string, text = 'PEER ') => dispatch((tr) => { tr.doc.descendants((node, pos) => { if (node.text?.includes(words)) tr.insertText(text, pos + node.text.indexOf(words)); }); });
  const takeOut = (words: string) => dispatch((tr) => { tr.doc.descendants((node, pos) => { const at = node.text?.indexOf(words) ?? -1; if (at >= 0) tr.delete(pos + at, pos + at + words.length); }); });
  const paragraphs = (...words: string[]) => (editor: Editor): void => { editor.replaceBlocks(editor.document, words.map((content) => ({ type: 'paragraph', content })) as never); };
  type Act = (editor: Editor) => void;
  /** Where words are. */
  const placeOf = (doc: Editor['prosemirrorState']['doc'], words: string): number => {
    let at = 0;
    doc.descendants((node, pos) => { if (node.text?.includes(words)) at = pos + node.text.indexOf(words); });
    return at;
  };
  /** Presses a key, ahead of the words given. */
  const press = (key: string, words?: string) => (editor: Editor): void => {
    const view = editor.prosemirrorView!;
    if (words !== undefined) dispatch((tr) => tr.setSelection(TextSelection.create(tr.doc, placeOf(tr.doc, words))))(editor);
    view.someProp('handleKeyDown', (handle) => handle(view, new KeyboardEvent('keydown', { key, code: key })));
  };
  /** Does something with words selected. */
  const overWords = (words: string, act: Act) => (editor: Editor): void => {
    dispatch((tr) => { const at = placeOf(tr.doc, words); tr.setSelection(TextSelection.create(tr.doc, at, at + words.length)); })(editor);
    act(editor);
  };
  const nest = (index: number) => (editor: Editor): void => {
    editor.setTextCursorPosition(blockAt(editor, index).id);
    editor.nestBlock();
  };
  const moveUp = (index: number) => (editor: Editor): void => {
    editor.setTextCursorPosition(blockAt(editor, index).id);
    editor.moveBlocksUp();
  };
  const outdent = (editor: Editor): void => {
    editor.setTextCursorPosition(blockAt(editor, 0).children[0]!.id);
    editor.unnestBlock();
  };
  const remove = (index: number) => (editor: Editor): void => { editor.removeBlocks([blockAt(editor, index).id]); };
  const table = (...rows: string[][]) => (editor: Editor): void => { editor.replaceBlocks(editor.document, [tableBlock({ rows: rows.map((row) => ({ cells: row })) }), { type: 'paragraph', content: 'Tail.' }] as never); };
  /** Where the cells of the tables are. */
  const cellsOf = (editor: Editor): number[] => {
    const at: number[] = [];
    editor.prosemirrorState.doc.descendants((node, pos) => { if (node.type.name === 'docTableCell') at.push(pos); });
    return at;
  };
  const placeOfCell = (editor: Editor, words: string): number => cellsOf(editor).findLast((at) => at < placeOf(editor.prosemirrorState.doc, words))!;
  const mergeFirstTwo = (editor: Editor): void => {
    const [first, second] = cellsOf(editor);
    dispatch((tr) => tr.setSelection(CellSelection.create(tr.doc, first!, second!)))(editor);
    mergeSelectedCells(editor);
  };

  /** Pastes what the editor copies from the start of some words to the end of others, ahead of a third. */
  const pasteCopy = (from: string, to: string, ahead: string): Act => (editor) => {
    const view = editor.prosemirrorView!;
    dispatch((tr) => tr.setSelection(TextSelection.create(tr.doc, placeOf(tr.doc, from), placeOf(tr.doc, to) + to.length)))(editor);
    view.focus();
    const copied = written(view.dom, 'copy');
    dispatch((tr) => tr.setSelection(TextSelection.create(tr.doc, placeOf(tr.doc, ahead))))(editor);
    pasteFormats(editor, copied);
  };
  /** Does something with all selected from the start of some words to the start of others. */
  const upTo = (from: string, to: string, act: Act): Act => (editor) => {
    dispatch((tr) => tr.setSelection(TextSelection.create(tr.doc, placeOf(tr.doc, from), placeOf(tr.doc, to))))(editor);
    act(editor);
  };
  const typeOver = dispatch((tr) => tr.insertText('X'));
  /** Gives the block some words are in another type. */
  const retypeAt = (words: string, type = 'heading'): Act => (editor) => {
    dispatch((tr) => tr.setSelection(TextSelection.create(tr.doc, placeOf(tr.doc, words))))(editor);
    editor.updateBlock(editor.getTextCursorPosition().block, { type } as never);
  };

  /** Moves the block some words are in up or down with the keys for it. */
  const moveByKey = (words: string, direction: 'up' | 'down'): Act => (editor) => {
    dispatch((tr) => tr.setSelection(TextSelection.create(tr.doc, placeOf(tr.doc, words))))(editor);
    moveRowsFromKeyboard(editor as never, direction);
  };

  /** Each a step that moves a block whole and joins or splits it. */
  const blocksMoved: [string, Act, Act][] = [
    ['joined two paragraphs and moved them up at once', paragraphs('Zero.', 'Two. and', 'Mid.', 'Three.'), (editor) => { press('Backspace', 'Mid.')(editor); moveByKey('Two.', 'up')(editor); }],
    ['moved the paragraph up and split it ahead of them at once', paragraphs('Zero.', 'One Two.', 'Three.'), (editor) => { moveByKey('Two.', 'up')(editor); press('Enter', 'Two.')(editor); }],
    ['moved the paragraph up and split it behind them at once', paragraphs('Zero.', 'Two. One', 'Three.'), (editor) => { moveByKey('Two.', 'up')(editor); press('Enter', 'One')(editor); }],
    ['moved the paragraph down and split it behind them at once', paragraphs('Zero.', 'Two. One', 'Three.', 'Four.'), (editor) => { moveByKey('Two.', 'down')(editor); press('Enter', 'One')(editor); }],
    ['split the paragraph and moved them up at once', paragraphs('Zero.', 'One Two.', 'Three.'), (editor) => { press('Enter', 'Two.')(editor); moveByKey('Two.', 'up')(editor); }],
  ];
  /** Each a step that moves "Two." into another block, or its block. */
  const wordsMoved: [string, Act, Act][] = [
    ['pasted two paragraphs ahead of them', paragraphs('One Two.', 'src Alpha', 'Beta src'), pasteCopy('Alpha', 'Beta ', 'Two.')],
    ['pressed Enter over the end of a paragraph and the start of theirs', paragraphs('One and', 'some Two.', 'Three.'), upTo('and', 'Two.', press('Enter'))],
    ['typed over the end of a paragraph and the start of theirs, which had one in it', (editor) => { paragraphs('One and', 'some Two.', 'Kid.', 'Three.')(editor); nest(2)(editor); }, upTo('and', 'Two.', typeOver)],
    ['typed over all from a paragraph into one nested in the next', (editor) => { paragraphs('One and', 'Mid.', 'some Two.', 'Three.')(editor); nest(2)(editor); }, upTo('and', 'Two.', typeOver)],
    ['typed over the end of a paragraph into the one nested in it', (editor) => { paragraphs('Zero.', 'One and', 'some Two.', 'Three.')(editor); nest(2)(editor); }, upTo('and', 'Two.', typeOver)],
    ['split the paragraph and made a heading of them at once', paragraphs('One Two.', 'Three.'), (editor) => { press('Enter', 'Two.')(editor); retypeAt('Two.')(editor); }],
    ['made a heading of the paragraph and split it at once', paragraphs('One Two.', 'Three.'), (editor) => { retypeAt('Two.')(editor); press('Enter', 'Two.')(editor); }],
    ['split the paragraph twice at once', paragraphs('One and Two.', 'Three.'), (editor) => { press('Enter', 'and')(editor); press('Enter', 'Two.')(editor); }],
    ['split the paragraph and put them together again at once', paragraphs('One Two.', 'Three.'), (editor) => { press('Enter', 'Two.')(editor); press('Backspace', 'Two.')(editor); }],
    ...blocksMoved,
  ];
  const others: [string, Act, RegExp][] = [
    ['types in them', typeAt('wo.'), /TPEER wo\./],
    ['makes list items of their paragraph', retypeAt('Two.', 'bulletListItem'), /Two\./],
    ['splits them off', press('Enter', 'wo.'), /T; wo\./],
  ];

  it.each(wordsMoved.flatMap(([what, start, mine]) => others.map(([how, theirs, left]) => [what, how, start, mine, theirs, left] as const)))('keeps words once, as they are now, whichever way the history goes, where the user %s and somebody else %s', (_what, _how, start, mine, theirs, left) => {
    const { me, peer, manager } = two();
    start(me);
    manager.clear();
    mine(me);
    expect(manager.undoStack).toHaveLength(1);
    theirs(peer);
    for (const go of ['undo', 'redo', 'undo', 'redo'] as const) {
      manager[go]();
      expect(outline(me)).toMatch(left);
      expect(outline(me).match(/wo\./g)).toHaveLength(1);
      expect(outline(peer)).toBe(outline(me));
    }
  });

  it.each(blocksMoved)('loses no word and doubles none, both ways, where the user %s and somebody else types in them', (_what, start, mine) => {
    const { me, peer, manager } = two();
    /** Every letter there is but the collaborator's, whatever block it is in. */
    const letters = (editor: Editor): string => [...outline(editor).replace('PEER', '').replace(/[^a-z]/gi, '')].sort().join('');
    start(me);
    manager.clear();
    const before = letters(me);
    mine(me);
    typeAt('wo.')(peer);
    for (const go of ['undo', 'redo', 'undo', 'redo'] as const) {
      manager[go]();
      expect(letters(me)).toBe(before);
      expect(outline(me)).toContain('TPEER wo.');
      expect(outline(peer)).toBe(outline(me));
    }
  });

  it.each(wordsMoved)('takes back what nobody else has touched, both ways, where the user %s', (_what, start, mine) => {
    const { me, manager } = two();
    start(me);
    manager.clear();
    const before = bodyOf(documentOf(me));
    mine(me);
    const after = bodyOf(documentOf(me));
    for (const [go, state] of [['undo', before], ['redo', after], ['undo', before], ['redo', after]] as const) {
      manager[go]();
      expect(bodyOf(documentOf(me))).toBe(state);
    }
  });

  it.each((['up', 'down'] as const).flatMap((direction) => ([
    ['takes one of them out', (editor: Editor): void => { editor.removeBlocks([blockAt(editor, direction === 'up' ? 2 : 3).id]); }, 'Top; Aaaa(Cccc); Zzzz'],
    ['moves one of them on', moveByKey('Eeee', 'down'), 'Top; Aaaa(Cccc); .*Eeee.*'],
  ] as [string, Act, string][]).map((one) => [direction, ...one] as const)))('puts back the rest of the nested paragraphs the user moved %s at once where somebody else %s', (direction, _what, theirs, left) => {
    const { me, peer, manager } = two();
    const nested = { type: 'paragraph', content: 'Aaaa', children: [{ type: 'paragraph', content: 'Cccc' }, { type: 'paragraph', content: 'Eeee' }] };
    me.replaceBlocks(me.document, [{ type: 'paragraph', content: 'Top' }, nested, { type: 'paragraph', content: 'Zzzz' }] as never);
    manager.clear();
    dispatch((tr) => tr.setSelection(TextSelection.create(tr.doc, placeOf(tr.doc, 'Cccc'), placeOf(tr.doc, 'Eeee') + 4)))(me);
    moveRowsFromKeyboard(me as never, direction);
    theirs(peer);
    const after = outline(me);
    for (const state of [left, after, left, after]) {
      manager[state === left ? 'undo' : 'redo']();
      expect(outline(me)).toMatch(new RegExp(`^${state.replace(/[()]/g, '\\$&')}$`));
      expect(outline(peer)).toBe(outline(me));
    }
  });

  /** Drags what is selected ahead of some words, or behind them. */
  const carry = (editor: Editor, by: string, behind = false): void => {
    const view = editor.prosemirrorView!;
    const box = { x: 0, y: 0, left: 0, top: 0, right: 100, bottom: 100, width: 100, height: 100, toJSON: () => ({}) } as DOMRect;
    view.focus();
    view.dom.parentElement!.dispatchEvent(new Event('dragstart', { bubbles: true }));
    view.dragging = { slice: view.serializeForClipboard(view.state.selection.content()).slice, move: true };
    for (const element of [view.dom, view.dom.firstElementChild as HTMLElement]) element.getBoundingClientRect = (): DOMRect => box;
    const at = placeOf(view.state.doc, by) + (behind ? by.length : 0);
    view.posAtCoords = (): { pos: number; inside: number } => ({ pos: at, inside: -1 });
    const event = Object.assign(new Event('drop', { bubbles: true, cancelable: true }), { clientX: 1, clientY: 1 });
    Object.defineProperty(event, 'dataTransfer', { value: { types: ['text/html'], files: [], items: [], getData: (): string => '<p>x</p>' } });
    view.dom.dispatchEvent(event);
    view.dragging = null;
  };
  /** Drags all from the start of some words to the end of others ahead of a third, or behind it. */
  const drag = (from: string, to: string, by: string, behind = false): Act => (editor) => {
    dispatch((tr) => tr.setSelection(TextSelection.create(tr.doc, placeOf(tr.doc, from), placeOf(tr.doc, to) + to.length)))(editor);
    carry(editor, by, behind);
  };
  /** Words of four letters each, `Aaaa` to `Gggg`. */
  interface Nested extends ReadonlyArray<string | Nested> { 0: string }
  type Words = string | Nested;
  const tree = (type: string, ...blocks: Words[]): Act => (editor) => {
    const one = (words: Words): object => typeof words === 'string' ? { type, content: words } : { type, content: words[0], children: words.slice(1).map((nested) => one(nested as Words)) };
    editor.replaceBlocks(editor.document, blocks.map(one) as never);
  };
  /** Each word's letters, and which block they are in. */
  const wordsIn = (editor: Editor): Map<string, { times: number; block: string }> => {
    const found = new Map<string, { times: number; block: string }>();
    editor.prosemirrorState.doc.descendants((node, pos) => {
      if (!node.isText) return;
      const $at = editor.prosemirrorState.doc.resolve(pos);
      const block = $at.node($at.depth - 1).attrs['id'] as string;
      for (const letter of node.text!.replace(/[^a-g]/gi, '')) {
        const word = `${letter.toUpperCase()}${letter.toLowerCase().repeat(3)}`;
        found.set(word, { times: (found.get(word)?.times ?? 0) + 1, block });
      }
    });
    return found;
  };
  /** Undoes, both ways, what moved words somebody else then changed: each word stays there once, as they left it. Asked for all, the words that stayed in their block too. */
  const keepsWordsOnce = (start: Act, mine: Act, all = false): string[] => {
    const wrong: string[] = [];
    const theirs: [string, (word: string) => Act, (word: string) => RegExp][] = [
      ['typed in', (word) => typeAt(word.slice(1), 'X'), (word) => new RegExp(`${word[0]}X${word.slice(1)}`)],
      ['made a heading', (word) => retypeAt(word), (word) => new RegExp(word)],
    ];
    const first = two();
    start(first.me);
    const before = wordsIn(first.me);
    first.manager.clear();
    mine(first.me);
    if (all && first.manager.undoStack.length === 0) return ['nothing done'];
    const moved = [...wordsIn(first.me)].filter(([word, { block, times }]) => times === 4 && before.has(word) && (all || before.get(word)!.block !== block)).map(([word]) => word);
    for (const word of moved) {
      for (const [how, act, left] of theirs) {
        const { me, peer, manager } = two();
        start(me);
        manager.clear();
        mine(me);
        act(word)(peer);
        for (const go of ['undo', 'redo', 'undo'] as const) {
          manager[go]();
          const now = outline(me);
          if (wordsIn(me).get(word)?.times !== 4 || !left(word).test(now) || outline(peer) !== now) { wrong.push(`${word} ${how}, ${go}: ${now}`); break; }
        }
      }
    }
    return moved.length === 0 ? ['nothing moved'] : wrong;
  };

  const trees: [string, Act, string[]][] = [
    ['paragraphs', tree('paragraph', 'Aaaa', 'Bbbb', 'Cccc'), ['Aaaa', 'Bbbb', 'Cccc']],
    ['a paragraph with one in it', tree('paragraph', ['Aaaa', 'Bbbb'], 'Cccc'), ['Aaaa', 'Bbbb', 'Cccc']],
    ['paragraphs with two and one in them', tree('paragraph', ['Aaaa', 'Bbbb', 'Cccc'], ['Dddd', 'Eeee'], 'Ffff'), ['Aaaa', 'Bbbb', 'Cccc', 'Dddd', 'Eeee']],
    ['a paragraph in one in another', tree('paragraph', ['Aaaa', ['Bbbb', 'Cccc'], 'Dddd'], ['Eeee', 'Ffff'], 'Gggg'), ['Aaaa', 'Bbbb', 'Cccc', 'Dddd']],
    ['nested list items', tree('bulletListItem', ['Aaaa', 'Bbbb'], ['Cccc', 'Dddd'], 'Eeee'), ['Aaaa', 'Bbbb', 'Cccc', 'Dddd']],
  ];
  it.each(trees)('keeps a word once that a key moved and somebody else changed, in %s', (_what, start, words) => {
    const wrong = words.flatMap((word) => (['Backspace', 'Delete', 'Enter'] as const).flatMap((key) => {
      const mine: Act = (editor) => {
        dispatch((tr) => tr.setSelection(TextSelection.create(tr.doc, placeOf(tr.doc, word) + (key === 'Delete' ? 4 : 0))))(editor);
        press(key)(editor);
      };
      return keepsWordsOnce(start, mine).filter((one) => one !== 'nothing moved').map((one) => `${key} at ${word}: ${one}`);
    }));
    expect(wrong).toEqual([]);
  });

  /** Presses Enter ahead of a word in a toggle that is open. */
  const pressIn = (word: string): Act => (editor) => {
    editor.updateBlock(blockAt(editor, 0).id, { props: { isToggleable: true } } as never);
    window.localStorage.setItem(`toggle-${blockAt(editor, 0).id}`, 'true');
    press('Enter', word)(editor);
  };
  const five = tree('paragraph', 'Zz Aaaa Bbbb zz', 'Cccc Dddd', 'zz Eeee', ['zz Ffff', 'Gggg'], 'zz.');
  const tabled = (editor: Editor): void => { editor.replaceBlocks(editor.document, [{ type: 'paragraph', content: 'Zz Aaaa zz Bbbb' }, tableBlock({ rows: [{ cells: ['Cccc', 'Dddd'] }, { cells: ['Eeee', 'Ffff'] }] }), { type: 'paragraph', content: 'zz.' }] as never); };
  it.each<[string, Act, Act]>([
    ['dragged a word into another paragraph', five, drag('Aaaa', 'Aaaa', 'Eeee')],
    ['dragged a word behind another paragraph', five, drag('Aaaa', 'Aaaa', 'Eeee', true)],
    ['dragged a word up into another paragraph', five, drag('Eeee', 'Eeee', 'Bbbb')],
    ['dragged the end of a paragraph and the start of the next into another', five, drag('Bbbb', 'Cccc', 'Eeee')],
    ['dragged the end of a paragraph, all of the next and the start of a third up', five, drag('Dddd', 'Ffff', 'Bbbb')],
    ['dragged words into a paragraph in another', five, drag('Bbbb', 'Cccc', 'Gggg')],
    ['dragged a word into a cell of a table', tabled, drag('Aaaa', 'Aaaa', 'Dddd')],
    ['dragged a word out of a cell of a table', tabled, drag('Dddd', 'Dddd', 'Bbbb')],
    ['pasted two paragraphs ahead of a word', five, pasteCopy('Bbbb', 'Cccc', 'Eeee')],
    ['pasted two paragraphs into a paragraph with one in it', five, pasteCopy('Bbbb', 'Cccc', 'Ffff')],
    ['typed over the end of a paragraph and the start of the next', five, upTo('Bbbb', 'Dddd', typeOver)],
    ['pressed Enter over the end of a paragraph and the start of the next', five, upTo('Bbbb', 'Dddd', press('Enter'))],
    ['deleted from a paragraph into one in another', five, upTo('Eeee', 'Gggg', press('Delete'))],
    ['pressed Enter in an open toggle heading', tree('heading', ['Zz Aaaa', 'Bbbb'], 'Cccc'), pressIn('Aaaa')],
    ['pressed Enter in an open toggle heading with nothing in it', tree('heading', 'Zz Aaaa', 'Cccc'), pressIn('Aaaa')],
  ])('keeps each word once that moved and somebody else changed, where the user %s', (_what, start, mine) => {
    expect(keepsWordsOnce(start, mine)).toEqual([]);
  });

  /** A line of the document, by its words. */
  const blockWith = (editor: Editor, word: string): string => wordsIn(editor).get(word)!.block;
  const columned = (editor: Editor): void => { editor.replaceBlocks(editor.document, [{ type: 'paragraph', content: 'Zz Aaaa' }, columnsBlock(['Bbbb', 'Cccc'], ['Dddd']), { type: 'paragraph', content: 'Eeee', children: [{ type: 'paragraph', content: 'Ffff' }] }, { type: 'paragraph', content: 'zz.' }] as never); };
  const beside = (word: string, by: string, side: 'left' | 'right'): Act => (editor) => { expect(dropRowBeside(editor as never, blockWith(editor, word), blockWith(editor, by), side)).toBe(true); };
  /** Does something with the cells from one word's to another's selected. */
  const overCells = (from: string, to: string, act: Act): Act => (editor) => {
    const cell = (word: string): number => cellAround(editor.prosemirrorState.doc.resolve(placeOf(editor.prosemirrorState.doc, word)))!.pos;
    dispatch((tr) => tr.setSelection(CellSelection.create(tr.doc, cell(from), cell(to))))(editor);
    act(editor);
  };
  const merged = (editor: Editor): void => { tabled(editor); overCells('Cccc', 'Eeee', mergeSelectedCells)(editor); };
  const inLine = (word: string, act: Act): Act => (editor) => { editor.setTextCursorPosition(blockWith(editor, word)); act(editor); };
  it.each<[string, Act, Act]>([
    ['moved a paragraph up', five, inLine('Eeee', (editor) => { editor.moveBlocksUp(); })],
    ['moved a paragraph down', five, inLine('Aaaa', (editor) => { editor.moveBlocksDown(); })],
    ['indented a paragraph with one in it', five, inLine('Ffff', (editor) => { editor.nestBlock(); })],
    ['brought a paragraph out', five, inLine('Gggg', (editor) => { editor.unnestBlock(); })],
    ['made list items of all', five, (editor) => { dispatch((tr) => tr.setSelection(new AllSelection(tr.doc)))(editor); runBlockType(editor as never, 'bullet-list'); }],
    ['made a heading of some', five, upTo('Bbbb', 'Eeee', (editor) => { runBlockType(editor as never, 'heading-1'); })],
    ['made two columns of two paragraphs', five, beside('Eeee', 'Aaaa', 'right')],
    ['put a paragraph into columns', columned, beside('Eeee', 'Dddd', 'left')],
    ['moved a paragraph to another column', columned, beside('Bbbb', 'Dddd', 'right')],
    ['took the last out of a column', columned, beside('Dddd', 'Aaaa', 'left')],
    ['deleted across columns', columned, upTo('Cccc', 'Dddd', press('Delete'))],
    ['merged two cells', tabled, overCells('Cccc', 'Dddd', mergeSelectedCells)],
    ['merged all cells', tabled, overCells('Cccc', 'Ffff', mergeSelectedCells)],
    ['split a cell', merged, (editor) => { splitCellAt(editor, cellsOf(editor)[0]!); }],
    ['added a column', merged, (editor) => { insertColumn(editor, cellsOf(editor)[1]!, 'left'); }],
    ['deleted a column', merged, (editor) => { deleteColumnAt(editor, cellsOf(editor)[1]!); }],
    ['deleted a row', merged, (editor) => { deleteRowAt(editor, cellsOf(editor)[2]!); }],
    ['moved a row', tabled, (editor) => { moveLineAt(editor as never, cellsOf(editor)[2]!, 'row', 0); }],
    ['pasted a cell over another', tabled, (editor) => {
      const view = editor.prosemirrorView!;
      overCells('Cccc', 'Cccc', () => { view.focus(); })(editor);
      const copied = written(view.dom, 'copy');
      overCells('Ffff', 'Ffff', () => { pasteFormats(editor, copied); })(editor);
    }],
  ])('keeps every word once that somebody else changed, where the user %s', (_what, start, mine) => {
    expect(keepsWordsOnce(start, mine, true)).toEqual([]);
  });

  const dragCells = (from: string, to: string, by: string): Act => overCells(from, to, (editor) => { carry(editor, by); });
  const cellsOfTwo = (editor: Editor): void => {
    const cell = (...lines: string[]): object => ({ blocks: lines.map((content) => ({ type: 'paragraph', content })) });
    editor.replaceBlocks(editor.document, [tableBlock({ rows: [{ cells: ['Name', cell('Aaaa', 'Bbbb')] }, { cells: ['Notes', 'Kkkk'] }] } as never), { type: 'paragraph', content: 'zz.' }, tableBlock({ rows: [{ cells: ['P', 'Q'] }, { cells: ['R', 'S'] }] }), { type: 'paragraph', content: 'end' }] as never);
  };
  const read = paragraphs('Read the thing', 'mid', 'one 22');
  const theWord = drag('the ', 'the ', '22');
  const twoLines = tree('paragraph', 'Zz Aaaa Bbbb zz', 'Cccc Dddd', 'mid', ['zz Ffff', 'Gggg'], 'zz.');
  const coded = (editor: Editor): void => { paragraphs('Zz Aaaa Bbbb zz', 'Cccc Dddd', 'mid', 'zz ')(editor); editor.updateBlock(blockAt(editor, 3).id, { type: 'codeBlock' } as never); };
  const math = { type: 'math', props: { source: 'x^2' } };
  const lineOf = (...content: unknown[]): Act => (editor) => { editor.replaceBlocks(editor.document, [{ type: 'paragraph', content }, { type: 'paragraph', content: 'mid' }, { type: 'paragraph', content: 'zz.' }] as never); };
  const [formula, formulaLast] = [lineOf('Zz Aaaa ', math, ' Bbbb zz'), lineOf('Zz Aaaa ', math, 'Bbbb zz')];
  const onFormula = (act: (tr: Editor['prosemirrorState']['tr'], pos: number) => void): Act => dispatch((tr) => { tr.doc.descendants((node, pos) => { if (node.type.name === 'math') act(tr, pos); }); });
  const dragFormula: Act = (editor) => {
    onFormula((tr, pos) => { tr.setSelection(TextSelection.create(tr.doc, placeOf(tr.doc, 'Aaaa'), pos + 1)); })(editor);
    carry(editor, 'zz.');
  };
  /** The document's outline and its formulas. */
  const allOf = (editor: Editor): string => {
    const formulas: string[] = [];
    editor.prosemirrorState.doc.descendants((node) => { if (node.type.name === 'math') formulas.push(node.attrs['source'] as string); });
    return [outline(editor), ...formulas].join(' ');
  };
  const family = tree('paragraph', 'Zz Bbbb zz', ['Cccc zz', 'zz Dddd'], 'mid', 'pppp', 'zz.');
  const parent = tree('paragraph', 'Zz Aaaa', ['Bbbb zz', 'Cccc'], 'mid', 'zz.');
  const parentOfEmpty = tree('paragraph', 'Zz Aaaa', ['Bbbb zz', ''], 'mid', 'zz.');
  const dragLines = drag('Aaaa', 'Bbbb', 'zz.');
  const half = lineOf('Zz Aaaa Bbbb Cccc zz');
  const dragWord = drag('Cccc', 'Cccc', 'zz.');
  const addUnder = (words: string): Act => (editor) => {
    dispatch((tr) => tr.setSelection(TextSelection.create(tr.doc, placeOf(tr.doc, words))))(editor);
    editor.insertBlocks([{ type: 'paragraph', content: 'PEER' }] as never, (editor.getTextCursorPosition().block as { id: string }).id, 'after');
    dispatch((tr) => tr.setSelection(TextSelection.create(tr.doc, placeOf(tr.doc, 'PEER'))))(editor);
    editor.nestBlock();
  };
  const typeInEmptyLine: Act = dispatch((tr) => { let at = 0; tr.doc.descendants((node, pos) => { if (at === 0 && node.type.name === 'paragraph' && node.childCount === 0) at = pos + 1; }); tr.insertText('PEER', at); });

  it.each<[string, Act, Act, Act]>([
    ['typed in one of two paragraphs dragged out of a cell', cellsOfTwo, drag('Aaaa', 'Bbbb', 'zz.'), typeAt('aaa', 'X')],
    ['typed in the other', cellsOfTwo, drag('Aaaa', 'Bbbb', 'zz.'), typeAt('bbb', 'X')],
    ['typed in all that was in a cell', cellsOfTwo, drag('Kkkk', 'Kkkk', 'zz.'), typeAt('kkk', 'X')],
    ['typed in two paragraphs of a cell dragged into a word', cellsOfTwo, drag('Aaaa', 'Bbbb', 'z.'), typeAt('aaa', 'X')],
    ['typed in a cell dragged to another table', cellsOfTwo, dragCells('Kkkk', 'Kkkk', 'R'), typeAt('kkk', 'X')],
    ['typed in a row dragged to another table', cellsOfTwo, dragCells('Notes', 'Kkkk', 'R'), typeAt('kkk', 'X')],
    ['typed in a table dragged to another', cellsOfTwo, dragCells('Name', 'Kkkk', 'P'), typeAt('aaa', 'X')],
    ['typed in a word that begins as what was behind it does', read, theWord, typeAt('he ', 'X')],
    ['made a heading of where a word went', read, theWord, retypeAt('one')],
    ['typed in two lines dragged to one with a line in it', twoLines, drag('Bbbb', 'Cccc', 'Ffff', true), typeAt('bbb', 'X')],
    ['typed in two lines dragged into code', coded, drag('Bbbb', 'Cccc', 'zz ', true), typeAt('bbb', 'X')],
    ['typed in one of a paragraph, another and half of the one in it', family, drag('Bbbb', 'zz ', 'pp'), typeAt('ccc', 'X')],
    ['edited the formula among words', formula, drag('Aaaa', 'Bbbb', 'zz.'), onFormula((tr, pos) => { tr.setNodeAttribute(pos, 'source', 'PEER'); })],
    ['deleted the formula at the end of words', formulaLast, dragFormula, onFormula((tr, pos) => { tr.delete(pos, pos + 1); })],
    ['deleted the paragraph a word came from', read, theWord, remove(0)],
    ['deleted the one a word came from, and typed in the word', read, theWord, (editor) => { remove(0)(editor); typeAt('the', 'X')(editor); }],
    ['deleted the one a word went to', read, theWord, remove(2)],
    ['deleted the table words came from', cellsOfTwo, drag('Aaaa', 'Bbbb', 'zz.'), remove(0)],
    ['typed behind the words of a block that moved along', parent, dragLines, dispatch((tr) => tr.insertText('X', placeOf(tr.doc, 'Cccc') + 4))],
    ['typed ahead of them', parent, dragLines, typeAt('Cccc', 'X')],
    ['added a block under one that moved along', parent, dragLines, addUnder('Cccc')],
    ['typed in an empty block that moved along', parentOfEmpty, dragLines, typeInEmptyLine],
    ['made a heading of the paragraph a word came from', half, dragWord, retypeAt('Aaaa')],
    ['broke the line a word came from ahead of a line break', lineOf('Zz Aaaa\nBbbb Cccc zz'), dragWord, press('Enter', 'aaa')],
    ['broke it ahead of a formula', lineOf('Zz Aaaa ', math, ' Bbbb Cccc zz'), dragWord, press('Enter', 'aaa')],
  ])('leaves a drag whole, both ways, where somebody else %s, and takes back what was done before it', (_what, start, mine, theirs) => {
    const { me, peer, manager } = two();
    start(me);
    me.insertBlocks([{ type: 'paragraph', content: 'last' }] as never, (me.document as { id: string }[]).at(-1)!.id, 'after');
    manager.clear();
    typeAt('last', 'earlier ')(me);
    manager.stopCapturing();
    const before = outline(me);
    mine(me);
    expect(outline(me)).not.toBe(before);
    theirs(peer);
    const left = allOf(me);
    for (const [go, now] of [['undo', left.replace('earlier ', '')], ['redo', left], ['undo', left.replace('earlier ', '')]] as const) {
      manager[go]();
      expect(allOf(me)).toBe(now);
      expect(allOf(peer)).toBe(now);
    }
  });

  const typeInEmptyCell: Act = (editor) => {
    const at = cellsOf(editor).find((cell) => editor.prosemirrorState.doc.nodeAt(cell)!.textContent === '')!;
    dispatch((tr) => tr.insertText('PEER', at + 3))(editor);
  };

  it.each<[string, Act, string, string]>([
    ['a cell dragged to another table', dragCells('Kkkk', 'Kkkk', 'R'), '[Notes | PEER, Kkkk]', '[Notes | PEER]); zz.; ([P | Q], [Kkkk | S])'],
    ['a cell dragged out', dragCells('Kkkk', 'Kkkk', 'zz.'), '[Notes | PEER, Kkkk]', '[Notes | PEER]); ([Kkkk]); zz.'],
    ['a row dragged to another table', dragCells('Notes', 'Kkkk', 'R'), '[PEER, Notes | Kkkk]', '[PEER | ]); zz.; ([P | Q], [Notes | Kkkk])'],
    ['all words of a cell dragged out', drag('Kkkk', 'Kkkk', 'zz.'), '[Notes | KkkkPEER]', '[Notes | PEER]); Kkkkzz.'],
  ])('takes %s back whole, both ways, where somebody else typed in the cell it left empty', (_what, mine, back, there) => {
    const { me, peer, manager } = two();
    cellsOfTwo(me);
    manager.clear();
    const before = outline(me);
    mine(me);
    typeInEmptyCell(peer);
    for (const go of ['undo', 'redo', 'undo'] as const) {
      manager[go]();
      if (go === 'redo') expect(outline(me)).toContain(there);
      else expect(outline(me)).toBe(before.replace('[Notes | Kkkk]', back));
      expect(outline(peer)).toBe(outline(me));
    }
  });

  it('leaves two paragraphs one where the user typed over the end of one and the start of the other, once somebody else edited the formula that moved', () => {
    const { me, peer, manager } = two();
    me.replaceBlocks(me.document, [{ type: 'paragraph', content: 'Read Cccc' }, { type: 'paragraph', content: ['zz ', math, ' Bbbb'] }] as never);
    manager.clear();
    dispatch((tr) => tr.insertText('Q', placeOf(tr.doc, 'Cccc'), placeOf(tr.doc, 'zz ') + 3))(me);
    expect(outline(me)).toBe('Read Q Bbbb');
    onFormula((tr, pos) => { tr.setNodeAttribute(pos, 'source', 'PEER'); })(peer);
    const left = allOf(me);
    for (const go of ['undo', 'redo', 'undo'] as const) {
      manager[go]();
      expect(allOf(me)).toBe(left);
      expect(allOf(peer)).toBe(left);
    }
  });

  it.each(['Aaaa', 'Bbbb', 'Cccc'])('leaves two paragraphs joined and made a heading in one step as they are once somebody else typed at %s in it', (word) => {
    const { me, peer, manager } = two();
    tree('paragraph', 'Aaaa ', 'Bbbb Cccc', 'mid', 'zz.')(me);
    manager.clear();
    press('Backspace', 'Bbbb')(me);
    retypeAt('Aaaa')(me);
    typeAt(word, 'X')(peer);
    const joined = outline(me);
    for (const go of ['undo', 'redo', 'undo'] as const) {
      manager[go]();
      expect(outline(me)).toBe(joined);
      expect(outline(peer)).toBe(joined);
    }
  });

  const putInLine = (name: string): Act => dispatch((tr) => { const at = placeOf(tr.doc, 'Bbbb'); tr.insert(at, tr.doc.type.schema.nodes[name]!.create()); });

  const swap = (from: string, to: string): Act => dispatch((tr) => { const at = placeOf(tr.doc, from); tr.insertText(to, at, at + from.length); });
  it.each<[string, Act, string, Act, string]>([
    ['took out the word beside the place it came from', half, 'Cccc', takeOut('Bbbb '), 'Zz Aaaa Cccc zz; mid; zz.'],
    ['typed beside it', half, 'Cccc', typeAt('Bbbb', 'X'), 'Zz Aaaa XBbbb Cccc zz; mid; zz.'],
    ['wrote the letter behind it anew', lineOf('Zz aaaa Bbbb'), 'Zz ', swap('a', 'A'), 'Zz Aaaa Bbbb; mid; zz.'],
    ['took out the space ahead of it', lineOf('Aaaa Bbbb'), 'Bbbb', takeOut(' '), 'AaaaBbbb; mid; zz.'],
    ['wrote one sign for the spaces on both sides of it', half, 'Bbbb', swap('  ', '-'), 'Zz AaaaBbbb-Cccc zz; mid; zz.'],
    ['broke the line ahead of it', half, 'Cccc', press('Enter', 'Bbbb'), 'Zz Aaaa Cccc; Bbbb  zz; mid; zz.'],
  ])('takes a word dragged away back where somebody else %s', (_what, start, word, theirs, back) => {
    const { me, peer, manager } = two();
    start(me);
    manager.clear();
    drag(word, word, 'zz.')(me);
    theirs(peer);
    const moved = outline(me);
    for (const [go, now] of [['undo', back], ['redo', moved], ['undo', back]] as const) {
      manager[go]();
      expect(outline(me)).toBe(now);
      expect(outline(peer)).toBe(now);
    }
  });

  it.each<[string, Act, string]>([
    ['a formula', putInLine('math'), 'Zz Aaaa XBbbb Cccc zz; mid; zz.'],
    ['a line break', putInLine('hardBreak'), 'Zz Aaaa \nXBbbb Cccc zz; mid; zz.'],
    ['a formula and words behind it', (editor) => { putInLine('math')(editor); dispatch((tr) => tr.insertText('so ', placeOf(tr.doc, 'Bbbb')))(editor); }, 'Zz Aaaa so XBbbb Cccc zz; mid; zz.'],
  ])('leaves the line where the user put %s once somebody else typed right behind it', (_what, mine, left) => {
    const { me, peer, manager } = two();
    half(me);
    manager.clear();
    mine(me);
    typeAt('Bbbb', 'X')(peer);
    for (const go of ['undo', 'redo', 'undo'] as const) {
      manager[go]();
      expect(outline(me)).toBe(left);
      expect(outline(peer)).toBe(left);
    }
  });

  it.each<[string, string, Act | null, string]>([
    ['a formula', 'math', null, 'Zz Aaaa BXbbb Cccc zz; mid; zz.'],
    ['a line break', 'hardBreak', null, 'Zz Aaaa \nBXbbb Cccc zz; mid; zz.'],
    ['a formula, and later broke the line,', 'math', press('Enter', 'Bbbb'), 'Zz Aaaa ; BXbbb Cccc zz; mid; zz.'],
    ['a line break, and later broke the line,', 'hardBreak', press('Enter', 'Bbbb'), 'Zz Aaaa \n; BXbbb Cccc zz; mid; zz.'],
    ['a line break, and later dragged words behind it,', 'hardBreak', drag('Bbbb', 'Cccc', 'zz.'), 'Zz Aaaa \n zz; mid; BXbbb Cccczz.'],
  ])('leaves the line where the user put %s once somebody else typed in the words behind it', (_what, name, then, left) => {
    const { me, peer, manager } = two();
    half(me);
    manager.clear();
    putInLine(name)(me);
    manager.stopCapturing();
    then?.(me);
    typeAt('bbb', 'X')(peer);
    expect(outline(me)).toBe(left);
    for (const go of ['undo', 'undo', 'redo', 'redo', 'undo'] as const) {
      manager[go]();
      expect(outline(me)).toBe(left);
      expect(outline(peer)).toBe(left);
    }
  });

  it.each(['math', 'hardBreak'])('takes back a %s put in a line where somebody else typed ahead of it', (name) => {
    const { me, peer, manager } = two();
    half(me);
    manager.clear();
    putInLine(name)(me);
    typeAt('aaa', 'X')(peer);
    manager.undo();
    expect(allOf(me)).toBe('Zz AXaaa Bbbb Cccc zz; mid; zz.');
    manager.redo();
    expect(outline(peer)).toBe(`Zz AXaaa ${name === 'math' ? '' : '\n'}Bbbb Cccc zz; mid; zz.`);
  });

  it('reads only the blocks a drag wrote words in, however long the document', () => {
    const { me, manager } = two();
    paragraphs(...Array.from({ length: 60 }, (_, index) => `line ${index}`), 'Read the thing', 'one 22')(me);
    manager.clear();
    theWord(me);
    const reads = vi.spyOn(Y.XmlText.prototype, 'toDelta');
    expect(wordsPut(documentOf(me), manager.undoStack.at(-1)!)).toHaveLength(1);
    expect(reads.mock.calls.length).toBeLessThan(3);
    reads.mockRestore();
  });

  it.each<[string, Act, Act, Act]>([
    ['beside a word where it went', read, theWord, typeAt('one', 'X')],
    ['where a word came from', read, theWord, typeAt('Read', 'X')],
    ['in another cell of the table words came from', cellsOfTwo, drag('Aaaa', 'Bbbb', 'zz.'), typeAt('Name', 'X')],
    ['in another paragraph', family, drag('Bbbb', 'zz ', 'pp'), typeAt('mid', 'X')],
  ])('takes a drag back whole, both ways, where somebody else typed %s', (_what, start, mine, theirs) => {
    const { me, peer, manager } = two();
    start(me);
    manager.clear();
    const before = outline(me);
    mine(me);
    const after = outline(me);
    theirs(peer);
    for (const [go, now] of [['undo', before], ['redo', after], ['undo', before]] as const) {
      manager[go]();
      expect(outline(me).replace('X', '')).toBe(now);
      expect(outline(me)).toContain('X');
      expect(outline(peer)).toBe(outline(me));
    }
  });

  it.each<[string, Act, string]>([
    ['indents it', nest(1), 'One.(Two.); (Three., Four.); Tail.'],
    ['deletes it', remove(1), 'One.; (Three., Four.); Tail.'],
  ])('leaves the paragraphs in the one the user split at its end where they went, both ways, once somebody else %s', (_what, theirs, left) => {
    const { me, peer, manager } = two();
    tree('paragraph', 'One.', ['Two.', 'Three.', 'Four.'], 'Tail.')(me);
    manager.clear();
    dispatch((tr) => tr.setSelection(TextSelection.create(tr.doc, placeOf(tr.doc, 'Two.') + 4)))(me);
    press('Enter')(me);
    theirs(peer);
    for (const go of ['undo', 'redo', 'undo'] as const) {
      manager[go]();
      expect(outline(me)).toBe(left);
      expect(outline(peer)).toBe(left);
    }
  });

  it.each<[string, Act, Act]>([
    ['undo', () => undefined, typeAt('wo.')],
    ['undo and redo', (editor) => { editor.redo(); }, typeAt('wo.')],
  ])('keeps words once that somebody else types in after an %s of what moved them', (_what, more, theirs) => {
    const { me, peer, manager } = two();
    paragraphs('One Two.', 'Three.')(me);
    manager.clear();
    press('Enter', 'Two.')(me);
    manager.undo();
    more(me);
    theirs(peer);
    const left = outline(me);
    for (const go of ['redo', 'undo', 'redo', 'undo'] as const) {
      manager[go]();
      expect(outline(me).match(/wo\./g)).toHaveLength(1);
      expect(outline(me)).toBe(left);
      expect(outline(peer)).toBe(outline(me));
    }
  });

  it.each<[string, Act[]]>([
    ['words typed once a paragraph with one in it was split at its end again and again', [
      (editor) => { paragraphs('Title', 'Kid')(editor); nest(1)(editor); },
      (editor) => { dispatch((tr) => tr.setSelection(TextSelection.create(tr.doc, placeOf(tr.doc, 'Title') + 5)))(editor); press('Enter')(editor); }, press('Enter'), press('Enter'), dispatch((tr) => tr.insertText('Words')),
    ]],
    ['an empty paragraph with one in it that was split and indented', [
      (editor) => { paragraphs('', '', 'Kid')(editor); nest(1)(editor); editor.setTextCursorPosition(blockAt(editor, 1).id); editor.nestBlock(); editor.nestBlock(); },
      (editor) => { editor.setTextCursorPosition(blockAt(editor, 0).children[0]!.id, 'start'); press('Enter')(editor); }, (editor) => { editor.nestBlock(); },
    ]],
  ])('brings back in place, both ways, %s', (_what, [start, ...steps]) => {
    const { me, manager } = two();
    start!(me);
    manager.clear();
    const states = [outline(me)];
    for (const step of steps) {
      manager.stopCapturing();
      step(me);
      states.push(outline(me));
    }
    const back = states.slice(0, -1).reverse();
    for (const [go, expected] of [['undo', back], ['redo', states.slice(1)], ['undo', back], ['redo', states.slice(1)]] as const) {
      for (const state of expected) {
        manager[go]();
        expect(outline(me)).toBe(state);
      }
    }
  });

  it.each<[string, Act, Act, Act, string]>([
    ['indented a paragraph, and somebody else types in it', paragraphs('One.', 'Two.', 'Three.'), nest(1), typeAt('Two.'), 'One.(PEER Two.); Three.'],
    ['indented a paragraph with one in it, and somebody else types in that', (editor) => { paragraphs('One.', 'Two.', 'Three.', 'Four.')(editor); nest(2)(editor); }, nest(1), typeAt('Three.'), 'One.(Two.(PEER Three.)); Four.'],
    ['moved a paragraph far up, and somebody else types in it', paragraphs('One.', 'Two.', 'Three.', 'Four.'), (editor) => { editor.transact(() => { const last = editor.document.at(-1)!; remove(3)(editor); editor.insertBlocks([last], blockAt(editor, 0).id, 'before'); }); }, typeAt('Four.'), 'PEER Four.; One.; Two.; Three.'],
    ['indented a paragraph, and somebody else moves it on', paragraphs('One.', 'Two.', 'Three.'), nest(1), (editor) => { outdent(editor); moveUp(1)(editor); }, 'Two.; One.; Three.'],
    ['outdented a paragraph, and somebody else deletes the one it was in', (editor) => { paragraphs('One.', 'Two.', 'Three.')(editor); nest(1)(editor); }, outdent, remove(0), 'Two.; Three.'],
    ['split a paragraph, and somebody else takes words out of the second half and puts them back', paragraphs('One Two.', 'Three'), press('Enter', 'Two.'), (editor) => { takeOut('wo')(editor); typeAt('.', 'wo')(editor); }, 'One ; Two.; Three'],
    ['moved a paragraph on, and somebody else deletes it there', paragraphs('One.', 'Two.', 'Three.'), moveUp(1), remove(0), 'One.; Three.'],
    ['merged two cells, and somebody else types in the words that moved', table(['a', 'b'], ['c', 'd']), mergeFirstTwo, typeAt('b'), '[x2 a, PEER b], [c | d]; Tail.'],
    ['split a paragraph, and somebody else types in the second half', paragraphs('One Two.', 'Three.'), press('Enter', 'Two.'), typeAt('Two.'), 'One ; PEER Two.; Three.'],
    ['split a paragraph over a word of it, and somebody else types in the second half', paragraphs('One and Two.', 'Three.'), overWords('and', press('Enter')), typeAt('wo.'), 'One ;  TPEER wo.; Three.'],
    ['mended a word and split the paragraph behind it, and somebody else types in the second half', paragraphs('Onex Two.', 'Three.'), (editor) => { takeOut('x')(editor); press('Enter', 'Two.')(editor); }, typeAt('wo.'), 'One ; TPEER wo.; Three.'],
    ['typed over the end of a paragraph and the start of the next, and somebody else types in what is left of that', paragraphs('One and', 'some Two.', 'Three.'), (editor) => { dispatch((tr) => { const [from, to] = [placeOf(tr.doc, 'and'), placeOf(tr.doc, 'Two.')]; tr.insertText('mine ', from, to); })(editor); }, typeAt('wo.'), 'One mine TPEER wo.; Three.'],
    ['split a paragraph, and somebody else makes a heading of the first half', paragraphs('One Two.', 'Three.'), press('Enter', 'Two.'), retype('heading'), 'One ; Two.; Three.'],
    ['split a paragraph, and somebody else puts it together again', paragraphs('One Two.', 'Three.'), press('Enter', 'Two.'), press('Backspace', 'Two.'), 'One Two.; Three.'],
    ['put a paragraph behind the one before, and somebody else types in it', paragraphs('One ', 'Two.', 'Three.'), press('Backspace', 'Two.'), typeAt('wo.'), 'One TPEER wo.; Three.'],
    ['put a paragraph behind the one before, and somebody else splits it off', paragraphs('One ', 'Two.', 'Three.'), press('Backspace', 'Two.'), press('Enter', 'Two.'), 'One ; Two.; Three.'],
    ['put a paragraph with one in it behind the one before, and somebody else types in it', (editor) => { paragraphs('One ', 'Two.', 'Kid.', 'Three.')(editor); nest(2)(editor); }, press('Backspace', 'Two.'), typeAt('wo.'), 'One TPEER wo.; Kid.; Three.'],
    ['added a column, and somebody else types in one cell of it', table(['a', 'b'], ['c', 'd']), (editor) => { insertColumn(editor, cellsOf(editor)[0]!, 'right'); }, (editor) => { dispatch((tr) => tr.insertText('PEER', cellsOf(editor)[1]! + 3))(editor); }, '[a | PEER | b], [c |  | d]; Tail.'],
  ])('keeps one of each block, whichever way the history goes, where the user %s', (_what, start, mine, theirs, left) => {
    const { me, peer, manager } = two();
    start(me);
    manager.clear();
    mine(me);
    theirs(peer);
    for (const go of ['undo', 'redo', 'undo'] as const) {
      manager[go]();
      const now = outline(me).replace(/^\((.*)\); Tail\.$/, '$1; Tail.');
      expect(now).toBe(left);
      expect(outline(peer)).toBe(outline(me));
    }
  });

  it.each<[string, Act, Act]>([
    ['indented', paragraphs('One.', 'Two.', 'Three.'), nest(1)],
    ['swapped', paragraphs('One.', 'Two.', 'Three.'), moveUp(1)],
    ['split', paragraphs('One Two.', 'Three.'), press('Enter', 'Two.')],
    ['put together', (editor) => { paragraphs('One ', 'Two.', 'Kid.', 'Three.')(editor); nest(2)(editor); }, press('Backspace', 'Two.')],
    ['merged cells', table(['a', 'b'], ['c', 'd']), mergeFirstTwo],
  ])('takes back what nobody else has touched, both ways: %s', (_what, start, mine) => {
    const { me, manager } = two();
    start(me);
    manager.clear();
    const before = outline(me);
    mine(me);
    const after = outline(me);
    expect(after).not.toBe(before);
    for (const [go, state] of [['undo', before], ['redo', after], ['undo', before]] as const) {
      manager[go]();
      expect(outline(me)).toBe(state);
    }
  });

  it('leaves a paragraph split at its start to whoever types in it, and takes the empty one away', () => {
    const { me, peer, manager } = two();
    paragraphs('One.', 'Two.')(me);
    manager.clear();
    press('Enter', 'Two.')(me);
    typeAt('wo.')(peer);
    for (const [go, state] of [['undo', 'One.; TPEER wo.'], ['redo', 'One.; ; TPEER wo.'], ['undo', 'One.; TPEER wo.']] as const) {
      manager[go]();
      expect(outline(me)).toBe(state);
      expect(outline(peer)).toBe(state);
    }
  });

  it.each<[string, Act]>([
    ['moved', outdent],
    ['deleted', (editor) => { editor.removeBlocks([blockAt(editor, 0).children[0]!.id]); }],
  ])('puts a paragraph the user %s back in the list somebody else made in its place', (_what, mine) => {
    const { me, peer, manager } = two();
    paragraphs('One.', 'Two.')(me);
    nest(1)(me);
    manager.clear();
    mine(me);
    peer.insertBlocks([{ type: 'paragraph', content: 'Three.' }] as never, blockAt(peer, 0).id, 'after');
    nest(1)(peer);
    manager.undo();
    expect(outline(me)).toMatch(/^One\.\((Two\., Three\.|Three\., Two\.)\)$/);
    expect(outline(peer)).toBe(outline(me));
  });

  /** Selects from the start of one word to the next, and moves those rows. */
  const moveRows = (direction: 'up' | 'down', from: string, to = from) => (editor: Editor): void => {
    dispatch((tr) => tr.setSelection(TextSelection.create(tr.doc, placeOf(tr.doc, from), placeOf(tr.doc, to) + 1)))(editor);
    moveRowsFromKeyboard(editor as never, direction);
  };
  const moveLine = (cell: number, orientation: 'row' | 'column', to: number) => (editor: Editor): void => { moveLineAt(editor as never, cellsOf(editor)[cell]!, orientation, to); };
  const lines = [['a', 'b', 'c'], ['d', 'e', 'f'], ['g', 'h', 'i']];

  it.each<[string, Act, Act, string]>([
    ['a paragraph down', paragraphs('One.', 'Two.', 'Three.'), moveRows('down', 'One.'), 'Two.'],
    ['a paragraph up', paragraphs('One.', 'Two.', 'Three.'), moveRows('up', 'Three.'), 'Two.'],
    ['two paragraphs down', paragraphs('One.', 'Two.', 'Three.', 'Four.'), moveRows('down', 'One.', 'Two.'), 'Three.'],
    ['a dragged paragraph past one', paragraphs('One.', 'Two.', 'Three.'), (editor) => { moveRowTo(editor.prosemirrorView!, blockAt(editor, 0).id, placeOf(editor.prosemirrorState.doc, 'Three.') - 2); }, 'Two.'],
    ['a row of a table down', table(...lines), moveLine(0, 'row', 1), 'e'],
    ['a row of a table far up', table(...lines), moveLine(6, 'row', 0), 'e'],
    ['a column of a table on', table(...lines), moveLine(0, 'column', 1), 'e'],
    ['a column of a table far back', table(...lines), moveLine(2, 'column', 0), 'e'],
  ])('writes anew only what moved, %s, so the words somebody else types in the next one stay, and it can be undone', (_what, start, move, words) => {
    for (const sameMoment of [true, false]) {
      const { me, peer, manager } = two();
      start(me);
      manager.clear();
      const before = outline(me);
      const late = new Y.Doc();
      Y.applyUpdate(late, Y.encodeStateAsUpdate(documentOf(me)));
      const theirs = sameMoment ? open(late) : peer;
      move(me);
      expect(outline(me)).not.toBe(before);
      const after = outline(me);
      typeAt(words)(theirs);
      if (sameMoment) Y.applyUpdate(documentOf(peer), Y.encodeStateAsUpdate(late));
      expect(outline(me)).toBe(after.replace(words, `PEER ${words}`));
      manager.undo();
      expect(outline(me)).toBe(before.replace(words, `PEER ${words}`));
      expect(outline(peer)).toBe(outline(me));
    }
  });

  it.each<[string, number, number, Act]>([
    ['column', 0, 1, (editor) => { deleteColumnAt(editor as never, cellsOf(editor)[1]!); }],
    ['row', 0, 3, (editor) => { deleteRowAt(editor as never, cellsOf(editor)[2]!); }],
  ])('brings a %s of cells that were split apart back whole', (_what, first, second, remove) => {
    const { me, manager } = two();
    table(['a', 'b', 'c'], ['d', 'e', 'f'], ['g', 'h', 'i'])(me);
    dispatch((tr) => tr.setSelection(CellSelection.create(tr.doc, cellsOf(me)[first]!, cellsOf(me)[second]!)))(me);
    mergeSelectedCells(me);
    splitCellAt(me, cellsOf(me)[0]!);
    const ids = cellsOf(me).map((at) => me.prosemirrorState.doc.nodeAt(at)!.attrs['id'] as string);
    expect(new Set(ids).size).toBe(9);
    typeAt('e', 'MINE ')(me);
    manager.clear();
    const before = bodyOf(documentOf(me));
    remove(me);
    manager.undo();
    expect(bodyOf(documentOf(me))).toBe(before);
  });

  it.each<[string, Act]>([
    ['row', (editor) => { deleteRowAt(editor as never, placeOfCell(editor, 'RIGHT')); }],
    ['column', (editor) => { deleteColumnAt(editor as never, placeOfCell(editor, 'RIGHT')); }],
  ])('brings a %s of cells pasted over a merged one back whole', (_what, remove) => {
    const { me, manager } = two();
    table(['a', 'b', 'c'], ['d', 'e', 'f'], ['g', 'h', 'i'])(me);
    me.insertBlocks([{ type: 'paragraph', content: 'Words ahead.' }] as never, blockAt(me, 0).id, 'before');
    dispatch((tr) => tr.setSelection(CellSelection.create(tr.doc, cellsOf(me)[1]!, cellsOf(me)[5]!)))(me);
    mergeSelectedCells(me);
    dispatch((tr) => tr.setSelection(CellSelection.create(tr.doc, cellsOf(me).at(-3)!, cellsOf(me).at(-2)!)))(me);
    me.prosemirrorView!.focus();
    const copied = written(me.prosemirrorView!.dom, 'copy');
    expect(copied).not.toEqual({});
    dispatch((tr) => tr.setSelection(TextSelection.create(tr.doc, cellsOf(me)[0]! + 3)))(me);
    pasteFormats(me, copied);
    const ids = cellsOf(me).map((at) => me.prosemirrorState.doc.nodeAt(at)!.attrs['id'] as string);
    expect(new Set(ids).size).toBe(ids.length);
    dispatch((tr) => tr.insertText('RIGHT', cellsOf(me)[2]! + 3))(me);
    manager.clear();
    const before = bodyOf(documentOf(me));
    remove(me);
    expect(outline(me)).not.toContain('RIGHT');
    manager.undo();
    expect(bodyOf(documentOf(me))).toBe(before);
  });

  it('follows words by the stretch, not each letter: a long document changes type at once', () => {
    const { me } = two();
    paragraphs(...Array.from({ length: 50 }, () => 'words '.repeat(40)))(me);
    dispatch((tr) => tr.setSelection(new AllSelection(tr.doc)))(me);
    const asked = vi.spyOn(Mapping.prototype, 'mapResult');
    runBlockType(me as never, 'bullet-list');
    const times = asked.mock.calls.length;
    asked.mockRestore();
    // 12,000 letters stand in the 50 paragraphs.
    expect(times).toBeLessThan(1000);
  });

  it('puts cells pasted into half of a merged one where they belong, with words ahead of the table, and takes them back', () => {
    const { me, peer, manager } = two();
    table(['a', 'b', 'c'], ['d', 'e', 'f'], ['g', 'h', 'i'])(me);
    me.insertBlocks([{ type: 'paragraph', content: 'Words ahead.' }] as never, blockAt(me, 0).id, 'before');
    const over = (first: number, last: number): void => dispatch((tr) => tr.setSelection(CellSelection.create(tr.doc, cellsOf(me)[first]!, cellsOf(me)[last]!)))(me);
    over(4, 7);
    mergeSelectedCells(me);
    const merged = outline(me);
    over(0, 3);
    me.prosemirrorView!.focus();
    const copied = written(me.prosemirrorView!.dom, 'copy');
    over(1, 1);
    manager.clear();
    pasteFormats(me, copied);
    expect(outline(me)).toBe('Words ahead.; ([a | a | c], [d | d | f], [g |  | i]); Tail.');
    manager.undo();
    expect(outline(me)).toBe(merged);
    manager.redo();
    deleteRowAt(me as never, cellsOf(me)[0]!);
    manager.undo();
    expect(outline(me)).toBe('Words ahead.; ([a | a | c], [d | d | f], [g |  | i]); Tail.');
    expect(outline(peer)).toBe(outline(me));
  });

  it('takes back what it made, and leaves the block somebody else moved past it where that one is', () => {
    const { me, peer, manager } = two();
    paragraphs('One.', 'Two.')(me);
    manager.clear();
    addAfterFirst(me);
    const made = outline(me);
    moveUp(2)(peer);
    const moved = outline(me);
    expect(moved).not.toBe(made);
    for (const [go, state] of [['undo', 'One.; Two.'], ['redo', moved], ['undo', 'One.; Two.']] as const) {
      manager[go]();
      expect(outline(me)).toBe(state);
      expect(outline(peer)).toBe(state);
    }
  });

  it('leaves the type of a block somebody else types in, also once the block itself went and came back', () => {
    const { me, peer, manager } = two();
    paragraphs('One.', 'Two.', 'Three.')(me);
    manager.clear();
    retype('heading')(me);
    typeAt('One.')(peer);
    manager.stopCapturing();
    me.removeBlocks([blockAt(me, 0).id]);
    for (let undone = 0; undone < 3; undone += 1) {
      manager.undo();
      expect([outline(me), blockAt(me, 0).type]).toEqual(['PEER One.; Two.; Three.', 'heading']);
      expect(outline(peer)).toBe(outline(me));
    }
  });

  it('gives a block its type back ahead of what somebody else has nested in it since', () => {
    const { me, peer, manager } = two();
    paragraphs('One.', 'Two.', 'Three.')(me);
    manager.clear();
    retype('heading')(me);
    nest(1)(peer);
    for (const [go, type] of [['undo', 'paragraph'], ['redo', 'heading'], ['undo', 'paragraph']] as const) {
      manager[go]();
      expect([outline(me), blockAt(me, 0).type]).toEqual(['One.(Two.); Three.', type]);
      expect(outline(peer)).toBe(outline(me));
    }
  });

  it('keeps what somebody else types in a paragraph it was swapped with another in that one', () => {
    const { me, peer, manager } = two();
    paragraphs('Alpha.', 'Beta.', 'Tail.')(me);
    manager.clear();
    moveUp(1)(me);
    typeAt('Beta.')(peer);
    manager.undo();
    expect(outline(me).split('; ').sort()).toEqual(['Alpha.', 'PEER Beta.', 'Tail.']);
    expect(outline(peer)).toBe(outline(me));
  });
});

describe('undoing a clear', () => {
  /**
   * Opens an editor holding two paragraphs, with undo and the guard.
   * @returns The editor and its undo manager.
   */
  function openWithTwoBlocks(): {
    editor: ReturnType<typeof buildDocumentEditor>;
    manager: Y.UndoManager;
    } {
    const doc = new Y.Doc();
    Y.applyUpdate(doc, encodeInitialSpaceContent('document'));
    const { manager, extension: undoExtension } = createDocumentUndo(doc);
    const editor = buildDocumentEditor({
      fragment: documentBodyFragment(doc),
      extensions: [
        undoExtension,
        documentSelectAllExtension(null),
      ],
    } as never);
    const root = document.createElement('div');
    document.body.appendChild(root);
    editor.mount(root);
    mounted.push(editor);
    editor.replaceBlocks(editor.document, [
      { type: 'paragraph', content: 'one' },
      { type: 'paragraph', content: 'two' },
    ] as never);
    // Writing the two blocks and clearing them are one gesture apart in real
    // time and would otherwise merge into a single undo step: Y.UndoManager
    // groups by a capture timeout, which a test outruns.
    manager.stopCapturing();
    return { editor, manager };
  }

  /** The text of every block, in document order. */
  function texts(editor: ReturnType<typeof buildDocumentEditor>): string[] {
    const out: string[] = [];
    editor.prosemirrorState.doc.descendants((node) => {
      if (node.type.name === 'blockContainer') out.push(node.textContent);
      return true;
    });
    return out;
  }

  it('brings the blocks back, and redo takes them away again', () => {
    const { editor } = openWithTwoBlocks();

    clearDocument(editor as never);
    expect(texts(editor)).toEqual(['']);

    editor.undo();
    expect(texts(editor)).toEqual(['one', 'two']);

    editor.redo();
    expect(texts(editor)).toEqual(['']);
  });

  it('puts the whole-document selection back, which the guard leaves alone', () => {
    // The guard normalises a selection the document cannot hold, and an
    // `AllSelection` restored by undo looks like one until you notice where it
    // came from: `document-select-all-guard.ts` skips undo transactions for
    // exactly this. Reaching the clear the way a user does — two presses of
    // `Mod-a`, then the confirmed clear — is what puts an `AllSelection` on
    // the stack to restore.
    const { editor } = openWithTwoBlocks();
    const view = editor.prosemirrorView!;
    for (let press = 0; press < 2; press += 1) {
      view.someProp('handleKeyDown', (handler) =>
        handler(
          view,
          new KeyboardEvent('keydown', {
            key: 'a',
            ctrlKey: true,
            bubbles: true,
          }),
        ),
      );
    }
    expect(editor.prosemirrorState.selection).toBeInstanceOf(AllSelection);

    clearDocument(editor as never);
    editor.undo();

    const { selection, doc } = editor.prosemirrorState;
    expect(selection).toBeInstanceOf(AllSelection);
    expect(selection.from).toBe(0);
    expect(selection.to).toBe(doc.content.size);
  });
});

describe('an attribute given to a block that was already there', () => {
  it.each(['the editor\'s own', 'one beside it'])('goes again with one undo of %s history: a table column width (inner#1314)', (which) => {
    const doc = new Y.Doc();
    const { manager: own, extension } = createDocumentUndo(doc);
    const manager = which === 'one beside it' ? historyBeside(own, () => true) : own;
    const editor = buildDocumentEditor({ fragment: documentBodyFragment(doc), extensions: [extension] });
    editor.mount(document.createElement('div'));
    mounted.push(editor);
    editor.replaceBlocks(editor.document, [
      { type: 'paragraph', content: 'lead' },
      { type: 'docTable', children: [{ type: 'docTableRow', children: [{ type: 'docTableCell', children: [{ type: 'paragraph', content: 'a' }] }] }] },
    ] as never);
    manager.clear();
    const widths = (): unknown[] => {
      const out: unknown[] = [];
      editor.prosemirrorState.doc.descendants((node) => {
        if (node.type.name === 'docTableCell') out.push(node.attrs['colwidth']);
        return true;
      });
      return out;
    };
    const view = editor.prosemirrorView;
    const tr = view.state.tr;
    view.state.doc.descendants((node, pos) => {
      if (node.type.name === 'docTableCell') tr.setNodeMarkup(pos, undefined, { ...node.attrs, colwidth: [200] });
      return true;
    });
    view.dispatch(tr);
    expect(widths()).toEqual([[200]]);

    manager.undo();

    expect(widths()).toEqual([null]);
  });

  it('goes again with a second undo, once the first brought the table back', () => {
    const doc = new Y.Doc();
    const { manager, extension } = createDocumentUndo(doc);
    const editor = buildDocumentEditor({ fragment: documentBodyFragment(doc), extensions: [extension] });
    editor.mount(document.createElement('div'));
    mounted.push(editor);
    editor.replaceBlocks(editor.document, [{ type: 'paragraph', content: 'lead' }, tableBlock({ rows: [{ cells: ['a'] }] })] as never);
    manager.clear();
    const widths = (): unknown[] => {
      const out: unknown[] = [];
      editor.prosemirrorState.doc.descendants((node) => { if (node.type.name === 'docTableCell') out.push(node.attrs['colwidth']); });
      return out;
    };
    const { tr } = editor.prosemirrorView!.state;
    tr.doc.descendants((node, pos) => { if (node.type.name === 'docTableCell') tr.setNodeMarkup(pos, undefined, { ...node.attrs, colwidth: [200] }); });
    editor.prosemirrorView!.dispatch(tr);
    manager.stopCapturing();
    editor.removeBlocks([(editor.document as unknown as { id: string }[])[1]!.id]);
    expect(widths()).toEqual([]);
    manager.undo();
    expect(widths()).toEqual([[200]]);
    manager.undo();
    expect(widths()).toEqual([null]);
  });
});
