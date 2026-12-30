// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * An input method's composition an editor takes none of (`refused-composition.ts`):
 * while the Space has no room for it (inner#1790 design 5.3, G-32), and on a
 * selected divider, picture or formula (#124, A5). The document, the selection
 * and what the page shows stay as they were at every step and after.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Node as PMNode } from '@tiptap/pm/model';
import { NodeSelection, type Selection } from '@tiptap/pm/state';
import type { EditorView } from '@tiptap/pm/view';
import * as Y from 'yjs';

vi.mock('@web/lib/toast', () => ({
  toast: { warning: vi.fn(), error: vi.fn(), info: vi.fn(), success: vi.fn() },
}));

import { changeLocale } from '@web/i18n/locale-bootstrap';
import { compose, compositionEvent, settle } from '@web/features/collab-editor/__tests__/helpers/browser-composition';
import {
  CANVAS_NAME,
  COPY,
  DOCUMENT_NAME,
  capture,
  clearToasts,
  enterState,
  expectUntouched,
  expectWarnings,
  flush,
  fragmentOf,
  nodesOf,
  openBody,
  openTiptap,
  pBlock as p,
  paragraphs,
  posOf,
  press,
  remoteChange,
  resetHarness,
  rows,
  select,
  type BlockInput,
  type TiptapKind,
} from '@web/features/collab-editor/__tests__/helpers/space-editor-harness';
import { documentBodyFragment } from '@breatic/shared';

/** One editor under test, whichever binding it is on. */
interface Subject {
  readonly view: EditorView;
  readonly doc: Y.Doc;
}

/** How each editor is opened on paragraphs of text. */
interface EditorCase {
  readonly label: string;
  readonly name: string;
  readonly open: (texts: string[]) => Subject;
  readonly fragment: (doc: Y.Doc) => Y.XmlFragment;
}

/**
 * A canvas editor's case.
 * @param label - Its name in the test titles.
 * @param kind - Which one.
 * @returns The case.
 */
const canvas = (label: string, kind: TiptapKind): EditorCase => ({
  label,
  name: CANVAS_NAME,
  open: (texts) => openTiptap(kind, paragraphs(...texts)),
  fragment: (doc) => fragmentOf(doc, kind),
});

const EDITORS: readonly EditorCase[] = [
  { label: 'document body', name: DOCUMENT_NAME, open: (texts) => openBody(texts.map((text) => p(text))), fragment: documentBodyFragment },
  canvas('canvas text node body', 'textBody'),
  canvas('prompt', 'prompt'),
];

/**
 * What the page shows, without the spot a refused composition is written in.
 * @param view - The view.
 * @returns The text.
 */
function shown(view: EditorView): string {
  const page = view.dom.cloneNode(true) as HTMLElement;
  page.querySelectorAll('[data-composition-spot]').forEach((spot) => { spot.remove(); });
  return page.textContent ?? '';
}

/** What must not change under a refused composition. */
interface Before {
  readonly doc: PMNode;
  readonly selection: Selection;
  readonly page: string;
  readonly cap: ReturnType<typeof capture>;
}

/**
 * Focuses the editor and notes how it stands.
 * @param subject - The editor.
 * @returns What must not change.
 */
async function begin({ view, doc }: Subject): Promise<Before> {
  view.focus();
  // The binding draws the carets once, a task after the editor opens.
  await settle();
  return { doc: view.state.doc, selection: view.state.selection, page: shown(view), cap: capture(doc) };
}

/**
 * Asserts nothing changed: the document, the selection, the page, and Yjs.
 * @param subject - The editor.
 * @param before - How it stood.
 */
function expectUnchanged({ view, doc }: Subject, before: Before): void {
  expect(view.state.doc.eq(before.doc)).toBe(true);
  expect(view.state.selection.toJSON()).toEqual(before.selection.toJSON());
  expect(shown(view)).toBe(before.page);
  expect(before.cap.shape()).toBe('∅');
  expectUntouched(doc, before.cap);
}

/**
 * Presses the key an input method ended with, as Safari sends it: after the
 * composition's end, and still the input method's.
 * @param view - The view.
 * @param key - Which key.
 */
function endingKey(view: EditorView, key: string): void {
  view.dom.dispatchEvent(new KeyboardEvent('keydown', { key, keyCode: 229, bubbles: true, cancelable: true }));
}

/**
 * A co-editor writes at the head of a line.
 * @param editor - The editor's case.
 * @param doc - The document.
 * @param word - A word the line holds.
 * @param typed - What they write.
 */
function peerTypes(editor: EditorCase, doc: Y.Doc, word: string, typed: string): void {
  remoteChange(doc, (peer) => {
    const texts: Y.XmlText[] = [];
    const walk = (at: Y.XmlFragment | Y.XmlElement): void => {
      at.toArray().forEach((child) => {
        if (child instanceof Y.XmlText) texts.push(child);
        else if (child instanceof Y.XmlElement) walk(child);
      });
    };
    walk(editor.fragment(peer));
    texts.find((text) => text.toString().includes(word))!.insert(0, typed);
  });
}

beforeEach(() => {
  changeLocale('en');
  clearToasts();
});

afterEach(() => {
  resetHarness();
});

describe('while the Space takes no more (G-32)', () => {
  const OVER = [['a caret', 'hello', 5, 'hello', 5], ['a word', 'hello', 0, 'hello', 5], ['most of a line', 'hello', 1, 'world', 4], ['two lines', 'hello', 2, 'second', 3]] as const;

  it.each(EDITORS.flatMap((editor) => OVER.flatMap(([what, first, start, last, end]) => (['cancel', 'commit'] as const)
    .map((how) => ({ editor, what, first, start, last, end, how })))))('$editor.label, one over $what changes nothing through $how, told once', async ({ editor, first, start, last, end, how }) => {
    const subject = editor.open(['hello world', 'second']);
    const { view } = subject;
    enterState(editor.name, 'F');
    select(view, posOf(view.state.doc, first, start), posOf(view.state.doc, last, end));
    const before = await begin(subject);
    const composition = compose(view);
    for (const typed of ['n', 'ni']) {
      await composition.step(typed);
      expectUnchanged(subject, before);
    }
    if (how === 'commit') await composition.commit('你');
    else await composition.cancel();
    expectUnchanged(subject, before);
    expect(view.dom.querySelector('[data-composition-spot]')).toBeNull();
    expectWarnings(COPY.T_ADD);
  });

  it.each([['O', [COPY.T_OVER]], ['Z', []]] as const)('in %s it is refused with its own word, or none', async (code, told) => {
    for (const editor of EDITORS) {
      clearToasts();
      const subject = editor.open(['hello world']);
      enterState(editor.name, code);
      select(subject.view, posOf(subject.view.state.doc, 'hello'), posOf(subject.view.state.doc, 'hello', 5));
      const before = await begin(subject);
      await compose(subject.view).commit('你');
      expectUnchanged(subject, before);
      expectWarnings(...told);
      resetHarness();
    }
  });

  it.each(EDITORS)('$label, a co-editor\'s words show at once and the composition goes on in its place', async (editor) => {
    const subject = editor.open(['hello world', 'second']);
    const { view, doc } = subject;
    enterState(editor.name, 'F');
    select(view, posOf(view.state.doc, 'hello', 1), posOf(view.state.doc, 'world', 4));
    const before = await begin(subject);
    const composition = compose(view);
    await composition.step('n');
    peerTypes(editor, doc, 'second', 'PEER ');
    await settle();
    expect(shown(view)).toBe('hello worldPEER second');
    await composition.step('ni');
    peerTypes(editor, doc, 'hello', 'PEER ');
    await settle();
    await composition.commit('你');
    expect(shown(view)).toBe('PEER hello worldPEER second');
    expect(view.state.doc.textContent).toBe('PEER hello worldPEER second');
    expect(view.state.doc.textBetween(view.state.selection.from, view.state.selection.to)).toBe('ello worl');
    expect(before.cap.shape()).toBe('∅');
    expectWarnings(COPY.T_ADD);
  });

  it.each(EDITORS.flatMap((editor) => (['Backspace', 'Enter'] as const).map((key) => ({ editor, key }))))('$editor.label, the $key Safari ends it with does nothing, and the next one acts', async ({ editor, key }) => {
    const subject = editor.open(['hello world', 'second']);
    const { view } = subject;
    enterState(editor.name, 'F');
    select(view, posOf(view.state.doc, 'hello'), posOf(view.state.doc, 'hello', 5));
    const before = await begin(subject);
    const composition = compose(view);
    await composition.step('n');
    if (key === 'Backspace') await composition.cancel();
    else await composition.commit('你');
    endingKey(view, key);
    await flush();
    expectUnchanged(subject, before);
    expectWarnings(COPY.T_ADD);
    press(view, 'Backspace');
    await flush();
    expect(view.state.doc.textContent).toBe(' worldsecond');
  });

  it.each(EDITORS)('$label, what was selected goes with the next Backspace', async (editor) => {
    const subject = editor.open(['hello world']);
    const { view } = subject;
    enterState(editor.name, 'F');
    select(view, posOf(view.state.doc, 'hello'), posOf(view.state.doc, 'hello', 5));
    await begin(subject);
    await compose(view).cancel();
    press(view, 'Backspace');
    await flush();
    expect(view.state.doc.textContent).toBe(' world');
  });

  it.each(EDITORS)('$label, room made meanwhile is for the next one', async (editor) => {
    const subject = editor.open(['hello world']);
    const { view } = subject;
    enterState(editor.name, 'F');
    select(view, posOf(view.state.doc, 'hello'), posOf(view.state.doc, 'hello', 5));
    const before = await begin(subject);
    const composition = compose(view);
    await composition.step('n');
    enterState(editor.name, 'N');
    await composition.commit('你');
    expectUnchanged(subject, before);
    await compose(view).commit('你');
    expect(view.state.doc.textContent).toBe('你 world');
    expect(shown(view)).toBe('你 world');
    expectWarnings(COPY.T_ADD);
  });

  it.each(EDITORS)('$label, one the Space fills up under keeps what it wrote and is refused from there on, told once', async (editor) => {
    const subject = editor.open(['hello world']);
    const { view } = subject;
    enterState(editor.name, 'N');
    select(view, posOf(view.state.doc, 'hello', 5));
    await begin(subject);
    const composition = compose(view);
    await composition.step('n');
    expect(view.state.doc.textContent).toBe('hellon world');
    enterState(editor.name, 'F');
    await composition.step('ni');
    await composition.commit('你');
    expect(view.state.doc.textContent).toBe('hellon world');
    expect(shown(view)).toBe('hellon world');
    expectWarnings(COPY.T_ADD);
  });

  it.each(EDITORS.flatMap((editor) => ([
    ['Shift', { key: 'Shift', keyCode: 16 }],
    ['a key the input method reads', { key: 'Process', keyCode: 229 }],
    ['Enter inside it', { key: 'Enter', keyCode: 13, isComposing: true }],
  ] as const).map(([what, key]) => ({ editor, what, key }))))('$editor.label, it goes on through $what', async ({ editor, key }) => {
    const subject = editor.open(['hello world', 'second']);
    const { view } = subject;
    enterState(editor.name, 'F');
    select(view, posOf(view.state.doc, 'hello'), posOf(view.state.doc, 'hello', 5));
    const before = await begin(subject);
    const composition = compose(view);
    await composition.step('n');
    view.dom.dispatchEvent(new KeyboardEvent('keydown', { ...key, bubbles: true, cancelable: true }));
    expect(view.dom.querySelector('[data-composition-spot]')).not.toBeNull();
    await composition.commit('你');
    expectUnchanged(subject, before);
    expectWarnings(COPY.T_ADD);
  });

  it.each(EDITORS.flatMap((editor) => (['key', 'mouse press', 'composition'] as const).map((over) => ({ editor, over }))))('$editor.label, one whose end the browser never sends is over at the next $over', async ({ editor, over }) => {
    const subject = editor.open(['hello world', 'second']);
    const { view } = subject;
    enterState(editor.name, 'F');
    select(view, posOf(view.state.doc, 'hello'), posOf(view.state.doc, 'hello', 5));
    const before = await begin(subject);
    await compose(view).step('n');
    if (over === 'key') {
      press(view, 'Backspace');
      await flush();
      expect(view.state.doc.textContent).toBe(' worldsecond');
      return;
    }
    const other = view.dom.querySelectorAll('p')[1]!;
    if (over === 'mouse press') other.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, clientX: 1, clientY: 1 }));
    else await compose(view).cancel();
    expect(view.dom.querySelector('[data-composition-spot]')).toBeNull();
    // The press lands on the line it was made on only while that line stands.
    expect(view.dom.contains(other)).toBe(true);
    expectUnchanged(subject, before);
    if (over === 'composition') expectWarnings(COPY.T_ADD, COPY.T_ADD);
    else expectWarnings(COPY.T_ADD);
  });

  it.each(EDITORS)('$label, one in a field of its own is that field\'s', (editor) => {
    const { view } = editor.open(['hello world']);
    enterState(editor.name, 'F');
    const field = view.dom.appendChild(document.createElement('input'));
    field.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
    expectWarnings();
    expect(view.dom.querySelector('[data-composition-spot]')).toBeNull();
  });
});

describe('on a selected node of the document body (A5)', () => {
  const IMAGE: BlockInput = { type: 'image', props: { url: 'https://cdn.example/a.png', name: 'a' } };
  const DIVIDER: BlockInput = { type: 'divider' };
  const FORMULA: BlockInput = { type: 'mathBlock', props: { latex: 'x' } };

  /**
   * Opens a body with its one selected node.
   * @param blocks - The blocks.
   * @param type - The node to select.
   * @returns The body.
   */
  const openOn = (blocks: BlockInput[], type: string): ReturnType<typeof openBody> => {
    const body = openBody(blocks);
    const { state } = body.view;
    body.view.dispatch(state.tr.setSelection(NodeSelection.create(state.doc, nodesOf(state.doc, type)[0]!)));
    return body;
  };

  /**
   * The words of the body's paragraphs.
   * @param body - The body.
   * @returns One entry each.
   */
  const paragraphsOf = (body: ReturnType<typeof openBody>): string[] =>
    rows(body.view.state.doc).filter(([type]) => type === 'paragraph').map(([, text]) => text);

  const NODES = [
    ['a divider', [p('hello'), DIVIDER, p('end')], 'divider'],
    ['a picture', [p('hello'), IMAGE, p('end')], 'image'],
    ['a picture ahead of a divider', [p('hello'), IMAGE, DIVIDER, p('end')], 'image'],
    ['a formula', [p('hello'), FORMULA, p('end')], 'mathBlock'],
  ] as const;

  it.each(NODES.flatMap(([what, blocks, type]) => (['N', 'F'] as const).flatMap((code) => (['cancel', 'commit'] as const)
    .map((how) => ({ what, blocks, type, code, how })))))('$what in $code: it changes nothing through $how, and Backspace then takes the node', async ({ blocks, type, code, how }) => {
    const body = openOn([...blocks], type);
    enterState(DOCUMENT_NAME, code);
    const before = await begin(body);
    const composition = compose(body.view);
    await composition.step('n');
    expectUnchanged(body, before);
    if (how === 'commit') await composition.commit('你');
    else await composition.cancel();
    expectUnchanged(body, before);
    expectWarnings(...(code === 'F' ? [COPY.T_ADD] : []));

    press(body.view, 'Backspace');
    await flush();
    expect(nodesOf(body.view.state.doc, type)).toEqual([]);
    expect(paragraphsOf(body)).toEqual(['hello', 'end']);
  });

  it.each(NODES.flatMap(([what, blocks, type]) => (['Backspace', 'Enter'] as const).map((key) => ({ what, blocks, type, key }))))('$what: the $key Safari ends it with does nothing', async ({ blocks, type, key }) => {
    const body = openOn([...blocks], type);
    const before = await begin(body);
    await compose(body.view).commit(key === 'Enter' ? '你' : '');
    endingKey(body.view, key);
    await flush();
    expectUnchanged(body, before);
  });

  it('the first Enter after it opens a line below', async () => {
    const body = openOn([p('hello'), IMAGE, DIVIDER, p('end')], 'image');
    await begin(body);
    await compose(body.view).commit('你');
    press(body.view, 'Enter');
    await flush();
    expect(rows(body.view.state.doc).map(([type]) => type)).toEqual(['paragraph', 'image', 'paragraph', 'divider', 'paragraph']);
  });

  it('a co-editor\'s words show, and the node they delete leaves the body writable', async () => {
    const body = openOn([p('hello'), DIVIDER, p('end')], 'divider');
    await begin(body);
    const composition = compose(body.view);
    await composition.step('n');
    peerTypes(EDITORS[0]!, body.doc, 'end', '!');
    await settle();
    expect(shown(body.view)).toBe('hello!end');
    expect(body.view.state.selection).toBeInstanceOf(NodeSelection);
    remoteChange(body.doc, (peer) => { (documentBodyFragment(peer).get(0) as Y.XmlElement).delete(1, 1); });
    await settle();
    await composition.commit('你');
    expect(body.view.state.doc.textContent).toBe('hello!end');
    select(body.view, posOf(body.view.state.doc, 'end', 3));
    await compose(body.view).commit('你');
    expect(body.view.state.doc.textContent).toBe('hello!end你');
  });

  it('two back to back, as a Korean input method sends them, write nothing', async () => {
    const body = openOn([p('hello'), DIVIDER, p('end')], 'divider');
    const before = await begin(body);
    const first = compose(body.view);
    await first.step('한');
    compositionEvent(body.view, 'end', '한');
    await compose(body.view).commit('글');
    expectUnchanged(body, before);
  });

  it('one in text is written', async () => {
    const body = openBody([p('hello'), DIVIDER, p('end')]);
    select(body.view, posOf(body.view.state.doc, 'hello', 5));
    await begin(body);
    await compose(body.view).commit('你');
    expect(body.view.state.doc.textContent).toBe('hello你end');
  });
});
