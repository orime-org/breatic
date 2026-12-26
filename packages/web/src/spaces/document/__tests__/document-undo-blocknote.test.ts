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
import { describe, it, expect, afterEach } from 'vitest';
import * as Y from 'yjs';
import { ySyncPluginKey } from 'y-prosemirror';
import { AllSelection } from '@tiptap/pm/state';

import { documentBodyFragment, encodeInitialSpaceContent } from '@breatic/shared';

import { buildDocumentEditor } from '@web/spaces/document/build-document-editor';
import {
  createDocumentUndo,
} from '@web/spaces/document/document-undo-blocknote';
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
  const blockAt = (editor: Editor, index: number): { id: string; children: { id: string }[] } => (editor.document as unknown as { id: string; children: { id: string }[] }[])[index]!;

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
    ['moved a block past one it made', addAfterFirst, (editor) => { editor.setTextCursorPosition(blockAt(editor, 2).id); editor.moveBlocksUp(); }],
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
});
