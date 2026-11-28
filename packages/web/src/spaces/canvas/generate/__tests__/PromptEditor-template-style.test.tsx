// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * A template style in the prompt editor (inner#2196 design 4.1, 4.2): the
 * style's paragraph carries a `templateStyle` attribute `{ template, set,
 * style, part, edited }`, read only when its shape is valid; it is kept off the
 * clipboard, follows splits and joins as the design says, and only the user's
 * own input marks it edited. A thumbnail widget heads the paragraph, names the
 * style on hover, and keeps its events from the editor. What is sent to the
 * model stays the words alone.
 */

import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Editor, getAttributesFromExtensions } from '@tiptap/core';
import { Collaboration } from '@tiptap/extension-collaboration';
import { Paragraph } from '@tiptap/extension-paragraph';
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
import { ensureTemplateStyleMessages } from '@web/spaces/canvas/generate/template-style-messages';

/** A style attribute as the prompt editor stores it. */
interface Identity {
  template: string;
  set: string;
  style: string;
  part: string;
  edited: boolean;
}

const STILL: Identity = { template: 'film-style-still', set: 'film-styles', style: 'impasto-oil', part: 'still', edited: false };
const ACCENT: Identity = { template: 'impact-frame-hit', set: 'impact-accents', style: 'white-flash', part: 'accent', edited: false };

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
  return promptOf({ text: 'Redraw the subject.' }, { text: words(identity.set, identity.style, identity.part), style: identity });
}

/**
 * The prompt editor bound to a fragment, in a panel.
 * @param props - Component props.
 * @param props.fragment - The prompt.
 * @param props.handle - Where the handle goes.
 * @param props.emptyLabel - The empty-list label, which a panel hands over in the user's language.
 * @returns The editor.
 */
function Box({ fragment, handle, emptyLabel = 'No references' }: { fragment: Y.XmlFragment; handle?: React.Ref<PromptEditorHandle>; emptyLabel?: string }): React.JSX.Element {
  return (
    <TooltipProvider delayDuration={0}>
      <PromptEditor
        ref={handle}
        fragment={fragment}
        placeholder='Write'
        onTextChange={vi.fn()}
        onAtMentionsChange={vi.fn()}
        references={[]}
        referenceKinds={[]}
        mentionEmptyLabel={emptyLabel}
      />
    </TooltipProvider>
  );
}

/**
 * Mounts the prompt editor on a fragment.
 * @param fragment - The prompt.
 * @param handle - Where the handle goes.
 * @returns The live editor and the render result.
 */
async function mount(fragment: Y.XmlFragment, handle?: React.Ref<PromptEditorHandle>): Promise<{ editor: Editor; result: ReturnType<typeof render> }> {
  const result = render(<Box fragment={fragment} handle={handle} />);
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
 */
function press(editor: Editor, key: string): void {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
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
    element.setAttribute('templatestyle', JSON.stringify(STILL));
    element.setAttribute('data-template-style', JSON.stringify(STILL));
    expect(declared?.attribute.parseHTML?.(element)).toBeNull();
  });

  it('reads a stored style paragraph with its identity, and a plain paragraph with none', async () => {
    const { editor } = await mount(styledPrompt());
    expect(paragraphs(editor)).toEqual([
      { text: 'Redraw the subject.', templateStyle: null },
      { text: words('film-styles', 'impasto-oil', 'still'), templateStyle: STILL },
    ]);
  });

  it('treats an attribute of the wrong shape as none: only the valid paragraph gets a thumbnail', async () => {
    const malformed: unknown[] = [
      'film-style-still',
      { ...STILL, template: 'storyboard-grid-25' },
      { ...STILL, set: 'impact-accents' },
      { ...STILL, style: 'no-such-style' },
      { ...STILL, part: 'shot' },
      { ...STILL, template: 'no-such-template' },
    ];
    const fragment = promptOf(
      { text: 'Redraw the subject.' },
      ...malformed.map((style, at) => ({ text: `Malformed ${String(at)}.`, style })),
      { text: words('film-styles', 'impasto-oil', 'still'), style: STILL },
    );
    const { editor } = await mount(fragment);
    const one = await thumb();
    const last = span(editor, malformed.length + 1);
    expect(editor.view.nodeDOM(last.at)?.contains(one)).toBe(true);
  });
});

describe('splitting and joining a style paragraph', () => {
  it('starts a plain paragraph on Enter at its end and leaves it unedited', async () => {
    const { editor } = await mount(styledPrompt());
    caretAt(editor, span(editor, 1).to);
    press(editor, 'Enter');
    expect(paragraphs(editor)).toEqual([
      { text: 'Redraw the subject.', templateStyle: null },
      { text: words('film-styles', 'impasto-oil', 'still'), templateStyle: STILL },
      { text: '', templateStyle: null },
    ]);
  });

  it('leaves the style unedited when Enter at its start puts an empty line above its words', async () => {
    const fragment = promptOf({ text: 'Redraw.' }, { text: 'Thick oil paint.', style: STILL });
    const { editor } = await mount(fragment);
    caretAt(editor, span(editor, 1).from);
    press(editor, 'Enter');
    expect(paragraphs(editor)).toEqual([
      { text: 'Redraw.', templateStyle: null },
      { text: '', templateStyle: null },
      { text: 'Thick oil paint.', templateStyle: STILL },
    ]);
  });

  it('keeps the style on both halves of a split in its middle, marked edited', async () => {
    const fragment = promptOf({ text: 'Redraw.' }, { text: 'Thick oil paint.', style: STILL });
    const { editor } = await mount(fragment);
    caretAt(editor, span(editor, 1).from + 'Thick oil'.length);
    press(editor, 'Enter');
    expect(paragraphs(editor)).toEqual([
      { text: 'Redraw.', templateStyle: null },
      { text: 'Thick oil', templateStyle: { ...STILL, edited: true } },
      { text: ' paint.', templateStyle: { ...STILL, edited: true } },
    ]);
    // Both halves are one style paragraph, headed by one thumbnail (design 4.1, 4.2).
    await waitFor(() => expect(thumbs()).toHaveLength(1));
    expect(thumbs()[0]?.closest('p')?.textContent).toContain('Thick oil');
  });

  it('drops the style when its paragraph is joined into the one before', async () => {
    const fragment = promptOf({ text: 'Redraw.' }, { text: 'Thick oil paint.', style: STILL });
    const { editor } = await mount(fragment);
    await thumb();
    caretAt(editor, span(editor, 1).from);
    press(editor, 'Backspace');
    expect(paragraphs(editor)).toEqual([{ text: 'Redraw.Thick oil paint.', templateStyle: null }]);
    await waitFor(() => expect(thumbs()).toHaveLength(0));
  });

  it('drops the style once all its words are deleted', async () => {
    const fragment = promptOf({ text: 'Redraw.' }, { text: 'Thick oil paint.', style: STILL });
    const { editor } = await mount(fragment);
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
      editor.view.pasteHTML(`<p templatestyle='${JSON.stringify(STILL)}' data-template-style='${JSON.stringify(STILL)}'>A</p><p templatestyle='${JSON.stringify(STILL)}'>Pasted words.</p>`);
    });
    expect(paragraphs(editor).map((one) => one.templateStyle)).toEqual([null, null]);
    expect(thumbs()).toHaveLength(0);
  });

  it('marks the style edited when the user pastes into it', async () => {
    const fragment = promptOf({ text: 'Redraw.' }, { text: 'Thick oil paint.', style: STILL });
    const { editor } = await mount(fragment);
    caretAt(editor, span(editor, 1).to);
    act(() => {
      editor.view.pasteText(' And gold.');
    });
    expect(paragraphs(editor)[1]).toEqual({ text: 'Thick oil paint. And gold.', templateStyle: { ...STILL, edited: true } });
  });
});

describe('what marks a style edited', () => {
  it('is the user typing in it, not typing in another paragraph', async () => {
    const fragment = promptOf({ text: 'Redraw.' }, { text: 'Thick oil paint.', style: STILL });
    const { editor } = await mount(fragment);
    caretAt(editor, span(editor, 0).to);
    typeKeys(editor, ' Now.');
    expect(paragraphs(editor)[1]).toEqual({ text: 'Thick oil paint.', templateStyle: STILL });
    caretAt(editor, span(editor, 1).to);
    typeKeys(editor, '!');
    expect(paragraphs(editor)[1]).toEqual({ text: 'Thick oil paint.!', templateStyle: { ...STILL, edited: true } });
    expect(stored(fragment)[1]).toEqual({ text: 'Thick oil paint.!', templateStyle: { ...STILL, edited: true } });
  });

  it('is never a machine edit', async () => {
    const fragment = promptOf({ text: 'Redraw.' }, { text: 'Thick oil paint.', style: STILL });
    const { editor } = await mount(fragment);
    const { to } = span(editor, 1);
    act(() => {
      dispatchMachineEdit(editor.view, editor.view.state.tr.insertText(' Machine.', to));
    });
    expect(paragraphs(editor)[1]).toEqual({ text: 'Thick oil paint. Machine.', templateStyle: STILL });
  });

  it('is never a canvas batch write into the prompt', async () => {
    const fragment = promptOf({ text: 'Redraw.' }, { text: 'Thick oil paint.', style: STILL });
    const { editor } = await mount(fragment);
    act(() => {
      (fragment.doc as Y.Doc).transact(() => {
        ((fragment.get(1) as Y.XmlElement).get(0) as Y.XmlText).insert(0, 'Very ');
      }, CANVAS_UNDO);
    });
    await waitFor(() => expect(paragraphs(editor)[1]?.text).toBe('Very Thick oil paint.'));
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
    expect(paragraphs(editor)[1]).toEqual({ text: 'Very Thick oil paint.', templateStyle: STILL });
    expect(stored(fragment)[1]).toEqual({ text: 'Very Thick oil paint.', templateStyle: STILL });
  });

  it('waits while an input method composes, then marks it once the composition ends', async () => {
    const fragment = promptOf({ text: 'Redraw.' }, { text: 'Thick oil paint.', style: STILL });
    const { editor } = await mount(fragment);
    const view = editor.view as unknown as { input: { composing: boolean }; dom: HTMLElement };
    caretAt(editor, span(editor, 1).to);
    view.input.composing = true;
    typeKeys(editor, '油');
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
    expect(paragraphs(editor)[1]).toEqual({ text: 'Thick oil paint.油', templateStyle: STILL });
    view.input.composing = false;
    act(() => {
      view.dom.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '油' }));
    });
    await waitFor(() => expect(paragraphs(editor)[1]).toEqual({ text: 'Thick oil paint.油', templateStyle: { ...STILL, edited: true } }));
  });

  it('stays unedited when a composition is cancelled and the words are back as they were', async () => {
    const fragment = promptOf({ text: 'Redraw.' }, { text: 'Thick oil paint.', style: STILL });
    const { editor } = await mount(fragment);
    const view = editor.view as unknown as { input: { composing: boolean }; dom: HTMLElement };
    caretAt(editor, span(editor, 1).to);
    view.input.composing = true;
    typeKeys(editor, 'n');
    // The input method takes its preedit back out, as when the user cancels it.
    act(() => {
      const end = span(editor, 1).to;
      editor.view.dispatch(editor.state.tr.delete(end - 1, end));
    });
    view.input.composing = false;
    act(() => {
      view.dom.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '' }));
    });
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
    expect(paragraphs(editor)[1]).toEqual({ text: 'Thick oil paint.', templateStyle: STILL });
  });

  it('is taken back with the composed words by one undo, as typed words are', async () => {
    const fragment = promptOf({ text: 'Redraw.' }, { text: 'Thick oil paint.', style: STILL });
    const { editor } = await mount(fragment);
    const view = editor.view as unknown as { input: { composing: boolean }; dom: HTMLElement };
    caretAt(editor, span(editor, 1).to);
    view.input.composing = true;
    typeKeys(editor, '油');
    view.input.composing = false;
    act(() => {
      view.dom.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '油' }));
    });
    await waitFor(() => expect(paragraphs(editor)[1]).toEqual({ text: 'Thick oil paint.油', templateStyle: { ...STILL, edited: true } }));
    act(() => {
      editor.commands.undo();
    });
    expect(paragraphs(editor)[1]).toEqual({ text: 'Thick oil paint.', templateStyle: STILL });
  });

  it('shows on hover as the name marked edited', async () => {
    const fragment = promptOf({ text: 'Redraw.' }, { text: 'Thick oil paint.', style: { ...STILL, edited: true } });
    await mount(fragment);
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

  it('is not marked edited by a collaborator\'s words arriving', async () => {
    const fragment = promptOf({ text: 'Redraw.' }, { text: 'Thick oil paint.', style: STILL });
    const { editor } = await mount(fragment);
    const peer = peerOf(fragment.doc as Y.Doc);
    act(() => {
      ((peer.getXmlFragment('prompt').get(1) as Y.XmlElement).get(0) as Y.XmlText).insert(0, 'Very ');
    });
    await waitFor(() => expect(paragraphs(editor)[1]?.text).toBe('Very Thick oil paint.'));
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
    expect(paragraphs(editor)[1]).toEqual({ text: 'Very Thick oil paint.', templateStyle: STILL });
    expect(stored(peer.getXmlFragment('prompt'))[1]).toEqual({ text: 'Very Thick oil paint.', templateStyle: STILL });
  });

  it('carries the edited mark the user\'s typing set to the collaborator', async () => {
    const fragment = promptOf({ text: 'Redraw.' }, { text: 'Thick oil paint.', style: STILL });
    const { editor } = await mount(fragment);
    const peer = peerOf(fragment.doc as Y.Doc);
    caretAt(editor, span(editor, 1).to);
    typeKeys(editor, '!');
    expect(stored(peer.getXmlFragment('prompt'))[1]).toEqual({ text: 'Thick oil paint.!', templateStyle: { ...STILL, edited: true } });
  });

  // Unchanged by the design (y-tiptap's own behaviour, design 3.2 B): an
  // editor that does not know the attribute drops it on its next edit and keeps every word.
  it('keeps the words when an editor that does not know the attribute edits the prompt', async () => {
    const fragment = promptOf({ text: 'Redraw.' }, { text: 'Thick oil paint.', style: STILL });
    const { editor } = await mount(fragment);
    const peer = peerOf(fragment.doc as Y.Doc);
    const old = new Editor({
      element: document.createElement('div'),
      extensions: [PromptDocument, Paragraph, Text, PromptNote, Collaboration.configure({ fragment: peer.getXmlFragment('prompt') })],
    });
    act(() => {
      old.commands.insertContentAt(1, 'Then ');
    });
    await waitFor(() => expect(paragraphs(editor).map((one) => one.text)).toEqual(['Then Redraw.', 'Thick oil paint.']));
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
  it('land before the style paragraph, which stays unedited', async () => {
    const handle = React.createRef<PromptEditorHandle>();
    const { editor } = await mount(styledPrompt(), handle);
    act(() => {
      handle.current?.insertText('Slow push in.');
    });
    expect(paragraphs(editor)).toEqual([
      { text: 'Redraw the subject. Slow push in.', templateStyle: null },
      { text: words('film-styles', 'impasto-oil', 'still'), templateStyle: STILL },
    ]);
  });

  it('start a paragraph of their own before a prompt holding only the style paragraph', async () => {
    const handle = React.createRef<PromptEditorHandle>();
    const { editor } = await mount(promptOf({ text: words('film-styles', 'impasto-oil', 'still'), style: STILL }), handle);
    act(() => {
      handle.current?.insertText('Slow push in.');
    });
    expect(paragraphs(editor)).toEqual([
      { text: 'Slow push in.', templateStyle: null },
      { text: words('film-styles', 'impasto-oil', 'still'), templateStyle: STILL },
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
    expect(paragraphs(editor)[1]).toEqual({ text: words('film-styles', 'impasto-oil', 'still'), templateStyle: STILL });
  });

  it('while focusing a prompt holding only the style paragraph writes nothing', async () => {
    const handle = React.createRef<PromptEditorHandle>();
    const { editor } = await mount(promptOf({ text: words('film-styles', 'impasto-oil', 'still'), style: STILL }), handle);
    act(() => {
      handle.current?.focus();
    });
    expect(paragraphs(editor)).toEqual([{ text: words('film-styles', 'impasto-oil', 'still'), templateStyle: STILL }]);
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
      { text: words('film-styles', 'impasto-oil', 'still'), templateStyle: STILL },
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
