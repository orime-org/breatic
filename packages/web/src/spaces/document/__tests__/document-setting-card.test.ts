// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * A setting card is a table with card props (inner#2142 design 4): its
 * layout, how it reads back, and the structure invariant that keeps its rows,
 * columns, merged cells and fields whatever entry a change comes through.
 */

import { afterEach, describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { TextSelection } from '@tiptap/pm/state';
import { CellSelection, addColumnAfter, addRowAfter, mergeCells } from '@tiptap/pm/tables';
import { ySyncPluginKey } from 'y-prosemirror';

import { documentBodyFragment, setLocale } from '@breatic/shared';

import { buildDocumentEditor } from '@web/spaces/document/build-document-editor';
import { tableBlock } from '@web/spaces/document/__tests__/table-fixtures';
import { isSettingCard } from '@web/spaces/document/document-table-nodes';
import { cardSourceText, readSettingCards, settingCardBlock, withoutSettingCards } from '@web/spaces/document/document-setting-card';
import { blocksMarkdown } from '@web/spaces/document/document-table-markdown';
import { newSettingCards, type CardModel } from '@web/spaces/document/document-setting-model';
import { pulledApart } from '@web/test-utils/__tests__/one-piece';

type Editor = ReturnType<typeof buildDocumentEditor>;

const mounted: Editor[] = [];

afterEach(() => {
  for (const editor of mounted.splice(0)) editor.unmount();
  document.body.innerHTML = '';
});

/**
 * A new card for a character, as the extract panel inserts it.
 * @param name - The character's name.
 * @returns The card.
 */
function character(name: string): CardModel {
  const [card] = newSettingCards([
    {
      name,
      scenes: '1, 3',
      fields: { age: '17', gender: 'female', identity: '', look: 'short hair', outfit: 'uniform', personality: 'quiet' },
      suggestions: [{ field: 'identity', value: 'student', basis: 'scene 1' }],
    },
  ],
  'character',
  { name: 'Noir', text: 'ink' },
  { spaceId: 'sp-1' },
  );
  return card!;
}

/**
 * Opens an editor holding a paragraph and the given blocks after it.
 * @param blocks - The blocks after the paragraph.
 * @returns The editor.
 */
function open(...blocks: Record<string, unknown>[]): Editor {
  const editor = buildDocumentEditor({ fragment: documentBodyFragment(new Y.Doc()) });
  const host = document.createElement('div');
  document.body.appendChild(host);
  editor.mount(host);
  mounted.push(editor);
  editor.replaceBlocks(editor.document, [{ type: 'paragraph', content: 'lead' }, ...blocks] as never);
  editor.prosemirrorView.focus();
  return editor;
}

/**
 * Every table's layout: per row, each cell's field (or text) and colspan.
 * @param editor - The editor.
 * @returns One grid per table.
 */
function layouts(editor: Editor): string[][][] {
  const found: string[][][] = [];
  editor.prosemirrorState.doc.descendants((node) => {
    if (node.type.name !== 'docTable') return true;
    const rows: string[][] = [];
    node.forEach((row) => {
      const cells: string[] = [];
      row.forEach((cell) => cells.push(`${(cell.attrs['field'] as string) || cell.textContent}:${cell.attrs['colspan'] as number}`));
      rows.push(cells);
    });
    found.push(rows);
    return false;
  });
  return found;
}

/**
 * The position at the end of the first text block of a field, in the nth card.
 * @param editor - The editor.
 * @param field - The field.
 * @param nth - Which card, from 0.
 * @returns The position.
 */
function inField(editor: Editor, field: string, nth = 0): number {
  const found: number[] = [];
  editor.prosemirrorState.doc.descendants((node, pos) => {
    if (node.attrs['field'] !== field) return true;
    let at = -1;
    node.descendants((inner, innerPos) => {
      if (at < 0 && inner.isTextblock) at = pos + 1 + innerPos + 1 + inner.content.size;
      return at < 0;
    });
    found.push(at);
    return false;
  });
  return found[nth];
}

/**
 * Pastes clipboard data the way a user's paste delivers it.
 * @param editor - The editor.
 * @param data - The clipboard, by MIME type.
 */
function paste(editor: Editor, data: Record<string, string>): void {
  const event = new Event('paste', { bubbles: true, cancelable: true });
  Object.defineProperty(event, 'clipboardData', {
    configurable: true,
    value: { types: Object.keys(data), getData: (type: string): string => data[type] ?? '', files: [], items: [] },
  });
  editor.prosemirrorView.dom.dispatchEvent(event);
}

/**
 * Puts the caret at a position.
 * @param editor - The editor.
 * @param pos - The position.
 */
function caretAt(editor: Editor, pos: number): void {
  const view = editor.prosemirrorView;
  view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, pos)));
}

const SHEETS_HTML =
  '<meta charset="utf-8"><google-sheets-html-origin><table data-sheets-root="1"><tbody>' +
  '<tr><td>city</td><td>pop</td></tr><tr><td>Oslo</td><td>7</td></tr>' +
  '</tbody></table></google-sheets-html-origin>';

const CHARACTER_LAYOUT = [
  ['name:2'],
  ['age:1', 'gender:1'],
  ['identity:1', 'look:1'],
  ['outfit:1', 'personality:1'],
];

describe('layout and reading back', () => {
  it('lays a character out in two columns, the name across both', () => {
    const editor = open(settingCardBlock(character('Lin Xia')));
    expect(layouts(editor)).toEqual([CHARACTER_LAYOUT]);
  });

  it('lets an odd last field span both columns', () => {
    const [prop] = newSettingCards([{ name: 'Note', scenes: '2', fields: { shape: '', material: '', color: '', owner: '', storyRole: '' }, suggestions: [] }],
      'prop',
      { name: '', text: '' },
      { spaceId: 'sp-1' },
    );
    const editor = open(settingCardBlock(prop));
    expect(layouts(editor)).toEqual([[['name:2'], ['shape:1', 'material:1'], ['color:1', 'owner:1'], ['storyRole:2']]]);
  });

  it('reads the card back as it was written, a field being the plain text of its blocks', () => {
    const card = character('Lin Xia');
    const editor = open(settingCardBlock(card));
    const [read] = readSettingCards(editor.prosemirrorState.doc);
    expect(read!.card).toEqual(card);
  });

  it('joins several blocks of a field with line breaks', () => {
    const editor = open(settingCardBlock(character('Lin Xia')));
    caretAt(editor, inField(editor, 'look'));
    const enter = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
    editor.prosemirrorView.someProp('handleKeyDown', (f) => f(editor.prosemirrorView, enter));
    editor.prosemirrorView.dispatch(editor.prosemirrorState.tr.insertText('scar'));
    expect(readSettingCards(editor.prosemirrorState.doc)[0]!.card.fields.look!.text).toBe('short hair\nscar');
  });

  it('tells a card from an ordinary table', () => {
    const editor = open(settingCardBlock(character('Lin Xia')), tableBlock({ rows: [{ cells: ['a', 'b'] }] }));
    const kinds: boolean[] = [];
    editor.prosemirrorState.doc.descendants((node) => {
      if (node.type.name !== 'docTable') return true;
      kinds.push(isSettingCard(node));
      return false;
    });
    expect(kinds).toEqual([true, false]);
  });
});

describe('the structure invariant', () => {
  it('drops a local change that adds a row or a column to a card, and lets an ordinary table change', () => {
    const editor = open(settingCardBlock(character('Lin Xia')), tableBlock({ rows: [{ cells: ['a', 'b'] }] }));
    const view = editor.prosemirrorView;
    caretAt(editor, inField(editor, 'age'));
    addRowAfter(view.state, view.dispatch);
    addColumnAfter(view.state, view.dispatch);
    expect(layouts(editor)[0]).toEqual(CHARACTER_LAYOUT);
    let ordinary = -1;
    view.state.doc.descendants((node, pos) => {
      if (ordinary < 0 && node.type.name === 'docTableCell' && node.textContent === 'a') ordinary = pos + 3;
      return ordinary < 0;
    });
    caretAt(editor, ordinary);
    addRowAfter(view.state, view.dispatch);
    expect(layouts(editor)[1]).toHaveLength(2);
  });

  it('drops a local change that merges cells of a card or changes a field', () => {
    const editor = open(settingCardBlock(character('Lin Xia')));
    const view = editor.prosemirrorView;
    const cells: number[] = [];
    view.state.doc.descendants((node, pos) => {
      if (node.attrs['field'] === 'age' || node.attrs['field'] === 'gender') cells.push(pos);
      return true;
    });
    view.dispatch(view.state.tr.setSelection(CellSelection.create(view.state.doc, cells[0], cells[1])));
    mergeCells(view.state, view.dispatch);
    view.dispatch(view.state.tr.setNodeAttribute(cells[0], 'field', 'look'));
    expect(layouts(editor)).toEqual([CHARACTER_LAYOUT]);
  });

  it('lets a collaborator change through', () => {
    const editor = open(settingCardBlock(character('Lin Xia')));
    const view = editor.prosemirrorView;
    caretAt(editor, inField(editor, 'age'));
    addRowAfter(view.state, (tr) => view.dispatch(tr.setMeta(ySyncPluginKey, { isChangeOrigin: true })));
    expect(layouts(editor)[0]).toHaveLength(5);
  });

  it('lets typing in a field, deleting the whole card and inserting a new card through', () => {
    const editor = open(settingCardBlock(character('Lin Xia')));
    caretAt(editor, inField(editor, 'age'));
    editor.prosemirrorView.dispatch(editor.prosemirrorState.tr.insertText('!'));
    expect(readSettingCards(editor.prosemirrorState.doc)[0]!.card.fields.age!.text).toBe('17!');
    editor.insertBlocks([settingCardBlock(character('Old Zhou'))] as never, editor.document.at(-1)!, 'after');
    expect(readSettingCards(editor.prosemirrorState.doc)).toHaveLength(2);
    editor.removeBlocks([editor.document[1]]);
    expect(readSettingCards(editor.prosemirrorState.doc).map((c) => c.card.fields.name!.text)).toEqual(['Old Zhou']);
  });
});

describe('pasting into a card', () => {
  it('puts a pasted table into the field as its words, the card unchanged', () => {
    const editor = open(settingCardBlock(character('Lin Xia')));
    caretAt(editor, inField(editor, 'look'));
    paste(editor, { 'text/html': SHEETS_HTML, 'text/plain': 'city\tpop\nOslo\t7' });
    expect(layouts(editor)).toEqual([CHARACTER_LAYOUT]);
    expect(readSettingCards(editor.prosemirrorState.doc)[0]!.card.fields.look!.text).toContain('Oslo');
  });

  it('keeps the name row whole when a table is pasted into it', () => {
    const editor = open(settingCardBlock(character('Lin Xia')));
    caretAt(editor, inField(editor, 'name'));
    paste(editor, { 'text/html': SHEETS_HTML, 'text/plain': 'city\tpop\nOslo\t7' });
    expect(layouts(editor)).toEqual([CHARACTER_LAYOUT]);
  });

  it('keeps the card when cells copied from another card are pasted over its fields', () => {
    const editor = open(settingCardBlock(character('Lin Xia')), settingCardBlock(character('Old Zhou')));
    const view = editor.prosemirrorView;
    const ages: number[] = [];
    view.state.doc.descendants((node, pos) => {
      if (node.attrs['field'] === 'age' || node.attrs['field'] === 'identity') ages.push(pos);
      return true;
    });
    view.dispatch(view.state.tr.setSelection(CellSelection.create(view.state.doc, ages[0], ages[1])));
    const copied = view.state.selection.content();
    caretAt(editor, inField(editor, 'outfit', 1));
    view.someProp('handlePaste', (f) => f(view, new Event('paste') as ClipboardEvent, copied));
    expect(layouts(editor)).toEqual([CHARACTER_LAYOUT, CHARACTER_LAYOUT]);
  });
});

describe('keys', () => {
  it('Tab in the last field adds no row and leaves the caret there', () => {
    const editor = open(settingCardBlock(character('Lin Xia')));
    const at = inField(editor, 'personality');
    caretAt(editor, at);
    const tab = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true });
    editor.prosemirrorView.someProp('handleKeyDown', (f) => f(editor.prosemirrorView, tab));
    expect(layouts(editor)).toEqual([CHARACTER_LAYOUT]);
    expect(editor.prosemirrorState.selection.from).toBe(at);
  });
});

describe('reading a card as Markdown', () => {
  it('writes the name and kind, then a two-column table of every field, empty ones as missing', () => {
    const editor = open(settingCardBlock(character('Lin Xia')));
    expect(blocksMarkdown(editor, [editor.document[1]] as never)).toBe(
      [
        '**Lin Xia** (character)',
        '',
        '| Field | Value |',
        '| --- | --- |',
        '| Age | 17 |',
        '| Gender | female |',
        '| Identity | (missing) |',
        '| Look | short hair |',
        '| Outfit | uniform |',
        '| Personality | quiet |',
      ].join('\n'),
    );
  });
});

describe('the document text an extraction reads (design 4.4)', () => {
  it('leaves out every card, also one indented under another block', () => {
    const editor = open(
      { type: 'paragraph', content: 'Scene 1. Lin Xia waits.', children: [settingCardBlock(character('Lin Xia'))] },
      settingCardBlock(character('Old Zhou')),
    );

    const text = blocksMarkdown(editor as never, withoutSettingCards(editor.document as never) as never);

    expect(text).toContain('Scene 1. Lin Xia waits.');
    expect(text).not.toContain('short hair');
    expect(text).not.toContain('Old Zhou');
  });
});

describe('where a card says it came from (design 4.2)', () => {
  it('names the document and its scenes', () => {
    expect(cardSourceText('1, 3', 'Episode 1')).toBe('Episode 1 · scenes 1, 3');
  });

  it('names only the document when the item has no scenes', () => {
    expect(cardSourceText('', 'Episode 1')).toBe('Episode 1');
  });

  it('names only the scenes once the document is gone, and nothing when neither is known', () => {
    expect(cardSourceText('2', undefined)).toBe('Scenes 2');
    expect(cardSourceText('', undefined)).toBeNull();
  });

  it('keeps the document and the scenes in one piece each in Arabic, and a right-to-left name in any language (inner#2466)', () => {
    expect.soft(cardSourceText('1, 3', 'الحلقة')).toBe('\u2068الحلقة\u2069 · scenes 1, 3');
    setLocale('ar');
    expect.soft(pulledApart(cardSourceText('1, 3', 'Episode 1')!, ['Episode 1', '1, 3'])).toEqual([]);
    expect.soft(pulledApart(cardSourceText('1, 3', undefined)!, ['1, 3'])).toEqual([]);
  });
});

/**
 * A Lin Xia card whose Look field holds the given inline content.
 * @param content - The field's one line.
 * @returns The card block.
 */
function withLook(content: unknown): Record<string, unknown> {
  const block = settingCardBlock(character('Lin Xia')) as { children: { children: { props: { field: string }; children: unknown[] }[] }[] };
  const look = block.children.flatMap((r) => r.children).find((cell) => cell.props.field === 'look')!;
  look.children = [{ type: 'paragraph', content }];
  return block;
}

describe('a field read as one value everywhere (design 4.1)', () => {
  it('reads a soft line break as a line break', () => {
    const editor = open(withLook('Long black hair\nRed scarf'));

    expect(readSettingCards(editor.prosemirrorState.doc)[0]!.card.fields.look!.text).toBe('Long black hair\nRed scarf');
  });

  it('reads a formula block as its source', () => {
    const block = withLook('scar');
    const look = (block as { children: { children: { props: { field: string }; children: unknown[] }[] }[] }).children
      .flatMap((r) => r.children)
      .find((cell) => cell.props.field === 'look')!;
    look.children = [...look.children, { type: 'mathBlock', props: { source: 'x^2' } }];
    const editor = open(block);

    expect(readSettingCards(editor.prosemirrorState.doc)[0]!.card.fields.look!.text).toBe('scar\n$$\nx^2\n$$');
  });

  it('reads a picture as its caption, else its name, else its kind, so a field holding one is not missing', () => {
    const lines = (...children: Record<string, unknown>[]): string => {
      const block = withLook('');
      const look = (block as { children: { children: { props: { field: string }; children: unknown[] }[] }[] }).children
        .flatMap((r) => r.children)
        .find((cell) => cell.props.field === 'look')!;
      look.children = children;
      const editor = open(block);
      return readSettingCards(editor.prosemirrorState.doc)[0]!.card.fields.look!.text;
    };

    expect(lines({ type: 'image', props: { url: 'https://x/a.png', name: 'a.png', caption: 'red scarf' } })).toBe('red scarf');
    expect(lines({ type: 'image', props: { url: 'https://x/a.png', name: 'a.png' } })).toBe('a.png');
    expect(lines({ type: 'paragraph', content: 'Long black hair' }, { type: 'video', props: { url: 'https://x/v.mp4' } })).toBe('Long black hair\nVideo');
  });

  it('reads a formula with no source as nothing, as the card shows it empty', () => {
    const block = withLook([{ type: 'math', props: { source: ' ' } }]);
    const look = (block as { children: { children: { props: { field: string }; children: unknown[] }[] }[] }).children
      .flatMap((r) => r.children)
      .find((cell) => cell.props.field === 'look')!;
    look.children = [...look.children, { type: 'mathBlock', props: { source: '' } }];
    const editor = open(block);

    expect(readSettingCards(editor.prosemirrorState.doc)[0]!.card.fields.look!.text).toBe('\n');
  });

  it('reads an inline formula as its source, in the card and in its Markdown alike', () => {
    const editor = open(withLook([{ type: 'text', text: 'scar ', styles: {} }, { type: 'math', props: { source: 'x^2' } }]));

    expect(readSettingCards(editor.prosemirrorState.doc)[0]!.card.fields.look!.text).toBe('scar $$x^2$$');
    expect(blocksMarkdown(editor as never, editor.document as never)).toContain('| Look | scar $$x^2$$ |');
  });
});

describe('a card read as Markdown (design 4.4)', () => {
  it('keeps the words of a link in a field, as the card shows them', () => {
    const block = settingCardBlock(character('Lin Xia')) as { children: { children: { props: { field: string }; children: unknown[] }[] }[] };
    const look = block.children.flatMap((r) => r.children).find((cell) => cell.props.field === 'look')!;
    look.children = [{ type: 'paragraph', content: [{ type: 'link', href: 'https://example.com/ref', content: 'reference sheet' }] }];
    const editor = open(block);

    const text = blocksMarkdown(editor as never, editor.document as never);

    expect(text).toContain('| Look | reference sheet |');
  });
});

describe('a shot card (inner#2142 design 17.2)', () => {
  /**
   * A new shot card, as the extract panel inserts it.
   * @returns The card.
   */
  function shot(): CardModel {
    const [card] = newSettingCards(
      [
        {
          name: 'Shot 1 Lin Xia waits at the gate',
          scenes: '1',
          fields: { shotSize: 'wide', angle: '', movement: 'static', picture: 'Lin Xia at the gate', sound: 'bell', duration: '4s', notes: 'dusk' },
          suggestions: [{ field: 'angle', value: 'eye level', basis: 'scene 1' }],
        } as never,
      ],
      'shot' as never,
      { name: 'Oil', text: 'warm light' },
      { spaceId: 'sp-1' },
    );
    return card!;
  }

  it('lays its seven fields out two to a row, the last across both', () => {
    const editor = open(settingCardBlock(shot()));
    expect(layouts(editor)).toEqual([
      [['name:2'], ['shotSize:1', 'angle:1'], ['movement:1', 'picture:1'], ['sound:1', 'duration:1'], ['notes:2']],
    ]);
  });

  it('reads back as a shot, every field as it was written', () => {
    const card = shot();
    const editor = open(settingCardBlock(card));
    const [read] = readSettingCards(editor.prosemirrorState.doc);
    expect(read!.card.kind).toBe('shot');
    expect(read!.card).toEqual(card);
  });

  it('reads as Markdown with its kind and a name for every field', () => {
    const editor = open(settingCardBlock(shot()));
    const markdown = blocksMarkdown(editor, [editor.document[1]] as never);
    expect(markdown.split('\n')[0]).toBe('**Shot 1 Lin Xia waits at the gate** (shot)');
    for (const key of ['shotSize', 'angle', 'movement', 'picture', 'sound', 'duration', 'notes']) {
      expect(markdown).not.toMatch(new RegExp(`\\| ${key} \\|`));
    }
  });
});
