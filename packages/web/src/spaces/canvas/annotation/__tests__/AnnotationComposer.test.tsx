// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { describe, expect, it, vi, beforeEach } from 'vitest';
import { act, render, screen, fireEvent, waitFor } from '@testing-library/react';

import { AnnotationComposer } from '@web/spaces/canvas/annotation/AnnotationComposer';
import { CanvasContext, type CanvasContextValue } from '@web/spaces/canvas/canvas-context';

import { NOTE_BOX_MAX_HEIGHT } from '@web/spaces/canvas/annotation/caps';
import { fillMentionBox, mentionBoxEditor, mentionBoxText } from '@web/test-utils/mention-box';

/** A canvas on Space `s1`, the outlet these cases put on the page. */
const CANVAS: CanvasContextValue = {
  projectId: 'p',
  spaceId: 's1',
  readOnly: false,
  myRole: 'owner',
  caretProvider: null,
};

const onCommit = vi.fn((_content: string): boolean => true);
const onClose = vi.fn();

/**
 * Mount the box that opens where somebody clicked.
 * @returns The write box's editable element, which it focuses.
 */
function open(): HTMLElement {
  render(<AnnotationComposer onCommit={onCommit} onClose={onClose} />);
  return screen.getByTestId('annotation-composer-input');
}

describe('the box that opens at the drop point', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('hands the words over on Enter and closes', async () => {
    const box = open();
    fillMentionBox(box, 'a cooler shot here');
    fireEvent.keyDown(box, { key: 'Enter' });
    expect(onCommit).toHaveBeenCalledWith('a cooler shot here');
    // The note is written by collab (inner#2291), so the box closes once the write has answered.
    await waitFor(() => expect(onClose).toHaveBeenCalled());
  });

  it('keeps the box and its words when the Space has no room for the note', async () => {
    onCommit.mockReturnValueOnce(false);
    const box = open();
    fillMentionBox(box, 'a cooler shot here');
    fireEvent.keyDown(box, { key: 'Enter' });
    expect(onCommit).toHaveBeenCalledWith('a cooler shot here');
    // Past the point where an answer that it was written would have closed it.
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(onClose).not.toHaveBeenCalled();
    expect(mentionBoxText(screen.getByTestId('annotation-composer-input'))).toBe('a cooler shot here');
  });

  it('keeps the Enter that confirms an IME candidate to itself', () => {
    const box = open();
    fillMentionBox(box, '镜头');
    fireEvent.keyDown(box, { key: 'Enter', isComposing: true });
    expect(onCommit).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });

  it('takes Shift+Enter as a line, not as a submit', () => {
    const box = open();
    fillMentionBox(box, 'first line');
    fireEvent.keyDown(box, { key: 'Enter', shiftKey: true });
    expect(onCommit).not.toHaveBeenCalled();
  });

  it('writes nothing for a body that is only whitespace', () => {
    // Yjs never holds a note with a blank body (§6.3), so a blank Enter is
    // not a note — the box stays up and the caret stays where it was.
    const box = open();
    fillMentionBox(box, '   ');
    fireEvent.keyDown(box, { key: 'Enter' });
    expect(onCommit).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });

  it('throws the words away on Escape', () => {
    const box = open();
    fillMentionBox(box, 'never mind');
    fireEvent.keyDown(box, { key: 'Escape' });
    expect(onCommit).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalled();
  });

  it('stays open when Escape only dismisses an IME candidate window', () => {
    const box = open();
    fillMentionBox(box, '镜头');
    fireEvent.keyDown(box, { key: 'Escape', isComposing: true });
    expect(onClose).not.toHaveBeenCalled();
    expect(mentionBoxText(box)).toBe('镜头');
  });

  it('leaves the keystroke to the IME that reports owning it', () => {
    // A keystroke flagged as composing only comes between compositionstart
    // and compositionend (UI Events), and while the editor is composing it
    // hands no key to its key handlers.
    const box = open();
    fillMentionBox(box, '镜头');
    fireEvent.compositionStart(box);
    fireEvent.keyDown(box, { key: 'Enter', isComposing: true });
    expect(onCommit).not.toHaveBeenCalled();
    fireEvent.keyDown(box, { key: 'Escape', isComposing: true });
    expect(onClose).not.toHaveBeenCalled();
    expect(mentionBoxText(box)).toBe('镜头');
  });

  it('throws them away on blur too — nothing here existed yet', async () => {
    const box = open();
    fillMentionBox(box, 'half a thought');
    fireEvent.focusOut(box);
    await Promise.resolve();
    expect(onCommit).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalled();
  });

  it('keeps them when the blur comes from its Space being hidden', async () => {
    // Switching Space hides this one, which takes focus out of the box; the
    // words are waiting for the user when they come back (inner#1235 A14).
    const outlet = document.body.appendChild(document.createElement('div'));
    outlet.setAttribute('data-space-outlet', 's1');
    render(
      <CanvasContext.Provider value={CANVAS}>
        <AnnotationComposer onCommit={onCommit} onClose={onClose} />
      </CanvasContext.Provider>,
      { container: outlet.appendChild(document.createElement('div')) },
    );
    const box = screen.getByTestId('annotation-composer-input');
    fillMentionBox(box, 'half a thought');

    fireEvent.focusOut(box);
    outlet.style.setProperty('display', 'none', 'important');
    await Promise.resolve();

    expect(onClose).not.toHaveBeenCalled();
    expect(mentionBoxText(box)).toBe('half a thought');
  });

  it('keeps them when the whole window loses focus', () => {
    // Leaving the browser is not "I am done here". The box discards on blur
    // because a press elsewhere is the only ending it has, and A2 names the
    // two ways out as Escape and clicking elsewhere — switching to another
    // application is neither, and what is in this box exists nowhere else, so
    // there is nothing to undo. `relatedTarget` cannot tell a window switch
    // from a click on something unfocusable, so the question is whether the
    // document still has focus at all. Same criterion the text node's editor
    // asks (`TextNodeEditor.tsx`).
    const box = open();
    fillMentionBox(box, 'half a thought');
    const hasFocus = vi.spyOn(document, 'hasFocus').mockReturnValue(false);

    fireEvent.focusOut(box);

    expect(onClose).not.toHaveBeenCalled();
    expect(mentionBoxText(box)).toBe('half a thought');
    hasFocus.mockRestore();
  });

  it('keeps them when the blur is an IME candidate window opening', async () => {
    // §6.2's one criterion covers every way out of this box, and a blur is
    // the way out that carries no answer of its own — a keystroke says
    // `isComposing`, a focus loss says nothing. Some engines take focus to
    // the candidate window mid-composition, and taking that as "the person
    // is done" would drop what they are in the middle of typing.
    const box = open();
    fireEvent.compositionStart(box);
    fillMentionBox(box, '镜头');
    fireEvent.focusOut(box);
    expect(onClose).not.toHaveBeenCalled();
    expect(mentionBoxText(box)).toBe('镜头');
    // And once the IME hands the words back, the box is ordinary again.
    fireEvent.compositionEnd(box);
    fireEvent.focusOut(box);
    await Promise.resolve();
    expect(onClose).toHaveBeenCalled();
    expect(onCommit).not.toHaveBeenCalled();
  });

  it('keeps the draft when the press lands on the box own padding', () => {
    // The shell is 8px of padding and a border around the editor, and a
    // press on any of it moves focus to <body>, which used to blur the box
    // and throw the words away. Repositioning the caret by clicking near the
    // text is the ordinary way to miss by 4px.
    const box = open();
    fillMentionBox(box, 'make this slower');
    const shell = screen.getByTestId('annotation-composer');
    const press = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
    shell.dispatchEvent(press);
    expect(press.defaultPrevented).toBe(true);
    expect(onClose).not.toHaveBeenCalled();
  });

  it('lets the press through when it lands on the box itself', () => {
    // The editor is the one thing in here allowed to take focus.
    const box = open();
    const press = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
    box.dispatchEvent(press);
    expect(press.defaultPrevented).toBe(false);
  });

  it('puts the caret in the box without being asked', async () => {
    // Somebody pressed the tool and then clicked a spot. Typing is the next
    // thing they mean to do. The editor takes focus on the next frame.
    const box = open();
    await waitFor(() => expect(box).toHaveFocus());
  });

  it('never scrolls itself -- the panel around it does', () => {
    // A box left to scroll itself draws the browser's scrollbar, which
    // is a different shape in every engine, and every visible scroller in
    // this app belongs to `ScrollArea`
    // (packages/web/AGENTS.md#every-scroller-is-a-scrollarea). Measured on
    // a real board before this: all three of the note's boxes scrolled
    // themselves, against the chat composer next door, which does not.
    const box = open();
    const viewport = screen
      .getByTestId('annotation-composer-scroller')
      .querySelector('[data-radix-scroll-area-viewport]');
    expect(viewport).not.toBeNull();
    // The cap belongs on the element that scrolls, not on the Root, which
    // clips instead.
    expect(viewport?.className).toContain(NOTE_BOX_MAX_HEIGHT);
    expect(
      viewport?.querySelector('[data-testid="annotation-composer-input"]'),
    ).not.toBeNull();
    // Always as tall as what is written, so there is nothing for it to
    // scroll past: the editor grows with its words, and nothing fixes its
    // height or makes it a scroller of its own.
    expect(box.style.height).toBe('');
    expect(box.className).not.toMatch(/(?:^|\s)(?:overflow-(?:y-)?(?:auto|scroll)|max-h-\S+|h-\S+)(?:\s|$)/);
  });

  it('claims the wheel for the draft', () => {
    // Round 8, measured on a board: with 216px of draft below the cap and
    // 208px of room above the caret, a wheel over the box left its scrollTop
    // on 208 and panned the canvas 60px instead. `nowheel` is what hands the
    // wheel to the words, and it is on every other scroller in this feature.
    open();
    expect(
      screen.getByTestId('annotation-composer-scroller').className,
    ).toContain('nowheel');
  });
});

describe('the box while collab is writing its note (inner#2291)', () => {
  /** What collab's answer to the write resolves. */
  let answer: (written: boolean) => Promise<void>;
  const onSend = vi.fn((_content: string): Promise<boolean> => Promise.resolve(false));

  beforeEach(() => {
    vi.clearAllMocks();
  });

  /**
   * Open the box, write in it and press Enter, collab not having answered yet.
   * @returns The write box's editable element.
   */
  function send(): HTMLElement {
    onSend.mockImplementation(() => new Promise<boolean>((resolve) => {
      answer = async (written) => {
        await act(async () => {
          resolve(written);
          await new Promise((done) => setTimeout(done, 0));
        });
      };
    }));
    render(<AnnotationComposer onCommit={onSend} onClose={onClose} />);
    const box = screen.getByTestId('annotation-composer-input');
    fillMentionBox(box, 'a cooler shot here');
    fireEvent.keyDown(box, { key: 'Enter' });
    return box;
  }

  it.each([
    ['another Enter', (box: HTMLElement) => { fireEvent.keyDown(box, { key: 'Enter' }); }],
    ['Escape', (box: HTMLElement) => { fireEvent.keyDown(box, { key: 'Escape' }); }],
    ['losing focus', (box: HTMLElement) => { fireEvent.focusOut(box); }],
    ['typing', (box: HTMLElement) => {
      act(() => {
        const { view } = mentionBoxEditor(box);
        view.dispatch(view.state.tr.insertText('much '));
      });
    }],
  ])('is not moved by %s, and closes once the note is written', async (_what, doIt) => {
    const box = send();
    doIt(box);
    await act(async () => { await Promise.resolve(); });
    expect(onSend).toHaveBeenCalledTimes(1);
    expect(onClose).not.toHaveBeenCalled();
    expect(mentionBoxText(box)).toBe('a cooler shot here');
    await answer(true);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('can be sent again, words and all, when the note was not written', async () => {
    const box = send();
    fireEvent.keyDown(box, { key: 'Enter' });
    await answer(false);
    expect(onClose).not.toHaveBeenCalled();
    expect(mentionBoxText(box)).toBe('a cooler shot here');
    fireEvent.keyDown(box, { key: 'Enter' });
    expect(onSend).toHaveBeenCalledTimes(2);
    expect(onSend).toHaveBeenLastCalledWith('a cooler shot here');
    await answer(true);
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
