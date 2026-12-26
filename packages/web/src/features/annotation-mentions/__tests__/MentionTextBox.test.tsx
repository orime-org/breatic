// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * inner#2342: the annotation write box. Typing @ lists the Project's members, typing on filters them by name,
 * picking one puts a mention in; the box's value is its text with each mention written as `[@name](mention:id)`.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, render, waitFor } from '@testing-library/react';
import type { Editor } from '@tiptap/core';
import * as React from 'react';

import { mentionMarkdown, setLocale } from '@breatic/shared';
import { MentionTextBox } from '@web/features/annotation-mentions/MentionTextBox';
import { MentionRosterProvider, MentionText } from '@web/features/annotation-mentions/mention-names';
import type { MentionMember } from '@web/features/annotation-mentions/MentionTextBox';
import { useCurrentUserStore } from '@web/stores/current-user';
import { ownDirection } from '@web/test-utils/own-direction';
import { CASE_NAMES, CASE_SEARCHES } from '@web/test-utils/case-search';
import { expectCutAtItsEnd, sidesTurnedByWords } from '@web/test-utils/__tests__/own-direction-layout';

const LI = '11111111-1111-4111-8111-111111111111';
const LX = '22222222-2222-4222-8222-222222222222';
const CHEN = '33333333-3333-4333-8333-333333333333';

const MEMBERS: MentionMember[] = [
  { id: LI, name: 'Li Yiming', avatarUrl: null, handle: 'liyiming' },
  { id: LX, name: 'Li Xiaohe', avatarUrl: null, handle: 'lixh' },
  { id: CHEN, name: 'Chen Mo', avatarUrl: null, handle: 'chenmo' },
];

afterEach(() => {
  document.body.innerHTML = '';
  useCurrentUserStore.setState({ user: null });
});

/**
 * Renders a box and returns its editor and the spies on it.
 * @param value - Its starting value.
 * @param members - Who it can mention.
 * @returns The editor and the spies.
 */
async function mount(value = '', members = MEMBERS): Promise<{ editor: Editor; onChange: ReturnType<typeof vi.fn>; onSubmit: ReturnType<typeof vi.fn> }> {
  const onChange = vi.fn();
  const onSubmit = vi.fn();
  /**
   * Holds the value the way a write box does.
   * @returns The box.
   */
  function Host(): React.JSX.Element {
    const [v, setV] = React.useState(value);
    return <MentionRosterProvider members={members}><MentionTextBox value={v} onChange={(next) => { setV(next); onChange(next); }} onSubmit={onSubmit} placeholder='Write' /></MentionRosterProvider>;
  }
  render(<Host />);
  const editor = await waitFor(() => {
    const dom = document.querySelector('.ProseMirror') as (HTMLElement & { editor?: Editor }) | null;
    if (!dom?.editor) throw new Error('editor not mounted');
    return dom.editor;
  });
  return { editor, onChange, onSubmit };
}

/**
 * Types text the way a keystroke does.
 * @param e - The editor.
 * @param text - What to type.
 */
function type(e: Editor, text: string): void {
  act(() => {
    e.view.dispatch(e.state.tr.insertText(text));
  });
}

/**
 * Presses a key in the editor.
 * @param e - The editor.
 * @param key - The key.
 * @param shiftKey - Whether Shift is held.
 */
function press(e: Editor, key: string, shiftKey = false): void {
  act(() => {
    e.view.dom.dispatchEvent(new KeyboardEvent('keydown', { key, shiftKey, bubbles: true, cancelable: true }));
  });
}

/**
 * The names the open list shows.
 * @returns The names, in order.
 */
function listed(): string[] {
  return [...document.querySelectorAll('[data-testid^="reference-mention-option-"]')].map((row) => row.querySelector('[data-mention-name]')?.textContent ?? '');
}

describe('MentionTextBox', () => {
  it('lists every member when @ is typed, and filters by name', async () => {
    const { editor } = await mount();
    type(editor, '@');
    await waitFor(() => expect(listed()).toEqual(['Li Yiming', 'Li Xiaohe', 'Chen Mo']));
    type(editor, 'li');
    await waitFor(() => expect(listed()).toEqual(['Li Yiming', 'Li Xiaohe']));
    type(editor, 'x');
    await waitFor(() => expect(listed()).toEqual(['Li Xiaohe']));
  });

  it.each(CASE_SEARCHES)('ignores case as the interface language %s does: typing %s', async (locale, typed, found) => {
    setLocale(locale);
    const { editor } = await mount('', CASE_NAMES.map((name, i) => ({ id: `${i}${LI.slice(1)}`, name, avatarUrl: null, handle: `m${i}` })));
    type(editor, '@');
    await waitFor(() => expect(listed()).toEqual(CASE_NAMES));
    type(editor, typed);
    await waitFor(() => expect(listed()).toEqual(found));
  });

  it('shows each member\'s @handle beside their name, so two of the same name can be told apart (inner#2342 visual 3)', async () => {
    const { editor } = await mount();
    type(editor, '@');
    await waitFor(() => expect(listed()).toHaveLength(3));
    const handles = [...document.querySelectorAll('[data-mention-handle]')].map((h) => h.textContent);
    expect(handles).toEqual(['@liyiming', '@lixh', '@chenmo']);
    // A long name keeps the room: the handle gives way first and both end in an ellipsis.
    const handle = document.querySelector('[data-mention-handle]')!;
    expect(handle.className).toContain('truncate');
    expect(handle.className).not.toContain('shrink-0');
  });

  it('draws each member\'s avatar as their studio avatar (inner#2342 visual 2)', async () => {
    const { editor } = await mount();
    type(editor, '@');
    await waitFor(() => expect(listed()).toHaveLength(3));
    expect(document.querySelectorAll('[data-testid^="reference-mention-option-"] [data-testid="mention-member-avatar"]')).toHaveLength(3);
  });

  it('lists the writer last, still pickable (inner#2342 visual 7)', async () => {
    useCurrentUserStore.setState({ user: { id: LI, name: 'Li Yiming' } as never });
    const { editor } = await mount();
    type(editor, '@');
    await waitFor(() => expect(listed()).toEqual(['Li Xiaohe', 'Chen Mo', 'Li Yiming']));
  });

  it('shows no list once what follows the @ matches no member, as the shared @ list does', async () => {
    const { editor, onSubmit } = await mount();
    type(editor, '@li');
    await waitFor(() => expect(listed()).toHaveLength(2));
    type(editor, 'zz');
    await waitFor(() => expect(listed()).toEqual([]));
    press(editor, 'Enter');
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });

  it('closes the list on Escape and keeps what was typed, leaving the next Escape to the box', async () => {
    const onEscape = vi.fn(() => true);
    const onChange = vi.fn();
    render(<MentionRosterProvider members={MEMBERS}><MentionTextBox value='' onChange={onChange} onSubmit={vi.fn()} onEscape={onEscape} placeholder='Write' /></MentionRosterProvider>);
    const editor = await waitFor(() => {
      const dom = document.querySelector('.ProseMirror') as (HTMLElement & { editor?: Editor }) | null;
      if (!dom?.editor) throw new Error('editor not mounted');
      return dom.editor;
    });
    type(editor, 'also @li');
    await waitFor(() => expect(listed()).toHaveLength(2));
    press(editor, 'Escape');
    await waitFor(() => expect(listed()).toEqual([]));
    expect(onEscape).not.toHaveBeenCalled();
    expect(editor.state.doc.textContent).toBe('also @li');
    press(editor, 'Escape');
    expect(onEscape).toHaveBeenCalledTimes(1);
  });

  it('keeps the focus in the box when its no-members line is pressed (inner#2342)', async () => {
    render(<MentionRosterProvider members={[]}><MentionTextBox value='' onChange={vi.fn()} onSubmit={vi.fn()} placeholder='Write' /></MentionRosterProvider>);
    const editor = await waitFor(() => {
      const dom = document.querySelector('.ProseMirror') as (HTMLElement & { editor?: Editor }) | null;
      if (!dom?.editor) throw new Error('editor not mounted');
      return dom.editor;
    });
    type(editor, '@');
    const line = await waitFor(() => {
      const found = document.querySelector('[data-testid="reference-mention-empty"]');
      if (!found) throw new Error('no-members line not shown');
      return found;
    });
    const press = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
    line.dispatchEvent(press);
    expect(press.defaultPrevented).toBe(true);
  });

  it('puts the picked member in as a mention and reports it in the value', async () => {
    const { editor, onChange, onSubmit } = await mount();
    type(editor, 'ask @li');
    await waitFor(() => expect(listed()).toHaveLength(2));
    press(editor, 'Enter');
    await waitFor(() => expect(onChange).toHaveBeenLastCalledWith(expect.stringContaining(`ask ${mentionMarkdown(LI, 'Li Yiming')}`)));
    expect(onSubmit).not.toHaveBeenCalled();
    expect(document.querySelector('[data-annotation-mention]')?.textContent).toBe('@Li Yiming');
  });

  it('sends on Enter once the list is closed, and makes a new line on Shift+Enter', async () => {
    const { editor, onChange, onSubmit } = await mount('first');
    act(() => {
      editor.commands.focus('end');
    });
    press(editor, 'Enter', true);
    type(editor, 'second');
    await waitFor(() => expect(onChange).toHaveBeenLastCalledWith('first\nsecond'));
    expect(onSubmit).not.toHaveBeenCalled();
    press(editor, 'Enter');
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });

  it('removes a whole mention with one Backspace', async () => {
    const { editor, onChange } = await mount(`hi ${mentionMarkdown(CHEN, 'Chen Mo')}`);
    act(() => {
      editor.commands.focus('end');
    });
    press(editor, 'Backspace');
    await waitFor(() => expect(onChange).toHaveBeenLastCalledWith('hi '));
  });

  it('shows a mention by the member\'s current name, and by the name written when they have left', async () => {
    await mount(`${mentionMarkdown(LI, 'Old Name')} ${mentionMarkdown('44444444-4444-4444-8444-444444444444', 'Gone')}`);
    const shown = [...document.querySelectorAll('[data-annotation-mention]')].map((chip) => chip.textContent);
    expect(shown).toEqual(['@Li Yiming', '@Gone']);
  });

  it('keeps as much of a long paste as the cap holds, as the plain box did', async () => {
    const onChange = vi.fn();
    render(<MentionRosterProvider members={MEMBERS}><MentionTextBox value='ab' onChange={onChange} onSubmit={vi.fn()} placeholder='Write' maxLength={5} /></MentionRosterProvider>);
    const editor = await waitFor(() => {
      const dom = document.querySelector('.ProseMirror') as (HTMLElement & { editor?: Editor }) | null;
      if (!dom?.editor) throw new Error('editor not mounted');
      return dom.editor;
    });
    act(() => {
      editor.commands.focus('end');
      editor.view.pasteText('cdefgh');
    });
    expect(onChange).toHaveBeenLastCalledWith('abcde');
  });

  it('keeps its editor while hidden and takes it down once the box leaves the page', async () => {
    /**
     * Shows the box, hidden or not, the way a Space switch does.
     * @param root0 - The props.
     * @param root0.mode - Whether the box is on screen.
     * @returns The box.
     */
    function Host({ mode }: { mode: 'visible' | 'hidden' }): React.JSX.Element {
      return (
        <React.Activity mode={mode}>
          <MentionRosterProvider members={MEMBERS}><MentionTextBox value='kept' onChange={vi.fn()} onSubmit={vi.fn()} placeholder='Write' /></MentionRosterProvider>
        </React.Activity>
      );
    }
    const view = render(<Host mode='visible' />);
    const editor = await waitFor(() => {
      const dom = document.querySelector('.ProseMirror') as (HTMLElement & { editor?: Editor }) | null;
      if (!dom?.editor) throw new Error('editor not mounted');
      return dom.editor;
    });
    view.rerender(<Host mode='hidden' />);
    await act(() => new Promise((done) => setTimeout(done, 10)));
    expect(editor.isDestroyed).toBe(false);
    view.rerender(<Host mode='visible' />);
    expect(mentionBoxTextOf(editor)).toBe('kept');
    view.unmount();
    await act(() => new Promise((done) => setTimeout(done, 10)));
    expect(editor.isDestroyed).toBe(true);
  });
});

/**
 * The box's words, read off its editor.
 * @param editor - The editor.
 * @returns The words.
 */
function mentionBoxTextOf(editor: Editor): string {
  return editor.state.doc.textContent;
}

describe('MentionTextBox — its placeholder', () => {
  it('reads in the new language at once when the user changes it', () => {
    const box = (placeholder: string): React.JSX.Element => <MentionRosterProvider members={[]}><MentionTextBox value='' onChange={vi.fn()} onSubmit={vi.fn()} placeholder={placeholder} /></MentionRosterProvider>;
    const { container, rerender } = render(box('Reply'));
    const shown = (): string | null => container.querySelector('[data-placeholder]')!.getAttribute('data-placeholder');
    expect(shown()).toBe('Reply');
    rerender(box('Antworten'));
    expect(shown()).toBe('Antworten');
  });
});

describe('MentionTextBox — the direction of its words (inner#2466)', () => {
  it('follows each paragraph, and hands on the words alone', async () => {
    const { editor, onChange } = await mount('راجع الإضاءة');
    act(() => { editor.commands.setTextSelection(editor.state.doc.content.size); });
    press(editor, 'Enter', true);
    type(editor, 'and the sound');
    for (const line of ['راجع الإضاءة', 'and the sound']) expect(ownDirection(editor.view.dom, line)).toEqual({ dir: 'auto', from: line });
    expect(onChange).toHaveBeenLastCalledWith('راجع الإضاءة\nand the sound');
  });
});

// On an Arabic line a bare `@` before a Latin name lands behind it: `liyiming@`.
describe('MentionTextBox — the @ of a member (inner#2466)', () => {
  /**
   * What a part of the page writes left to right.
   * @param part - Where to look, itself included.
   * @returns The text of each left-to-right element.
   */
  const leftToRight = (part: Element): (string | null)[] =>
    [part, ...part.querySelectorAll('*')].filter((one) => one.getAttribute('dir') === 'ltr').map((one) => one.textContent);

  it('stands before the handle in the member list', async () => {
    const { editor } = await mount();
    type(editor, '@');
    await waitFor(() => expect(listed()).toHaveLength(3));
    expect([...document.querySelectorAll('[data-mention-handle]')].map(leftToRight)).toEqual([['@liyiming'], ['@lixh'], ['@chenmo']]);
  });

  it('cuts a long handle at its end, the space before it staying on the row\'s side', async () => {
    const { editor } = await mount();
    type(editor, '@');
    await waitFor(() => expect(listed()).toHaveLength(3));
    for (const { handle } of MEMBERS) {
      const words = [...document.querySelectorAll('[data-mention-handle]')].find((one) => one.textContent === `@${handle!}`)!;
      expectCutAtItsEnd(words);
      expect.soft(words.closest('.truncate')).toHaveAttribute('dir', 'ltr');
      expect.soft(sidesTurnedByWords(words)).toEqual([]);
    }
  });

  it('stands before the name on a mention, in the box and in the words shown', async () => {
    await mount(mentionMarkdown(LI, 'Li Yiming'));
    render(<MentionText text={mentionMarkdown('44444444-4444-4444-8444-444444444444', 'ليلى')} />);
    // A display name may be Arabic: the `@` stands before the name's own first letter.
    const chips = [...document.querySelectorAll('[data-annotation-mention] [dir="auto"]')];
    expect(chips.map((one) => one.textContent)).toEqual(['@Li Yiming', '@ليلى']);
  });
});
