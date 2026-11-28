// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * A template style in the prompt editor (inner#2196 design 4.1, 4.2): the
 * style's paragraph carries a `templateStyle` attribute `{ template, set,
 * style, part, words }`, read only when its shape is valid; it is kept off the
 * clipboard, and the user's own input keeps the style one paragraph: Enter in
 * its middle does nothing, lines pasted into it join it, a copy carried out of
 * it is plain words. Whether it was edited is read from its words against
 * `words`, never stored. A thumbnail widget heads the paragraph, names the
 * style on hover, and keeps its events from the editor. What is sent to the
 * model stays the words alone.
 */

import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Editor, getAttributesFromExtensions } from '@tiptap/core';
import { Collaboration } from '@tiptap/extension-collaboration';
import { Paragraph } from '@tiptap/extension-paragraph';
import { Fragment, Slice } from '@tiptap/pm/model';
import { Text } from '@tiptap/extension-text';
import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';

import { getLocale, mergeLocaleMessages, setLocale, setLocaleMessages, t, templateStyleKey } from '@breatic/shared';
import en from '@locales/en.json';
import stylesEn from '@locales/template-styles/en.json';

vi.mock('@web/spaces/canvas/generate/template-style-messages', () => ({ ensureTemplateStyleMessages: vi.fn(() => Promise.resolve(true)) }));

import { TooltipProvider } from '@web/components/ui/tooltip';
import { CANVAS_UNDO } from '@web/data/yjs/canvas-space';
import { PromptDocument, PromptNote } from '@web/features/prompt-note/prompt-note';
import { REFERENCE_MENTION_NODE } from '@web/features/reference-mention/mention-node';
import { dispatchMachineEdit } from '@web/features/reference-mention/reference-mention-local-input';
import { serializePromptFragment } from '@web/spaces/canvas/generate/fragment-prompt';
import { PromptEditor, type PromptEditorHandle } from '@web/spaces/canvas/generate/PromptEditor';
import { promptPreviewLine } from '@web/spaces/canvas/generate/prompt-preview';
import { NO_MENTION_TOKENS } from '@web/spaces/canvas/generate/reference-urls';
import type { ReferenceRailItem } from '@web/spaces/canvas/generate/derive-references';
import { ensureTemplateStyleMessages } from '@web/spaces/canvas/generate/template-style-messages';

/** A style's identity; the attribute stores it with the words it was written with. */
interface Identity {
  template: string;
  set: string;
  style: string;
  part: string;
}

/** A style attribute as the prompt editor stores it. */
type StyleRecord = Identity & { words: string };

const STILL: Identity = { template: 'film-style-still', set: 'film-styles', style: 'impasto-oil', part: 'still' };
const ACCENT: Identity = { template: 'impact-frame-hit', set: 'impact-accents', style: 'white-flash', part: 'accent' };

/** Style words these cases write by hand, and the record written with them. */
const OIL = 'Thick oil paint.';
const OIL_RECORD: StyleRecord = { ...STILL, words: OIL };

/** A text node to `@`-mention. */
const NOTE: ReferenceRailItem = { refId: 't->me', sourceNodeId: 't', sourceNodeType: 'text', sourceNodeName: 'Note', textContent: 'hi' };

/** What a thumbnail is found by (design 4.2). */
const THUMB = '[data-style-thumb]';

/**
 * The words of one part of one style, in the current locale.
 * @param set - The set.
 * @param style - The style.
 * @param part - The part.
 * @returns The words.
 */
function words(set: string, style: string, part: string): string {
  return t(templateStyleKey(set, style, part));
}

/**
 * The name of a style, in the current locale.
 * @param set - The set.
 * @param style - The style.
 * @returns The name.
 */
function nameOf(set: string, style: string): string {
  return t(templateStyleKey(set, style, 'name'));
}

/**
 * The record a style's own words, in the current locale, are written with.
 * @param identity - The style.
 * @returns The record.
 */
function recordOf(identity: Identity = STILL): StyleRecord {
  return { ...identity, words: words(identity.set, identity.style, identity.part) };
}

/** One stored paragraph: its words and the style attribute it carries. */
interface Stored {
  text: string;
  style?: unknown;
}

/**
 * A prompt fragment, attached to a document of its own.
 * @param blocks - Each paragraph's words and style attribute.
 * @returns The fragment.
 */
function promptOf(...blocks: Stored[]): Y.XmlFragment {
  const fragment = new Y.Doc().getXmlFragment('prompt');
  fragment.insert(
    0,
    blocks.map(({ text, style }) => {
      const paragraph = new Y.XmlElement('paragraph');
      if (text.length > 0) paragraph.insert(0, [new Y.XmlText(text)]);
      if (style !== undefined) paragraph.setAttribute('templateStyle', style as string);
      return paragraph;
    }),
  );
  return fragment;
}

/** A prompt as a film style landed: the user's words, then the style's paragraph. */
function styledPrompt(identity: Identity = STILL): Y.XmlFragment {
  return promptOf({ text: 'Redraw the subject.' }, { text: words(identity.set, identity.style, identity.part), style: recordOf(identity) });
}

/**
 * A prompt of the user's words, then a style paragraph of {@link OIL}, then any further paragraphs.
 * @param after - Paragraphs after the style.
 * @returns The fragment.
 */
function oilPrompt(...after: Stored[]): Y.XmlFragment {
  return promptOf({ text: 'Redraw.' }, { text: OIL, style: OIL_RECORD }, ...after);
}

/**
 * The prompt editor bound to a fragment, in a panel.
 * @param props - Component props.
 * @param props.fragment - The prompt.
 * @param props.handle - Where the handle goes.
 * @param props.emptyLabel - The empty-list label, which a panel hands over in the user's language.
 * @param props.references - The `@` list's pool.
 * @returns The editor.
 */
function Box({
  fragment,
  handle,
  emptyLabel = 'No references',
  references = NO_REFERENCES,
}: {
  fragment: Y.XmlFragment;
  handle?: React.Ref<PromptEditorHandle>;
  emptyLabel?: string;
  references?: ReferenceRailItem[];
}): React.JSX.Element {
  return (
    <TooltipProvider delayDuration={0}>
      <PromptEditor
        ref={handle}
        fragment={fragment}
        placeholder='Write'
        onTextChange={vi.fn()}
        onAtMentionsChange={vi.fn()}
        references={references}
        referenceKinds={[]}
        mentionEmptyLabel={emptyLabel}
      />
    </TooltipProvider>
  );
}

const NO_REFERENCES: ReferenceRailItem[] = [];

/**
 * Mounts the prompt editor on a fragment.
 * @param fragment - The prompt.
 * @param handle - Where the handle goes.
 * @param references - The `@` list's pool.
 * @returns The live editor and the render result.
 */
async function mount(
  fragment: Y.XmlFragment,
  handle?: React.Ref<PromptEditorHandle>,
  references: ReferenceRailItem[] = NO_REFERENCES,
): Promise<{ editor: Editor; result: ReturnType<typeof render> }> {
  const result = render(<Box fragment={fragment} handle={handle} references={references} />);
  let editor: Editor | undefined;
  await waitFor(() => {
    editor = (screen.getByTestId('generate-prompt-editor').querySelector('.ProseMirror') as unknown as { editor?: Editor } | null)?.editor;
    expect(editor).toBeDefined();
  });
  return { editor: editor as Editor, result };
}

/**
 * Each paragraph the editor holds, with its style attribute, `absent` when the schema has none.
 * @param editor - The live editor.
 * @returns One entry per paragraph.
 */
function paragraphs(editor: Editor): Array<{ text: string; templateStyle: unknown }> {
  const out: Array<{ text: string; templateStyle: unknown }> = [];
  editor.state.doc.forEach((node) => {
    if (node.type.name !== 'paragraph') return;
    out.push({ text: node.textContent, templateStyle: 'templateStyle' in node.attrs ? node.attrs.templateStyle : 'absent' });
  });
  return out;
}

/**
 * Each paragraph stored in a fragment, with its style attribute.
 * @param fragment - The prompt.
 * @returns One entry per paragraph.
 */
function stored(fragment: Y.XmlFragment): Array<{ text: string; templateStyle: unknown }> {
  return fragment.toArray().map((block) => {
    const element = block as Y.XmlElement;
    const text = element.toArray().map((child) => (child instanceof Y.XmlText ? child.toString() : '')).join('');
    const templateStyle: unknown = element.getAttribute('templateStyle');
    return { text, templateStyle: templateStyle ?? null };
  });
}

/**
 * Where a top-level paragraph starts and ends in the editor's document.
 * @param editor - The live editor.
 * @param index - Which paragraph.
 * @returns Its content's first and last positions and the paragraph's own position.
 */
function span(editor: Editor, index: number): { at: number; from: number; to: number } {
  let found: { at: number; from: number; to: number } | undefined;
  let seen = 0;
  editor.state.doc.forEach((node, offset) => {
    if (node.type.name !== 'paragraph') return;
    if (seen === index) found = { at: offset, from: offset + 1, to: offset + 1 + node.content.size };
    seen += 1;
  });
  if (found === undefined) throw new Error(`no paragraph ${String(index)}`);
  return found;
}

/**
 * Puts the caret at a position.
 * @param editor - The live editor.
 * @param at - The position.
 */
function caretAt(editor: Editor, at: number): void {
  act(() => {
    editor.commands.setTextSelection(at);
  });
}

/**
 * Presses a key in the editor the way ProseMirror receives it.
 * @param editor - The live editor.
 * @param key - The key.
 * @param keyCode - The key code the browser reports, when the case needs one.
 */
function press(editor: Editor, key: string, keyCode?: number): void {
  const event = new KeyboardEvent('keydown', { key, keyCode, bubbles: true, cancelable: true });
  act(() => {
    editor.view.someProp('handleKeyDown', (handler) => handler(editor.view, event));
  });
}

/**
 * Types text at the caret, one user transaction per character.
 * @param editor - The live editor.
 * @param text - What to type.
 */
function typeKeys(editor: Editor, text: string): void {
  for (const char of text) {
    act(() => {
      const { from, to } = editor.view.state.selection;
      editor.view.dispatch(editor.view.state.tr.insertText(char, from, to));
    });
  }
}

/**
 * Every thumbnail on the page.
 * @returns Them.
 */
function thumbs(): HTMLElement[] {
  return [...document.querySelectorAll<HTMLElement>(THUMB)];
}

/**
 * Whether the thumbnail shows the style as edited: the dot on its picture.
 * @returns True when the dot is there.
 */
function markedEdited(): boolean {
  return document.querySelector('[data-style-thumb] [data-style-edited]') !== null;
}

/**
 * How many reference chips a top-level paragraph holds.
 * @param editor - The live editor.
 * @param index - Which paragraph.
 * @returns The count.
 */
function chipsIn(editor: Editor, index: number): number {
  let count = 0;
  editor.state.doc.child(index).forEach((child) => {
    if (child.type.name === REFERENCE_MENTION_NODE) count += 1;
  });
  return count;
}

/**
 * The one thumbnail on the page.
 * @returns It, once it is there.
 */
async function thumb(): Promise<HTMLElement> {
  return waitFor(() => {
    const found = thumbs();
    expect(found).toHaveLength(1);
    return found[0] as HTMLElement;
  });
}

beforeEach(() => {
  vi.mocked(ensureTemplateStyleMessages).mockClear();
  mergeLocaleMessages('en', stylesEn as Record<string, unknown>);
});

afterEach(() => {
  setLocale('en');
  setLocaleMessages('en', en as Record<string, unknown>);
});

describe('the templateStyle paragraph attribute', () => {
  it('is declared unrendered, never read from pasted HTML and not kept on a split', async () => {
    const { editor } = await mount(styledPrompt());
    const declared = getAttributesFromExtensions(editor.extensionManager.extensions).find(
      (one) => one.type === 'paragraph' && one.name === 'templateStyle',
    );
    expect(declared?.attribute.default).toBeNull();
    expect(declared?.attribute.rendered).toBe(false);
    expect(declared?.attribute.keepOnSplit).toBe(false);
    const element = document.createElement('p');
    element.setAttribute('templatestyle', JSON.stringify(OIL_RECORD));
    element.setAttribute('data-template-style', JSON.stringify(OIL_RECORD));
    expect(declared?.attribute.parseHTML?.(element)).toBeNull();
  });

  it('reads a stored style paragraph with its identity, and a plain paragraph with none', async () => {
    const { editor } = await mount(styledPrompt());
    expect(paragraphs(editor)).toEqual([
      { text: 'Redraw the subject.', templateStyle: null },
      { text: words('film-styles', 'impasto-oil', 'still'), templateStyle: recordOf() },
    ]);
  });

  it('treats an attribute of the wrong shape as none: only the valid paragraph gets a thumbnail', async () => {
    const malformed: unknown[] = [
      'film-style-still',
      STILL,
      { ...OIL_RECORD, template: 'storyboard-grid-25' },
      { ...OIL_RECORD, set: 'impact-accents' },
      { ...OIL_RECORD, style: 'no-such-style' },
      { ...OIL_RECORD, part: 'shot' },
      { ...OIL_RECORD, template: 'no-such-template' },
    ];
    const fragment = promptOf(
      { text: 'Redraw the subject.' },
      ...malformed.map((style, at) => ({ text: `Malformed ${String(at)}.`, style })),
      { text: words('film-styles', 'impasto-oil', 'still'), style: recordOf() },
    );
    const { editor } = await mount(fragment);
    const one = await thumb();
    const last = span(editor, malformed.length + 1);
    expect(editor.view.nodeDOM(last.at)?.contains(one)).toBe(true);
  });
});

describe('Enter in a style paragraph', () => {
  it('starts a plain paragraph after it at its end, the style as it was', async () => {
    const { editor } = await mount(styledPrompt());
    caretAt(editor, span(editor, 1).to);
    press(editor, 'Enter');
    expect(paragraphs(editor)).toEqual([
      { text: 'Redraw the subject.', templateStyle: null },
      { text: words('film-styles', 'impasto-oil', 'still'), templateStyle: recordOf() },
      { text: '', templateStyle: null },
    ]);
    expect(editor.state.selection.from).toBe(span(editor, 2).from);
  });

  it('starts a plain paragraph before it at its start, the style as it was', async () => {
    const { editor } = await mount(oilPrompt());
    caretAt(editor, span(editor, 1).from);
    press(editor, 'Enter');
    expect(paragraphs(editor)).toEqual([
      { text: 'Redraw.', templateStyle: null },
      { text: '', templateStyle: null },
      { text: OIL, templateStyle: OIL_RECORD },
    ]);
    expect(editor.state.selection.from).toBe(span(editor, 2).from);
  });

  it('is back as it was after Enter at its start and then Backspace', async () => {
    const fragment = oilPrompt({ text: 'After.' });
    const { editor } = await mount(fragment);
    const before = stored(fragment);
    caretAt(editor, span(editor, 1).from);
    press(editor, 'Enter');
    press(editor, 'Backspace');
    expect(paragraphs(editor)).toEqual(before);
    expect(stored(fragment)).toEqual(before);
    expect(editor.state.selection.from).toBe(span(editor, 1).from);
    await waitFor(() => expect(markedEdited()).toBe(false));
  });

  it('does nothing in the middle of its words', async () => {
    const fragment = oilPrompt();
    const { editor } = await mount(fragment);
    const at = span(editor, 1).from + 'Thick oil'.length;
    caretAt(editor, at);
    press(editor, 'Enter');
    expect(paragraphs(editor)).toEqual([
      { text: 'Redraw.', templateStyle: null },
      { text: OIL, templateStyle: OIL_RECORD },
    ]);
    expect(stored(fragment)).toEqual(paragraphs(editor));
    expect(editor.state.selection.from).toBe(at);
  });

  it('does nothing with words selected in it, even up to its end', async () => {
    const { editor } = await mount(oilPrompt());
    const { from, to } = span(editor, 1);
    for (const range of [{ from: from + 1, to: to - 1 }, { from: from + 'Thick '.length, to }]) {
      act(() => {
        editor.commands.setTextSelection(range);
      });
      press(editor, 'Enter');
      expect(paragraphs(editor)).toEqual([
        { text: 'Redraw.', templateStyle: null },
        { text: OIL, templateStyle: OIL_RECORD },
      ]);
    }
  });

  it('picks from an open `@` list in the middle of its words: the reference goes in and the style stays one paragraph', async () => {
    const { editor } = await mount(oilPrompt(), undefined, [NOTE]);
    caretAt(editor, span(editor, 1).from + 'Thick oil'.length);
    typeKeys(editor, ' @');
    await screen.findByText('Note');
    press(editor, 'Enter', 13);
    await waitFor(() => expect(chipsIn(editor, 1)).toBe(1));
    expect(paragraphs(editor).map((one) => one.templateStyle)).toEqual([null, OIL_RECORD]);
    expect(document.querySelector('[data-testid^="reference-mention-option-"]')).toBeNull();
    await waitFor(() => expect(markedEdited()).toBe(true));
  });
});

describe('a style paragraph kept one paragraph', () => {
  it.each([
    ['start', 0],
    ['middle', 'Thick oil'.length],
    ['end', OIL.length],
  ])('joins two lines pasted at its %s into it, with a space where the line broke', async (_where, offset) => {
    const fragment = oilPrompt({ text: 'After.' });
    const { editor } = await mount(fragment);
    caretAt(editor, span(editor, 1).from + offset);
    act(() => {
      editor.view.pasteText('Gold\nleaf');
    });
    const joined = `${OIL.slice(0, offset)}Gold leaf${OIL.slice(offset)}`;
    expect(paragraphs(editor)).toEqual([
      { text: 'Redraw.', templateStyle: null },
      { text: joined, templateStyle: OIL_RECORD },
      { text: 'After.', templateStyle: null },
    ]);
    expect(stored(fragment)).toEqual(paragraphs(editor));
    expect(editor.state.selection.from).toBe(span(editor, 1).from + offset + 'Gold leaf'.length);
    await waitFor(() => expect(thumbs()).toHaveLength(1));
  });

  it('is taken back to the words before the paste by one undo', async () => {
    const { editor } = await mount(oilPrompt());
    caretAt(editor, span(editor, 1).from + 'Thick oil'.length);
    act(() => {
      editor.view.pasteText('Gold\nleaf');
    });
    act(() => {
      editor.commands.undo();
    });
    expect(paragraphs(editor)).toEqual([
      { text: 'Redraw.', templateStyle: null },
      { text: OIL, templateStyle: OIL_RECORD },
    ]);
  });

  it('leaves a copy of its record carried into another place as plain words', async () => {
    const fragment = oilPrompt({ text: 'After.' });
    const { editor } = await mount(fragment);
    act(() => {
      const { state } = editor.view;
      const copy = state.schema.nodes.paragraph.create({ templateStyle: OIL_RECORD }, state.schema.text('oil'));
      editor.view.dispatch(state.tr.insert(state.doc.content.size, copy));
    });
    expect(paragraphs(editor)).toEqual([
      { text: 'Redraw.', templateStyle: null },
      { text: OIL, templateStyle: OIL_RECORD },
      { text: 'After.', templateStyle: null },
      { text: 'oil', templateStyle: null },
    ]);
    expect(stored(fragment)).toEqual(paragraphs(editor));
  });

  it('leaves a machine edit and a canvas batch write as they come', async () => {
    const fragment = oilPrompt();
    const { editor } = await mount(fragment);
    act(() => {
      const { state } = editor.view;
      const copy = state.schema.nodes.paragraph.create({ templateStyle: OIL_RECORD }, state.schema.text('Machine.'));
      dispatchMachineEdit(editor.view, state.tr.insert(state.doc.content.size, copy));
    });
    act(() => {
      (fragment.doc as Y.Doc).transact(() => {
        const half = new Y.XmlElement('paragraph');
        half.insert(0, [new Y.XmlText('Batch.')]);
        half.setAttribute('templateStyle', OIL_RECORD as unknown as string);
        fragment.insert(fragment.length, [half]);
      }, CANVAS_UNDO);
    });
    await waitFor(() => expect(paragraphs(editor)).toHaveLength(4));
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
    expect(paragraphs(editor).map((one) => one.templateStyle)).toEqual([null, OIL_RECORD, OIL_RECORD, OIL_RECORD]);
  });

  it('leaves a collaborator\'s change to it as it comes', async () => {
    // An old page splits the style in its middle and keeps the record on both halves.
    const fragment = oilPrompt();
    const { editor } = await mount(fragment);
    const peer = new Y.Doc();
    Y.applyUpdate(peer, Y.encodeStateAsUpdate(fragment.doc as Y.Doc));
    peer.on('update', (update: Uint8Array) => Y.applyUpdate(fragment.doc as Y.Doc, update, 'from-peer'));
    act(() => {
      const prompt = peer.getXmlFragment('prompt');
      const half = new Y.XmlElement('paragraph');
      half.insert(0, [new Y.XmlText(' paint.')]);
      half.setAttribute('templateStyle', OIL_RECORD as unknown as string);
      peer.transact(() => {
        ((prompt.get(1) as Y.XmlElement).get(0) as Y.XmlText).delete('Thick oil'.length, ' paint.'.length);
        prompt.insert(2, [half]);
      });
    });
    await waitFor(() => expect(paragraphs(editor)).toHaveLength(3));
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
    expect(paragraphs(editor)).toEqual([
      { text: 'Redraw.', templateStyle: null },
      { text: 'Thick oil', templateStyle: OIL_RECORD },
      { text: ' paint.', templateStyle: OIL_RECORD },
    ]);
  });
});

describe('joining a style paragraph', () => {
  it('takes back an empty line above it on Backspace at its start, the style as it was', async () => {
    const { editor } = await mount(promptOf({ text: 'Redraw.' }, { text: '' }, { text: OIL, style: OIL_RECORD }));
    await thumb();
    caretAt(editor, span(editor, 2).from);
    press(editor, 'Backspace');
    expect(paragraphs(editor)).toEqual([
      { text: 'Redraw.', templateStyle: null },
      { text: OIL, templateStyle: OIL_RECORD },
    ]);
    await thumb();
  });

  it('drops the style when Backspace at its start joins it into words above', async () => {
    const { editor } = await mount(oilPrompt());
    await thumb();
    caretAt(editor, span(editor, 1).from);
    press(editor, 'Backspace');
    expect(paragraphs(editor)).toEqual([{ text: `Redraw.${OIL}`, templateStyle: null }]);
    await waitFor(() => expect(thumbs()).toHaveLength(0));
  });

  it('takes the next paragraph in on Delete at its end, as edited words of the style', async () => {
    const { editor } = await mount(oilPrompt({ text: 'After.' }));
    await thumb();
    caretAt(editor, span(editor, 1).to);
    press(editor, 'Delete');
    expect(paragraphs(editor)).toEqual([
      { text: 'Redraw.', templateStyle: null },
      { text: `${OIL}After.`, templateStyle: OIL_RECORD },
    ]);
    await waitFor(() => expect(markedEdited()).toBe(true));
  });

  it('keeps the earlier style when lines dragged across two styles\' seam are dropped into the later one', async () => {
    const accent = recordOf(ACCENT);
    const { editor } = await mount(promptOf({ text: 'Redraw.' }, { text: OIL, style: OIL_RECORD }, { text: accent.words, style: accent }, { text: 'After.' }));
    const oil = span(editor, 1);
    const flash = span(editor, 2);
    act(() => {
      // ProseMirror's own drop of a selection across the seam: take it out, then put it back as two lines.
      const { state } = editor.view;
      const line = (text: string) => state.schema.nodes.paragraph.create(null, state.schema.text(text));
      const tr = state.tr.delete(oil.to - 2, flash.from + 2);
      const at = tr.mapping.map(oil.to - 2) + 4;
      tr.replace(at, at, new Slice(Fragment.from([line('t.'), line(accent.words.slice(0, 2))]), 1, 1));
      editor.view.dispatch(tr.setMeta('uiEvent', 'drop'));
    });
    expect(paragraphs(editor).map((one) => one.templateStyle)).toEqual([null, OIL_RECORD, null]);
    await waitFor(() => expect(thumbs()).toHaveLength(1));
    expect(thumbs()[0]?.querySelector('img')?.getAttribute('src')).toBe('/template-styles/film-styles/impasto-oil.webp');
  });
});

describe('emptying a style paragraph', () => {
  it('drops the style once all its words are deleted', async () => {
    const { editor } = await mount(oilPrompt());
    await thumb();
    const { from, to } = span(editor, 1);
    act(() => {
      editor.view.dispatch(editor.view.state.tr.delete(from, to));
    });
    expect(paragraphs(editor)).toEqual([
      { text: 'Redraw.', templateStyle: null },
      { text: '', templateStyle: null },
    ]);
    await waitFor(() => expect(thumbs()).toHaveLength(0));
  });

  it('drops the style when an input method empties it, once the composition ends, and one undo brings both back', async () => {
    const fragment = oilPrompt();
    const { editor } = await mount(fragment);
    await thumb();
    const view = editor.view as unknown as { input: { composing: boolean }; dom: HTMLElement };
    view.input.composing = true;
    act(() => {
      const { from, to } = span(editor, 1);
      editor.view.dispatch(editor.view.state.tr.delete(from, to));
    });
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
    expect(paragraphs(editor)[1]).toEqual({ text: '', templateStyle: OIL_RECORD });
    view.input.composing = false;
    act(() => {
      view.dom.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '' }));
    });
    await waitFor(() => expect(paragraphs(editor)[1]).toEqual({ text: '', templateStyle: null }));
    expect(stored(fragment)[1]).toEqual({ text: '', templateStyle: null });
    await waitFor(() => expect(thumbs()).toHaveLength(0));
    act(() => {
      editor.commands.undo();
    });
    expect(paragraphs(editor)[1]).toEqual({ text: OIL, templateStyle: OIL_RECORD });
  });

  it('leaves words typed after the input method emptied it plain', async () => {
    const fragment = oilPrompt();
    const { editor } = await mount(fragment);
    const view = editor.view as unknown as { input: { composing: boolean }; dom: HTMLElement };
    view.input.composing = true;
    act(() => {
      const { from, to } = span(editor, 1);
      editor.view.dispatch(editor.view.state.tr.delete(from, to));
    });
    view.input.composing = false;
    act(() => {
      view.dom.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '' }));
    });
    await waitFor(() => expect(paragraphs(editor)[1]?.templateStyle).toBeNull());
    caretAt(editor, span(editor, 1).from);
    typeKeys(editor, 'Mine.');
    expect(paragraphs(editor)[1]).toEqual({ text: 'Mine.', templateStyle: null });
  });
});

describe('the clipboard and a style paragraph', () => {
  // Unchanged by the design: what is copied out of a style paragraph names no style.
  it('copies its words without the style', async () => {
    const { editor } = await mount(styledPrompt());
    const { from, to } = span(editor, 1);
    const { dom, text } = editor.view.serializeForClipboard(editor.state.doc.slice(from, to));
    expect(text).toBe(words('film-styles', 'impasto-oil', 'still'));
    expect(dom.innerHTML).not.toMatch(/film-style|impasto-oil|template-?style/i);
  });

  it('lands pasted HTML that claims a style as plain words', async () => {
    const { editor } = await mount(promptOf({ text: 'Redraw.' }));
    caretAt(editor, span(editor, 0).to);
    act(() => {
      editor.view.pasteHTML(`<p templatestyle='${JSON.stringify(OIL_RECORD)}' data-template-style='${JSON.stringify(OIL_RECORD)}'>A</p><p templatestyle='${JSON.stringify(OIL_RECORD)}'>Pasted words.</p>`);
    });
    expect(paragraphs(editor).map((one) => one.templateStyle)).toEqual([null, null]);
    expect(thumbs()).toHaveLength(0);
  });

  it('takes words pasted into it as words of the style, shown edited', async () => {
    const fragment = oilPrompt();
    const { editor } = await mount(fragment);
    caretAt(editor, span(editor, 1).to);
    act(() => {
      editor.view.pasteText(' And gold.');
    });
    expect(paragraphs(editor)[1]).toEqual({ text: `${OIL} And gold.`, templateStyle: OIL_RECORD });
    await waitFor(() => expect(markedEdited()).toBe(true));
  });
});

describe('the edited mark', () => {
  it('shows once the user types in it, not in another paragraph, and goes once the words are back as written', async () => {
    const fragment = oilPrompt();
    const { editor } = await mount(fragment);
    await thumb();
    caretAt(editor, span(editor, 0).to);
    typeKeys(editor, ' Now.');
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
    expect(markedEdited()).toBe(false);
    caretAt(editor, span(editor, 1).to);
    typeKeys(editor, '!');
    await waitFor(() => expect(markedEdited()).toBe(true));
    // The browser deletes a character itself; ProseMirror reads the change back as this step.
    act(() => {
      const end = span(editor, 1).to;
      editor.view.dispatch(editor.view.state.tr.delete(end - 1, end));
    });
    await waitFor(() => expect(markedEdited()).toBe(false));
    // The record keeps the words it was written with throughout.
    expect(stored(fragment)[1]).toEqual({ text: OIL, templateStyle: OIL_RECORD });
  });

  it('shows for a collaborator\'s words arriving, which leave the record as it was', async () => {
    const fragment = oilPrompt();
    const { editor } = await mount(fragment);
    await thumb();
    act(() => {
      (fragment.doc as Y.Doc).transact(() => {
        ((fragment.get(1) as Y.XmlElement).get(0) as Y.XmlText).insert(0, 'Very ');
      }, 'from-peer');
    });
    await waitFor(() => expect(paragraphs(editor)[1]).toEqual({ text: `Very ${OIL}`, templateStyle: OIL_RECORD }));
    await waitFor(() => expect(markedEdited()).toBe(true));
  });

  it('follows a composition without drawing the thumbnail anew', async () => {
    const { editor } = await mount(oilPrompt());
    const drawn = await thumb();
    const view = editor.view as unknown as { input: { composing: boolean } };
    caretAt(editor, span(editor, 1).to);
    view.input.composing = true;
    typeKeys(editor, '油');
    await waitFor(() => expect(markedEdited()).toBe(true));
    expect(thumbs()[0]).toBe(drawn);
    view.input.composing = false;
  });

  it('does not show after the interface language changes', async () => {
    await mount(styledPrompt());
    await thumb();
    act(() => {
      setLocale('ja');
    });
    await waitFor(() => expect(vi.mocked(ensureTemplateStyleMessages)).toHaveBeenCalledWith('ja'));
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
    expect(markedEdited()).toBe(false);
  });

  it('shows on hover as the name marked edited', async () => {
    await mount(promptOf({ text: 'Redraw.' }, { text: `${OIL} Gold.`, style: OIL_RECORD }));
    await userEvent.setup().hover(await thumb());
    expect(await screen.findByRole('tooltip')).toHaveTextContent(t('canvas.template.styleEdited', { name: nameOf('film-styles', 'impasto-oil') }));
  });
});

describe('a style paragraph between two clients', () => {
  /**
   * Two documents exchanging every update, as two browsers on one Space do.
   * @param local - The document the editor is bound to.
   * @returns The other client's document.
   */
  function peerOf(local: Y.Doc): Y.Doc {
    const peer = new Y.Doc();
    Y.applyUpdate(peer, Y.encodeStateAsUpdate(local));
    local.on('update', (update: Uint8Array, origin: unknown) => {
      if (origin !== 'from-peer') Y.applyUpdate(peer, update, 'from-local');
    });
    peer.on('update', (update: Uint8Array, origin: unknown) => {
      if (origin !== 'from-local') Y.applyUpdate(local, update, 'from-peer');
    });
    return peer;
  }

  // Unchanged by the design (y-tiptap's own behaviour, design 3.2 B): an
  // editor that does not know the attribute drops it on its next edit and keeps every word.
  it('keeps the words when an editor that does not know the attribute edits the prompt', async () => {
    const fragment = oilPrompt();
    const { editor } = await mount(fragment);
    const peer = peerOf(fragment.doc as Y.Doc);
    const old = new Editor({
      element: document.createElement('div'),
      extensions: [PromptDocument, Paragraph, Text, PromptNote, Collaboration.configure({ fragment: peer.getXmlFragment('prompt') })],
    });
    act(() => {
      old.commands.insertContentAt(1, 'Then ');
    });
    await waitFor(() => expect(paragraphs(editor).map((one) => one.text)).toEqual(['Then Redraw.', OIL]));
    old.destroy();
  });
});

describe('the thumbnail heading a style paragraph', () => {
  it('sits in the style paragraph only, showing the style\'s picture', async () => {
    const { editor } = await mount(styledPrompt());
    const one = await thumb();
    expect(editor.view.nodeDOM(span(editor, 1).at)?.contains(one)).toBe(true);
    expect(editor.view.nodeDOM(span(editor, 0).at)?.contains(one)).toBe(false);
    expect(one.querySelector('img')?.getAttribute('src')).toBe('/template-styles/film-styles/impasto-oil.webp');
  });

  it('is a widget that keeps its events and selection from the editor', async () => {
    await mount(styledPrompt());
    /** The view desc ProseMirror keeps on a widget's element. */
    interface WidgetDesc {
      stopEvent: (event: Event) => boolean;
      ignoreMutation: (mutation: { type: string }) => boolean;
      widget?: unknown;
    }
    const descs: WidgetDesc[] = [];
    for (let at: Node | null = await thumb(); at !== null; at = at.parentNode) {
      const own = (at as unknown as { pmViewDesc?: WidgetDesc }).pmViewDesc;
      if (own?.widget !== undefined) descs.push(own);
    }
    const desc = descs[0];
    expect(desc?.stopEvent(new MouseEvent('mousedown'))).toBe(true);
    expect(desc?.stopEvent(new KeyboardEvent('keydown', { key: 'z', metaKey: true }))).toBe(true);
    expect(desc?.ignoreMutation({ type: 'selection' })).toBe(true);
  });

  it('leaves an undo pressed on it to the canvas: the editor takes nothing back', async () => {
    const { editor } = await mount(styledPrompt());
    caretAt(editor, span(editor, 0).to);
    typeKeys(editor, ' Now.');
    fireEvent.keyDown(await thumb(), { key: 'z', metaKey: true });
    expect(paragraphs(editor)[0]?.text).toBe('Redraw the subject. Now.');
  });

  it('names the style on hover', async () => {
    await mount(styledPrompt());
    await userEvent.setup().hover(await thumb());
    expect(await screen.findByRole('tooltip')).toHaveTextContent(nameOf('film-styles', 'impasto-oil'));
  });

  it('does not name the style when focus is put on it by code', async () => {
    await mount(styledPrompt());
    const one = await thumb();
    act(() => {
      one.focus();
    });
    fireEvent.focus(one);
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
    expect(screen.queryByRole('tooltip')).toBeNull();
  });

  it('shows the name in place of a picture for a set without thumbnails', async () => {
    await mount(styledPrompt(ACCENT));
    const one = await thumb();
    expect(one.querySelector('img')).toBeNull();
    expect(one).toHaveTextContent(nameOf('impact-accents', 'white-flash'));
  });

  it('is gone in a mode whose prompt holds no style paragraph', async () => {
    const { result } = await mount(styledPrompt());
    await thumb();
    result.rerender(<Box fragment={promptOf({ text: 'A plain prompt in another mode.' })} />);
    await waitFor(() => expect(screen.getByTestId('generate-prompt-editor').textContent).toContain('A plain prompt in another mode.'));
    expect(thumbs()).toHaveLength(0);
  });
});

describe('the style words the thumbnail reads', () => {
  it('are fetched for the current locale when the prompt holds a style paragraph, and not for a plain prompt', async () => {
    const { result } = await mount(promptOf({ text: 'A plain prompt.' }));
    expect(vi.mocked(ensureTemplateStyleMessages)).not.toHaveBeenCalled();
    result.unmount();
    await mount(styledPrompt());
    await waitFor(() => expect(vi.mocked(ensureTemplateStyleMessages)).toHaveBeenCalledWith(getLocale()));
  });

  it('name the thumbnail once they arrive after it is drawn', async () => {
    // A page that never opened the template menu has no style words until the thumbnail asks for them.
    setLocaleMessages('en', en as Record<string, unknown>);
    let arrive: (ok: boolean) => void = () => undefined;
    vi.mocked(ensureTemplateStyleMessages).mockImplementationOnce(() => new Promise<boolean>((resolve) => { arrive = resolve; }));
    await mount(styledPrompt());
    const shown = await thumb();
    // Until they arrive the name stays empty (design 4.2), never the message key.
    expect(shown.getAttribute('aria-label')).toBe('');
    await act(async () => {
      mergeLocaleMessages('en', stylesEn as Record<string, unknown>);
      arrive(true);
      await Promise.resolve();
    });
    await waitFor(() => expect((thumbs()[0] as HTMLElement).getAttribute('aria-label')).toBe(nameOf('film-styles', 'impasto-oil')));
  });

  it('let a locale switch rebuild the editor without updating the thumbnails during its render', async () => {
    const errors = vi.spyOn(console, 'error');
    const fragment = styledPrompt();
    const { result } = await mount(fragment);
    await thumb();
    // A panel hands the editor its empty-list label in the new language, which builds the editor anew.
    result.rerender(<Box fragment={fragment} emptyLabel='No references in this language' />);
    await thumb();
    expect(errors.mock.calls.filter(([first]) => String(first).includes('Cannot update a component'))).toEqual([]);
  });

  it('are fetched again for a newly picked locale', async () => {
    await mount(styledPrompt());
    await waitFor(() => expect(vi.mocked(ensureTemplateStyleMessages)).toHaveBeenCalledWith('en'));
    act(() => {
      setLocale('ja');
    });
    await waitFor(() => expect(vi.mocked(ensureTemplateStyleMessages)).toHaveBeenCalledWith('ja'));
  });
});

// Unchanged by the design: the attribute and its thumbnail never reach what is sent.
describe('words the panel puts in with no caret placed', () => {
  it('land before the style paragraph, which stays as it was', async () => {
    const handle = React.createRef<PromptEditorHandle>();
    const { editor } = await mount(styledPrompt(), handle);
    act(() => {
      handle.current?.insertText('Slow push in.');
    });
    expect(paragraphs(editor)).toEqual([
      { text: 'Redraw the subject. Slow push in.', templateStyle: null },
      { text: words('film-styles', 'impasto-oil', 'still'), templateStyle: recordOf() },
    ]);
  });

  it('start a paragraph of their own before a prompt holding only the style paragraph', async () => {
    const handle = React.createRef<PromptEditorHandle>();
    const { editor } = await mount(promptOf({ text: words('film-styles', 'impasto-oil', 'still'), style: recordOf() }), handle);
    act(() => {
      handle.current?.insertText('Slow push in.');
    });
    expect(paragraphs(editor)).toEqual([
      { text: 'Slow push in.', templateStyle: null },
      { text: words('film-styles', 'impasto-oil', 'still'), templateStyle: recordOf() },
    ]);
  });

  it('and a reference picked from the rail lands there too', async () => {
    const handle = React.createRef<PromptEditorHandle>();
    const { editor } = await mount(styledPrompt(), handle);
    act(() => {
      handle.current?.insertReference({ refId: 'e->me', sourceNodeId: 'e', sourceNodeType: 'image', sourceNodeName: 'E', thumbnail: 'e.png' });
    });
    const kinds: string[][] = [];
    editor.state.doc.forEach((node) => {
      const inner: string[] = [];
      node.forEach((child) => inner.push(child.type.name));
      kinds.push(inner);
    });
    expect(kinds[0]).toContain(REFERENCE_MENTION_NODE);
    expect(paragraphs(editor)[1]).toEqual({ text: words('film-styles', 'impasto-oil', 'still'), templateStyle: recordOf() });
  });

  it('while focusing a prompt holding only the style paragraph writes nothing', async () => {
    const handle = React.createRef<PromptEditorHandle>();
    const { editor } = await mount(promptOf({ text: words('film-styles', 'impasto-oil', 'still'), style: recordOf() }), handle);
    act(() => {
      handle.current?.focus();
    });
    expect(paragraphs(editor)).toEqual([{ text: words('film-styles', 'impasto-oil', 'still'), templateStyle: recordOf() }]);
  });

  it('and words typed after the panel focuses the prompt, land there too', async () => {
    const handle = React.createRef<PromptEditorHandle>();
    const { editor } = await mount(styledPrompt(), handle);
    act(() => {
      handle.current?.focus();
    });
    typeKeys(editor, ' Wide.');
    expect(paragraphs(editor)).toEqual([
      { text: 'Redraw the subject. Wide.', templateStyle: null },
      { text: words('film-styles', 'impasto-oil', 'still'), templateStyle: recordOf() },
    ]);
  });
});

describe('the words a styled prompt sends', () => {
  it('are the same through all three readers as the same words with no style', async () => {
    const styled = styledPrompt();
    const plain = promptOf({ text: 'Redraw the subject.' }, { text: words('film-styles', 'impasto-oil', 'still') });
    const handle = React.createRef<PromptEditorHandle>();
    const { result } = await mount(styled, handle);
    const sentStyled = handle.current?.serializePrompt();
    result.unmount();
    await mount(plain, handle);
    expect(sentStyled).toBe(`Redraw the subject.\n\n${words('film-styles', 'impasto-oil', 'still')}`);
    expect(handle.current?.serializePrompt()).toBe(sentStyled);
    expect(serializePromptFragment(styled, [], NO_MENTION_TOKENS)).toBe(serializePromptFragment(plain, [], NO_MENTION_TOKENS));
    const previewWords = { reference: 'Reference', notePrefix: 'Note: ' };
    expect(promptPreviewLine(styled, previewWords)).toBe(promptPreviewLine(plain, previewWords));
  });
});
