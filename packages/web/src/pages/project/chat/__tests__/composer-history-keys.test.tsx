// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * When the arrows in the chat box walk through what was sent before
 * (inner#1568), and where the caret stands afterwards. jsdom has no layout, so
 * every line is one row here; wrapped lines are checked in the browser.
 */
import * as React from 'react';
import { describe, expect, it, vi } from 'vitest';

vi.mock('@web/lib/toast', () => ({ toast: { warning: vi.fn(), error: vi.fn(), success: vi.fn(), info: vi.fn() } }));

import type { Editor } from '@tiptap/core';
import { undo } from '@tiptap/pm/history';
import { TextSelection } from '@tiptap/pm/state';
import { act, screen, waitFor } from '@testing-library/react';

import { ChatComposer } from '@web/pages/project/chat/ChatComposer';
import { renderWithTooltips } from '@web/test-utils/render-with-tooltips';

type Browse = NonNullable<React.ComponentProps<typeof ChatComposer>['onBrowseSent']>;

/**
 * The editor behind the box.
 * @returns The editor.
 */
function box(): Editor {
  return (screen.getByTestId('chat-composer-box') as unknown as { editor: Editor }).editor;
}

/**
 * Presses a key in the box.
 * @param key - The key.
 * @param init - Modifiers and the like.
 * @returns True when the box took the key.
 */
function press(key: string, init: KeyboardEventInit = {}): boolean {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init });
  act(() => {
    box().view.dom.dispatchEvent(event);
  });
  return event.defaultPrevented;
}

/**
 * Puts the caret, or a selection, in the box.
 * @param from - Where it starts.
 * @param to - Where it ends.
 */
function select(from: number, to = from): void {
  act(() => {
    const { state, view } = box();
    view.dispatch(state.tr.setSelection(TextSelection.create(state.doc, from, to)));
  });
}

/**
 * Renders the box over a held draft, the arrows answered by `browse`.
 * @param draft - What it starts with.
 * @param next - What a taken press shows, or null for one not taken.
 * @returns The spy.
 */
function setup(draft: string, next: string | null = 'sent before'): ReturnType<typeof vi.fn> {
  const spy = vi.fn();
  /**
   * The box over its draft.
   * @returns The box.
   */
  function Held(): React.JSX.Element {
    const [words, setWords] = React.useState(draft);
    const browse: Browse = (direction, shown) => {
      spy(direction);
      if (next === null) return false;
      shown();
      setWords(next);
      return true;
    };
    return <ChatComposer conversationId='c-1' draft={words} onChange={setWords} onSubmit={vi.fn()} onAbort={vi.fn()} onBrowseSent={browse} />;
  }
  renderWithTooltips(<Held />);
  return spy;
}

describe('the arrows in the chat box', () => {
  it('ask for an older message on the first line only, a newer one on the last only', () => {
    const browse = setup('one\ntwo\nthree', null);
    select(7);
    press('ArrowUp');
    press('ArrowDown');
    expect(browse).not.toHaveBeenCalled();
    select(2);
    press('ArrowDown');
    expect(browse).not.toHaveBeenCalled();
    press('ArrowUp');
    select(12);
    press('ArrowUp');
    press('ArrowDown');
    expect(browse.mock.calls).toEqual([['older'], ['newer']]);
  });

  it('leave the key to the caret when there is nothing that way', () => {
    setup('one', null);
    expect(press('ArrowUp')).toBe(false);
  });

  it('put the caret at the start going older and at the end going newer, so the next press goes on', () => {
    const browse = setup('draft', 'line one\nline two');
    expect(press('ArrowUp')).toBe(true);
    expect(box().getText({ blockSeparator: '\n' })).toBe('line one\nline two');
    expect(box().state.selection.from).toBe(1);
    press('ArrowUp');
    expect(browse).toHaveBeenCalledTimes(2);
    select(box().state.doc.content.size - 1);
    press('ArrowDown');
    expect(box().state.selection.to).toBe(box().state.doc.content.size - 1);
  });

  it('leave nothing of the text before to undo into the message brought back', () => {
    setup('');
    act(() => {
      box().commands.insertContent('typed');
    });
    press('ArrowUp');
    act(() => {
      undo(box().state, box().view.dispatch);
    });
    expect(box().getText()).toBe('sent before');
  });

  it.each([
    ['Shift', { shiftKey: true }],
    ['Alt', { altKey: true }],
    ['Ctrl', { ctrlKey: true }],
    ['Meta', { metaKey: true }],
    ['an input method', { isComposing: true }],
    ['an input method in Safari', { keyCode: 229 }],
  ])('are left alone with %s', (_name, init) => {
    const browse = setup('one');
    press('ArrowUp', init);
    press('ArrowDown', init);
    expect(browse).not.toHaveBeenCalled();
  });

  it('are left alone over a selection', () => {
    const browse = setup('one');
    select(1, 3);
    press('ArrowUp');
    expect(browse).not.toHaveBeenCalled();
  });

  it('are left alone while the @ list is on screen, with or without anything to pick', async () => {
    const browse = setup('');
    act(() => {
      box().view.dispatch(box().state.tr.insertText('@'));
    });
    await waitFor(() => expect(screen.getByTestId('reference-mention-empty')).toBeInTheDocument());
    press('ArrowUp');
    press('ArrowDown');
    expect(browse).not.toHaveBeenCalled();
  });
});
