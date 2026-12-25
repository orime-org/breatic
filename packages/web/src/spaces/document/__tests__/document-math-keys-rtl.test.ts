// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * inner#2466: the left and right arrows at an inline formula follow the
 * direction of the line it stands in, not the page's. The formula's source is
 * LaTeX, which reads left to right in every line.
 */

import { afterEach, describe, expect, it } from 'vitest';
import { fireEvent } from '@testing-library/react';

import { runsRightToLeft } from '@web/lib/reading-direction';
import { open, select, unmountAll, type Editor } from '@web/spaces/document/__tests__/paste-harness';
import { ARABIC, layOutRightToLeft, textRuns } from '@web/spaces/document/__tests__/rtl-fixtures';

afterEach(unmountAll);

/** A line of Arabic with an inline formula between two words. */
const ARABIC_LINE = [{ type: 'paragraph', content: [`${ARABIC.a1} `, { type: 'math', props: { source: 'xy' } }, ` ${ARABIC.b1}`] }];

/** The same in English. */
const ENGLISH_LINE = [{ type: 'paragraph', content: ['one ', { type: 'math', props: { source: 'xy' } }, ' two'] }];

/** A line and the page it is on. */
const PLACES = {
  'an Arabic line on an English page': (): Editor => {
    textRuns('rtl');
    return open(ARABIC_LINE).editor;
  },
  'an Arabic line on an Arabic page': (): Editor => {
    layOutRightToLeft();
    textRuns('rtl');
    return open(ARABIC_LINE).editor;
  },
  'an English line on an Arabic page': (): Editor => {
    layOutRightToLeft();
    textRuns('ltr');
    return open(ENGLISH_LINE).editor;
  },
} as const;

/**
 * Where the formula starts.
 * @param editor - The editor.
 * @returns Its position.
 */
function formula(editor: Editor): number {
  let at = -1;
  editor.prosemirrorView!.state.doc.descendants((node, pos) => {
    if (node.type.name === 'math') at = pos;
    return at < 0;
  });
  return at;
}

/**
 * Presses a key through the body's key handlers.
 * @param editor - The editor.
 * @param key - The key.
 * @returns Whether a handler took it.
 */
function press(editor: Editor, key: string): boolean {
  const view = editor.prosemirrorView!;
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
  return view.someProp('handleKeyDown', (handler) => handler(view, event)) ?? false;
}

/**
 * The open box's text field, once it is there.
 * @returns It.
 */
async function field(): Promise<HTMLTextAreaElement> {
  await expect.poll(() => document.querySelector('[data-formula-box] textarea')).not.toBeNull();
  return document.querySelector<HTMLTextAreaElement>('[data-formula-box] textarea')!;
}

describe('an arrow beside an inline formula', () => {
  it.each([
    ['an Arabic line on an English page', 'ArrowRight', 'after', 2],
    ['an Arabic line on an English page', 'ArrowLeft', 'before', 0],
    ['an Arabic line on an Arabic page', 'ArrowRight', 'after', 2],
    ['an Arabic line on an Arabic page', 'ArrowLeft', 'before', 0],
    ['an English line on an Arabic page', 'ArrowLeft', 'after', 2],
    ['an English line on an Arabic page', 'ArrowRight', 'before', 0],
  ] as const)('in %s, %s with the caret %s it opens it, the caret at offset %i of the source', async (place, key, side, offset) => {
    const editor = PLACES[place]();
    select(editor, formula(editor) + (side === 'after' ? 1 : 0));

    expect(press(editor, key)).toBe(true);

    expect((await field()).selectionStart).toBe(offset);
  });

  it.each([
    ['an Arabic line on an English page', 'ArrowLeft', 'after'],
    ['an Arabic line on an English page', 'ArrowRight', 'before'],
    ['an English line on an Arabic page', 'ArrowRight', 'after'],
    ['an English line on an Arabic page', 'ArrowLeft', 'before'],
  ] as const)('in %s, %s with the caret %s it points away from it and is the browser’s', (place, key, side) => {
    const editor = PLACES[place]();
    select(editor, formula(editor) + (side === 'after' ? 1 : 0));

    expect(press(editor, key)).toBe(false);
    expect(document.querySelector('[data-formula-box]')).toBeNull();
  });
});

describe('an arrow out of the source of an inline formula', () => {
  /**
   * Opens the formula's box with the caret at an end of its source.
   * @param end - Which end.
   * @returns The field.
   */
  async function editing(end: 'start' | 'end'): Promise<HTMLTextAreaElement> {
    await expect.poll(() => document.querySelector('.katex')).not.toBeNull();
    fireEvent.mouseDown(document.querySelector('.katex')!);
    const source = await field();
    const at = end === 'start' ? 0 : source.value.length;
    source.setSelectionRange(at, at);
    return source;
  }

  it.each([
    ['an Arabic line on an English page', 'ArrowLeft', 'start', 'after'],
    ['an Arabic line on an English page', 'ArrowRight', 'end', 'before'],
    ['an Arabic line on an Arabic page', 'ArrowLeft', 'start', 'after'],
    ['an Arabic line on an Arabic page', 'ArrowRight', 'end', 'before'],
    ['an English line on an Arabic page', 'ArrowLeft', 'start', 'before'],
    ['an English line on an Arabic page', 'ArrowRight', 'end', 'after'],
  ] as const)('in %s, %s at the %s of the source leaves the caret %s the formula in the text', async (place, key, end, side) => {
    const editor = PLACES[place]();
    const source = await editing(end);

    fireEvent.keyDown(source, { key });

    expect(document.querySelector('[data-formula-box]')).toBeNull();
    expect(editor.prosemirrorView!.state.selection.from).toBe(formula(editor) + (side === 'after' ? 1 : 0));
  });

  it('is typed left to right on an Arabic page, which those two keys count on', async () => {
    PLACES['an Arabic line on an Arabic page']();
    const source = await editing('end');

    expect(source.closest('[dir]')?.getAttribute('dir')).toBe('ltr');
    expect(runsRightToLeft(source)).toBe(false);
  });
});
