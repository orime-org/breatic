// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * inner#2466: an arrow crosses a reference chip the way it points on screen,
 * which is back in the text for the right arrow in a paragraph that reads
 * right to left. The direction is the paragraph's own, whatever the page's.
 */

import { afterEach, describe, expect, it } from 'vitest';
import { Editor, Node } from '@tiptap/core';
import Document from '@tiptap/extension-document';
import Paragraph from '@tiptap/extension-paragraph';
import Text from '@tiptap/extension-text';

import { REFERENCE_MENTION_NODE } from '@web/features/reference-mention/mention-node';
import { createReferenceMentionCaret, referenceMentionCaretKey } from '@web/features/reference-mention/reference-mention-caret';

const Chip = Node.create({
  name: REFERENCE_MENTION_NODE,
  group: 'inline',
  inline: true,
  atom: true,
  renderHTML() {
    return ['span', { 'data-reference-mention': '' }];
  },
  addProseMirrorPlugins() {
    return [createReferenceMentionCaret()];
  },
});

let editor: Editor | null = null;
let rule: HTMLStyleElement | null = null;

afterEach(() => {
  editor?.destroy();
  editor = null;
  rule?.remove();
  document.body.removeAttribute('dir');
  document.body.innerHTML = '';
});

/** What the paragraph reads, and the page it is on. */
type Place = 'an Arabic paragraph on an English page' | 'an Arabic paragraph on an Arabic page' | 'an English paragraph on an Arabic page';

/**
 * Opens an editor on a page, holding a word, a chip and a word.
 * @param place - What the paragraph reads, and the page it is on.
 * @returns The editor, and the caret stops before and after the chip: outside the space on either side of it.
 */
function open(place: Place): { opened: Editor; before: number; after: number } {
  const arabic = place.startsWith('an Arabic');
  if (place.endsWith('an Arabic page')) document.body.dir = 'rtl';
  // What a browser resolves from the words under `dir="auto"`, and jsdom does not.
  rule = document.createElement('style');
  rule.textContent = `.ProseMirror p { direction: ${arabic ? 'rtl' : 'ltr'}; }`;
  const host = document.createElement('div');
  document.body.append(rule, host);
  const [one, two] = arabic ? ['واحد', 'اثنان'] : ['one', 'two'];
  const opened = new Editor({ element: host, extensions: [Document, Paragraph, Text, Chip] });
  editor = opened;
  opened.commands.insertContent([{ type: 'text', text: one }, { type: REFERENCE_MENTION_NODE }, { type: 'text', text: two }]);
  let chip = -1;
  opened.state.doc.descendants((node, pos) => {
    if (node.type.name === REFERENCE_MENTION_NODE) chip = pos;
  });
  expect(opened.state.doc.textContent).toBe(`${one}  ${two}`);
  return { opened, before: chip - 1, after: chip + 2 };
}

/**
 * Presses an arrow through the caret plugin.
 * @param opened - The editor.
 * @param key - The key.
 * @returns Whether the plugin took it.
 */
function press(opened: Editor, key: string): boolean {
  const plugin = referenceMentionCaretKey.get(opened.state)!;
  return plugin.props.handleKeyDown!.call(plugin, opened.view, new KeyboardEvent('keydown', { key })) ?? false;
}

/** The arrows of each place: the one that goes on in its text, then the one that goes back. */
const PLACES = [
  ['an Arabic paragraph on an English page', 'ArrowLeft', 'ArrowRight'],
  ['an Arabic paragraph on an Arabic page', 'ArrowLeft', 'ArrowRight'],
  ['an English paragraph on an Arabic page', 'ArrowRight', 'ArrowLeft'],
] as const;

describe('an arrow beside a reference chip', () => {
  it.each(PLACES)('in %s %s crosses the whole chip on, and %s back', (place, on, back) => {
    const { opened, before, after } = open(place);
    opened.commands.setTextSelection(before);

    expect(press(opened, on)).toBe(true);
    expect([opened.state.selection.from, opened.state.selection.to]).toEqual([after, after]);

    expect(press(opened, back)).toBe(true);
    expect([opened.state.selection.from, opened.state.selection.to]).toEqual([before, before]);
  });

  it.each(PLACES)('in %s an arrow that points away from the chip is the browser’s', (place, on, back) => {
    const { opened, before, after } = open(place);

    opened.commands.setTextSelection(before);
    expect(press(opened, back)).toBe(false);
    opened.commands.setTextSelection(after);
    expect(press(opened, on)).toBe(false);
  });
});
