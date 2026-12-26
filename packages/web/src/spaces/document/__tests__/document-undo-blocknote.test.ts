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
import { historyBeside } from '@web/data/yjs/history-beside';
import {
  clearDocument,
  documentSelectAllExtension,
} from '@web/spaces/document/document-select-all-guard';

const mounted: ReturnType<typeof buildDocumentEditor>[] = [];

afterEach(() => {
  mounted.splice(0).forEach((editor) => {
    editor.unmount();
  });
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
