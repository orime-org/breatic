// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * inner#2466: a line with no words of its own follows the page. To the user a
 * line holding only the slash that opens the insert menu, or only a
 * collaborator's caret, is still empty; the browser finds no letter in it and
 * reads it left to right, so `index.css` has to name it.
 *
 * The lines are drawn by the editor and matched against the stylesheet's own
 * selectors. Which way the browser reads a line is written onto it, in place
 * of `:dir()`: jsdom reads a line without letters the page's way, a browser
 * left to right.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SuggestionMenu } from '@blocknote/core/extensions';
import { absolutePositionToRelativePosition, ySyncPluginKey } from 'y-prosemirror';
import { Awareness } from 'y-protocols/awareness';
import * as Y from 'yjs';

import { documentCaretExtension } from '@web/spaces/document/document-caret';
import { declarationsOf } from '@web/spaces/document/__tests__/index-css-rules';
import { open as openBody, select, unmountAll, type Editor } from '@web/spaces/document/__tests__/paste-harness';
import { ARABIC, layOutRightToLeft } from '@web/spaces/document/__tests__/rtl-fixtures';

beforeEach(() => {
  layOutRightToLeft();
  // The insert menu keeps the place of its trigger with `toJSON`, which jsdom's boxes lack.
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect());
});

afterEach(() => {
  unmountAll();
  vi.restoreAllMocks();
});

/** The attribute that stands in for `:dir()`. */
const READS = 'data-reads';

/**
 * The selectors of the rules that set a property to a value, read off the stylesheet.
 * @param reaches - What the selector reaches.
 * @param property - The property.
 * @param value - Its value.
 * @returns One selector list.
 */
function selectors(reaches: string, property: string, value: string): string {
  const found = declarationsOf(reaches, property).filter((rule) => rule.value === value);
  expect(found.length).toBeGreaterThan(0);
  return found.map((rule) => rule.selector.replace(/:dir\((ltr|rtl)\)/g, `[${READS}='$1']`)).join(', ');
}

/**
 * What the stylesheet has a line, its marks and what is nested under it follow.
 * @param editor - The editor.
 * @returns `page`, `words` where each goes left to right by the line's own words, or the parts that disagree.
 */
function follows(editor: Editor): string {
  const dom = editor.prosemirrorView.dom;
  dom.parentElement!.classList.add('doc-body');
  const line = dom.querySelector('.bn-inline-content')!;
  const words = [...line.childNodes].filter((node) => node.nodeType === Node.TEXT_NODE).map((node) => node.textContent).join('');
  line.setAttribute(READS, /[\u0600-\u06ff]/.test(words) ? 'rtl' : 'ltr');
  const content = line.closest('.bn-block-content')!;
  const nested = line.closest('.bn-block')!.querySelector(':scope > .bn-block-group')!;
  const page = {
    line: line.matches(selectors('.bn-inline-content', 'direction', 'inherit')),
    marks: !content.matches(selectors('.bn-block-content', 'direction', 'ltr')),
    nested: !nested.matches(selectors('.bn-block-group', 'margin-right', '0')),
  };
  const answers = new Set(Object.values(page));
  return answers.size > 1 ? JSON.stringify(page) : answers.has(true) ? 'page' : 'words';
}

/** The kinds of line that hold words. */
const KINDS = ['paragraph', 'bulletListItem', 'heading'];

/**
 * Opens a line with another nested under it.
 * @param type - The line's kind.
 * @param words - Its words.
 * @param awareness - Collaborators' cursors, when there are any.
 * @returns The editor.
 */
function open(type: string, words: string, awareness?: Awareness): Editor {
  return openBody(
    [{ type, content: words, children: [{ type: 'paragraph', content: 'nested' }] }],
    awareness === undefined ? {} : { extensions: [documentCaretExtension(awareness, () => 'Ali')] },
  ).editor;
}

/**
 * Where the first line's words end.
 * @param editor - The editor.
 * @returns The position.
 */
function endOfLine(editor: Editor): number {
  let end = -1;
  editor.prosemirrorState.doc.descendants((node, pos) => {
    if (end < 0 && node.isTextblock) end = pos + 1 + node.content.size;
    return end < 0;
  });
  return end;
}

/**
 * Types a slash at the end of the first line.
 * @param editor - The editor.
 */
function typeSlash(editor: Editor): void {
  const view = editor.prosemirrorView;
  editor.getExtension(SuggestionMenu)!.addSuggestionMenu({ triggerCharacter: '/' });
  select(editor, endOfLine(editor));
  const { from, to } = view.state.selection;
  view.someProp('handleTextInput', (handler) => handler(view, from, to, '/', () => view.state.tr.insertText('/', from, to)));
  expect(view.dom.querySelector('.bn-suggestion-decorator')?.textContent).toBe('/');
}

/**
 * Puts collaborators' carets at the end of the first line.
 * @param editor - The editor.
 * @param awareness - Where their cursors are kept.
 * @param count - How many.
 */
async function standThere(editor: Editor, awareness: Awareness, count: number): Promise<void> {
  const sync = ySyncPluginKey.getState(editor.prosemirrorState) as { type: Y.XmlFragment; binding: { mapping: never } };
  const at = Y.relativePositionToJSON(absolutePositionToRelativePosition(endOfLine(editor), sync.type, sync.binding.mapping) as Y.RelativePosition);
  const ids = Array.from({ length: count }, (_, index) => 9000 + index);
  for (const id of ids) (awareness.states as Map<number, unknown>).set(id, { user: { id: `u${String(id)}` }, cursor: { anchor: at, head: at } });
  awareness.emit('change', [{ added: ids, updated: [], removed: [] }, 'remote']);
  await vi.waitFor(() => expect(editor.prosemirrorView.dom.querySelectorAll('.collaboration-carets__caret')).toHaveLength(count));
}

describe.each(KINDS)('on an Arabic page, a %s', (type) => {
  it('follows the page while it is empty', () => {
    expect(follows(open(type, ''))).toBe('page');
  });

  it('follows its words once it holds some', () => {
    expect(follows(open(type, 'Hello'))).toBe('words');
  });

  it('follows the page while it holds only the slash of the insert menu', () => {
    const editor = open(type, '');
    typeSlash(editor);

    expect(follows(editor)).toBe('page');
  });

  it('goes on following its words with a slash typed after them', () => {
    const editor = open(type, 'Hello ');
    typeSlash(editor);

    expect(follows(editor)).toBe('words');
  });

  it.each([1, 2])('follows the page while it holds only the carets of %i collaborators', async (count) => {
    const awareness = new Awareness(new Y.Doc());
    const editor = open(type, '', awareness);
    await standThere(editor, awareness, count);

    expect(follows(editor)).toBe('page');
  });

  it('goes on following its words with a collaborator’s caret at their end', async () => {
    const awareness = new Awareness(new Y.Doc());
    const editor = open(type, 'Hello', awareness);
    await standThere(editor, awareness, 1);

    expect(follows(editor)).toBe('words');
  });
});

it('an Arabic line is not turned round by the rules for lines without words', () => {
  document.body.dir = 'ltr';
  const editor = open('paragraph', ARABIC.lead);
  const line = editor.prosemirrorView.dom.querySelector('.bn-inline-content')!;

  expect(line.matches(selectors('.bn-inline-content', 'direction', 'inherit'))).toBe(false);
});
