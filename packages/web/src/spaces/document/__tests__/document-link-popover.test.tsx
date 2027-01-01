// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The link panel's four states and the moves between them (task #903).
 *
 * The transition table in §5.3 of the design document is where these cases come
 * from: one fact (which state is showing) takes four values and four paths can
 * write it, so the table exists ahead of the code and this file redeems it cell
 * by cell.
 *
 * The three answers about the document — which link a selection holds, what a
 * write does, what an unqualified string becomes — belong to
 * `document-link.test.ts`, which runs with no React in the picture. This file
 * asks only about the control: which state opens, what it holds, where a press
 * leads.
 */

import { describe, it, expect, afterEach, vi } from 'vitest';
import { render, screen, act, waitFor, fireEvent, cleanup } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { domElementOf, viewOf } from '@web/spaces/document/document-editor-view';
import * as Y from 'yjs';

import { documentBodyFragment } from '@breatic/shared';

import {
  openSharedBody,
  mountDocumentEditor,
  mountDocumentEditorWithRight,
  closeShared,
  focusBody,
  selectTextRange,
  sharedDoc,
  type HarnessEditor,
} from './bubble-bar-harness';
import { expectCutAtItsEnd } from '@web/test-utils/__tests__/own-direction-layout';
import { interrupt } from '@web/test-utils/interrupt';

const HREF = 'https://a.example/docs';

/**
 * Where the given text sits in the body.
 * @param editor - The editor.
 * @param needle - The text to find.
 * @returns The span it occupies.
 * @throws {Error} When the body does not hold it.
 */
function spanOfText(
  editor: HarnessEditor,
  needle: string,
): { from: number; to: number } {
  let found: { from: number; to: number } | null = null;
  editor.prosemirrorState.doc.descendants((node, pos) => {
    if (found !== null || !node.isText) return found === null;
    const at = (node.text ?? '').indexOf(needle);
    if (at >= 0) found = { from: pos + at, to: pos + at + needle.length };
    return true;
  });
  if (found === null) throw new Error(`no ${JSON.stringify(needle)} in the body`);
  return found;
}

/**
 * Every run of linked text in the body, in document order.
 * @param editor - The editor.
 * @returns The text of each run and the href it carries.
 */
function linkedRuns(
  editor: HarnessEditor,
): { text: string; href: string }[] {
  const runs: { text: string; href: string }[] = [];
  editor.prosemirrorState.doc.descendants((node) => {
    if (!node.isText) return true;
    const mark = node.marks.find((m) => m.type === editor.pmSchema.marks.link);
    const href = mark?.attrs['href'];
    if (typeof href === 'string') runs.push({ text: node.text ?? '', href });
    return true;
  });
  return runs;
}

/** Every href the body holds, in document order. */
function storedHrefs(editor: HarnessEditor): string[] {
  const hrefs: string[] = [];
  editor.prosemirrorState.doc.descendants((node) => {
    node.marks.forEach((mark) => {
      if (mark.type === editor.pmSchema.marks.link) {
        const { href } = mark.attrs;
        if (typeof href === 'string') hrefs.push(href);
      }
    });
    return true;
  });
  return hrefs;
}

afterEach(() => {
  closeShared();
  vi.restoreAllMocks();
});

/**
 * An editor holding the given body, mounted into the document.
 * @param bodyHtml - The body to load.
 * @returns The editor.
 */
function mount(bodyHtml: string): HarnessEditor {
  const editor = openSharedBody(bodyHtml);
  mountDocumentEditor(editor);
  return editor;
}

/**
 * Select a span, give the editor real focus, and wait for the bar.
 *
 * The focus is a hard condition: `shouldShow` asks for `view.hasFocus()`, and
 * the bar renders nothing until it answers true.
 * @param editor - The editor.
 * @param from - The first character of the span.
 * @param to - One past its last character.
 */
async function selectWithFocus(
  editor: HarnessEditor,
  from: number,
  to: number,
): Promise<void> {
  act(() => {
    focusBody(editor);
    selectTextRange(editor, from, to);
  });
  await waitFor(() => {
    expect(screen.getByTestId('doc-bubble-tool-link')).toBeInTheDocument();
  });
}

/**
 * Select a span, then press the link button.
 * @param editor - The editor.
 * @param from - The first character of the span.
 * @param to - One past its last character.
 */
async function openPopoverOver(
  editor: HarnessEditor,
  from: number,
  to: number,
): Promise<void> {
  await selectWithFocus(editor, from, to);
  await pressLinkButton();
  await waitFor(() => {
    expect(screen.getByTestId('doc-link-popover')).toBeInTheDocument();
  });
}

/**
 * Press the link button on the bubble bar.
 *
 * Through the whole pointer sequence: the bar refuses the focus change a press
 * would cause, and the body keeps the focus that `shouldShow` asks for.
 */
async function pressLinkButton(): Promise<void> {
  await userEvent.click(screen.getByTestId('doc-bubble-tool-link'));
}

/** Body `see<a>our docs</a>for more`: the link occupies [4,12). */
const ONE_LINK = `<p>see<a href="${HREF}">our docs</a>for more</p>`;

/**
 * Open `ONE_LINK`'s link in the view state, then press edit.
 * @param editor - The editor.
 */
async function enterEditState(editor: HarnessEditor): Promise<void> {
  await openPopoverOver(editor, 3, 11);
  fireEvent.click(screen.getByTestId('doc-link-edit'));
  await waitFor(() => {
    expect(screen.getByTestId('doc-link-input')).toBeInTheDocument();
  });
}

describe('the link button', () => {
  it('reads as pressed while the selection meets a link', async () => {
    const editor = mount(ONE_LINK);
    await selectWithFocus(editor, 1, 13);

    expect(screen.getByTestId('doc-bubble-tool-link')).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    expect(screen.getByTestId('doc-bubble-tool-link').className).toContain('bg-accent-strong');
  });

  it('reads as unpressed while the selection merely touches a boundary', async () => {
    const editor = mount(ONE_LINK);
    await selectWithFocus(editor, 11, 19);

    expect(screen.getByTestId('doc-bubble-tool-link')).toHaveAttribute(
      'aria-pressed',
      'false',
    );
  });
});

describe('which state a press opens', () => {
  it('opens the view state when the selection holds a link', async () => {
    const editor = mount(ONE_LINK);
    await openPopoverOver(editor, 3, 11);

    expect(screen.getByTestId('doc-link-url')).toHaveTextContent(HREF);
    expect(screen.getByTestId('doc-link-edit')).toBeInTheDocument();
    expect(screen.getByTestId('doc-link-remove')).toBeInTheDocument();
    expect(screen.queryByTestId('doc-link-input')).not.toBeInTheDocument();
  });

  it('cuts a long address at its end (inner#2466)', async () => {
    const editor = mount(ONE_LINK);
    await openPopoverOver(editor, 3, 11);

    expectCutAtItsEnd(screen.getByTestId('doc-link-url'));
  });

  it('makes the address in the view state the thing you open', async () => {
    const editor = mount(ONE_LINK);
    await openPopoverOver(editor, 3, 11);

    const url = screen.getByTestId('doc-link-url');
    expect(url).toHaveAttribute('href', HREF);
    expect(url).toHaveAttribute('target', '_blank');
    expect(url).toHaveAttribute('rel', expect.stringContaining('noopener'));
  });

  it('opens the view state for a selection that merely overlaps the link', async () => {
    // 2 to 14 covers part of the link and text either side of it. This is the
    // one shape where the two readers can disagree: `editor.isActive('link')`
    // answers false here, because it asks the mark to cover the whole
    // selection, while the probe this control uses answers true. Without a
    // case on it, either reader could be swapped for a different criterion and
    // nothing would go red — the button would light while the panel opened
    // with no way to remove the link the button says is there. The button's
    // own reading of this same span is pinned by the first case in this file,
    // which asks it before the panel opens; by this point the bar is gone.
    const editor = mount(ONE_LINK);
    await openPopoverOver(editor, 1, 13);

    expect(screen.getByTestId('doc-link-url')).toHaveTextContent(HREF);
    expect(screen.getByTestId('doc-link-remove')).toBeInTheDocument();
  });

  it('stays shut when the selection lands on a link', async () => {
    // Selecting the link brings the bar up with its button pressed. Opening
    // the panel is a second, deliberate act, and nothing about arriving at a
    // link performs it. The selection is set directly here; the mouse route
    // that produces the same selection is the case above.
    const editor = mount(ONE_LINK);
    act(() => {
      focusBody(editor);
      selectTextRange(editor, 3, 11);
    });

    await waitFor(() => {
      expect(screen.getByTestId('doc-bubble-tool-link')).toHaveAttribute(
        'aria-pressed',
        'true',
      );
    });
    expect(screen.queryByTestId('doc-link-popover')).not.toBeInTheDocument();
  });

  it('opens the create state with an empty field and a dimmed confirm', async () => {
    const editor = mount('<p>plain text</p>');
    await openPopoverOver(editor, 0, 5);

    expect(screen.getByTestId('doc-link-input')).toHaveValue('');
    // `aria-disabled`, which is the attribute this button carries: a button
    // holding the HTML one is handed no click, and the click is what says why
    // an address is refused.
    expect(screen.getByTestId('doc-link-confirm')).toHaveAttribute(
      'aria-disabled',
      'true',
    );
    expect(screen.queryByTestId('doc-link-remove')).not.toBeInTheDocument();
  });
});

describe('making a link', () => {
  it('lights the confirm button once the address is shaped like one', async () => {
    const editor = mount('<p>plain text</p>');
    await openPopoverOver(editor, 0, 5);

    fireEvent.change(screen.getByTestId('doc-link-input'), {
      target: { value: 'example.com' },
    });

    // Asked as the attribute the button carries. This button never holds the
    // HTML one, so `not.toBeDisabled()` would be green whatever the state.
    expect(screen.getByTestId('doc-link-confirm')).toHaveAttribute(
      'aria-disabled',
      'false',
    );
  });

  it('dims the confirm button for an address that is not shaped like one', async () => {
    const editor = mount('<p>plain text</p>');
    await openPopoverOver(editor, 0, 5);

    fireEvent.change(screen.getByTestId('doc-link-input'), {
      target: { value: 'hello world' },
    });

    expect(screen.getByTestId('doc-link-confirm')).toHaveAttribute(
      'aria-disabled',
      'true',
    );
  });

  it('says why the address is refused when the dimmed button is pressed', async () => {
    const editor = mount('<p>plain text</p>');
    await openPopoverOver(editor, 0, 5);

    fireEvent.change(screen.getByTestId('doc-link-input'), {
      target: { value: 'hello world' },
    });
    expect(screen.queryByTestId('doc-link-invalid')).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId('doc-link-confirm'));

    // The red border and the line beneath arrive together, and the document is
    // untouched — the press only states the reason.
    expect(screen.getByTestId('doc-link-invalid')).toBeInTheDocument();
    expect(screen.getByTestId('doc-link-input')).toHaveAttribute(
      'aria-invalid',
      'true',
    );
    expect(storedHrefs(editor)).toEqual([]);
  });

  it('says the same for an empty field', async () => {
    const editor = mount('<p>plain text</p>');
    await openPopoverOver(editor, 0, 5);

    fireEvent.click(screen.getByTestId('doc-link-confirm'));

    expect(screen.getByTestId('doc-link-invalid')).toBeInTheDocument();
    expect(storedHrefs(editor)).toEqual([]);
  });

  it('writes the link and puts the panel away on confirm', async () => {
    const editor = mount('<p>plain text</p>');
    await openPopoverOver(editor, 0, 5);

    fireEvent.change(screen.getByTestId('doc-link-input'), {
      target: { value: 'example.com' },
    });
    fireEvent.click(screen.getByTestId('doc-link-confirm'));

    await waitFor(() => {
      expect(screen.queryByTestId('doc-link-popover')).not.toBeInTheDocument();
    });
    expect(storedHrefs(editor)).toContain('https://example.com');
  });

  it('leaves the document without a link until the press lands', async () => {
    const editor = mount('<p>plain text</p>');
    await openPopoverOver(editor, 0, 5);
    fireEvent.change(screen.getByTestId('doc-link-input'), {
      target: { value: 'example.com' },
    });

    expect(storedHrefs(editor)).toEqual([]);
  });
});

describe('changing a link', () => {
  it('enters the edit state seeded with the current address', async () => {
    const editor = mount(ONE_LINK);
    await openPopoverOver(editor, 3, 11);

    fireEvent.click(screen.getByTestId('doc-link-edit'));

    await waitFor(() => {
      expect(screen.getByTestId('doc-link-input')).toHaveValue(HREF);
    });
    // Seeded, focused and selected — the three halves of §5.3's `press-edit ×
    // view` cell. Focus is its own assertion because entering `edit` swaps the
    // panel's contents without remounting it, so the focus manager's open-time
    // focus does not fire again and an effect has to do it. Measured with that
    // effect removed: the active element was the panel's own container and the
    // caret sat at the end of the address, so a retype would append to it.
    const field = screen.getByTestId('doc-link-input') as HTMLInputElement;
    expect(field).toHaveFocus();
    expect([field.selectionStart, field.selectionEnd]).toEqual([0, HREF.length]);
  });

  it('replaces the address and puts the panel away on confirm', async () => {
    const editor = mount(ONE_LINK);
    await openPopoverOver(editor, 3, 11);
    fireEvent.click(screen.getByTestId('doc-link-edit'));
    await waitFor(() => {
      expect(screen.getByTestId('doc-link-input')).toBeInTheDocument();
    });

    fireEvent.change(screen.getByTestId('doc-link-input'), {
      target: { value: 'https://b.example/other' },
    });
    fireEvent.click(screen.getByTestId('doc-link-confirm'));

    await waitFor(() => {
      expect(screen.queryByTestId('doc-link-popover')).not.toBeInTheDocument();
    });
    expect(storedHrefs(editor)).toEqual(['https://b.example/other']);
  });

  it('re-reads the confirm button as the address is retyped', async () => {
    const editor = mount(ONE_LINK);
    await enterEditState(editor);

    fireEvent.change(screen.getByTestId('doc-link-input'), {
      target: { value: 'hello world' },
    });
    expect(screen.getByTestId('doc-link-confirm')).toHaveAttribute(
      'aria-disabled',
      'true',
    );

    fireEvent.change(screen.getByTestId('doc-link-input'), {
      target: { value: 'https://c.example' },
    });
    expect(screen.getByTestId('doc-link-confirm')).toHaveAttribute(
      'aria-disabled',
      'false',
    );
  });

  it('says why a replacement address is refused, and keeps the old one', async () => {
    const editor = mount(ONE_LINK);
    await enterEditState(editor);

    fireEvent.change(screen.getByTestId('doc-link-input'), {
      target: { value: 'hello world' },
    });
    fireEvent.click(screen.getByTestId('doc-link-confirm'));

    // Still in the edit state, saying why — and the link in the document is
    // the one it started with.
    expect(screen.getByTestId('doc-link-invalid')).toBeInTheDocument();
    expect(screen.getByTestId('doc-link-input')).toBeInTheDocument();
    expect(storedHrefs(editor)).toContain(HREF);
  });
});

describe('removing a link', () => {
  it('takes the link off and puts the panel away', async () => {
    const editor = mount(ONE_LINK);
    await openPopoverOver(editor, 3, 11);

    fireEvent.click(screen.getByTestId('doc-link-remove'));

    await waitFor(() => {
      expect(screen.queryByTestId('doc-link-popover')).not.toBeInTheDocument();
    });
    expect(storedHrefs(editor)).toEqual([]);
    expect(editor.prosemirrorState.doc.textContent).toContain('our docs');
  });
});

describe('putting the panel away', () => {
  it('drops the draft on Escape, and the next open starts empty', async () => {
    const editor = mount('<p>plain text</p>');
    await openPopoverOver(editor, 0, 5);
    fireEvent.change(screen.getByTestId('doc-link-input'), {
      target: { value: 'example.com' },
    });

    fireEvent.keyDown(screen.getByTestId('doc-link-popover'), { key: 'Escape' });
    await waitFor(() => {
      expect(screen.queryByTestId('doc-link-popover')).not.toBeInTheDocument();
    });
    // Handing focus back to the body is scheduled a frame out (`@tiptap/core`'s
    // focus command goes through `requestAnimationFrame`, dist:601). A person
    // reaching for the text again is hundreds of milliseconds away; without
    // this wait both actions land in one tick, and that frame's focus arrives
    // at the freshly opened panel, which Radix reads as focus leaving.
    await act(async () => {
      await new Promise((resolve) => {
        requestAnimationFrame(() => resolve(null));
      });
    });

    // Closing dropped the selection, so reaching the button again means
    // selecting again — the same route a person takes.
    await openPopoverOver(editor, 0, 5);
    expect(screen.getByTestId('doc-link-input')).toHaveValue('');
  });

  it('closes on a press in the body, which is also what moves the selection', async () => {
    // A press in the body is one action with two endings in the transition
    // table — the local selection moves, and the panel is dismissed — and both
    // arrive at the same place. Which of Radix's outside signals fires first is
    // not asserted: deleting the panel's outside-press handling leaves this
    // green, so the mechanism named here would be a guess.
    const editor = mount(ONE_LINK);
    await openPopoverOver(editor, 3, 11);

    await userEvent.click(domElementOf(editor) as HTMLElement);

    await waitFor(() => {
      expect(screen.queryByTestId('doc-link-popover')).not.toBeInTheDocument();
    });
  });

  it('keeps the address being typed under a dialog that came up by itself, a press in that dialog included', async () => {
    const editor = mount('<p>plain text here</p>');
    await openPopoverOver(editor, 0, 5);
    const user = userEvent.setup();
    await user.type(screen.getByTestId('doc-link-input'), 'a.exam');

    const over = interrupt();
    fireEvent.pointerDown(document.activeElement!);
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
    expect(screen.getByTestId('doc-link-input')).toHaveValue('a.exam');

    over();
    act(() => screen.getByTestId('doc-link-input').focus());
    await user.keyboard('ple');
    expect(screen.getByTestId('doc-link-input')).toHaveValue('a.example');
  });

  it('leaves focus where the user put it when they closed it by clicking elsewhere', async () => {
    // Closing hands the caret back to the body, which is right for Escape:
    // nothing else has taken focus, and floating-ui's own default returns it
    // to whatever held focus before the panel opened. It is wrong when the
    // user has just clicked
    // into something else — the agent chat sits beside the editor — because
    // their next keystrokes would land in the shared document and reach every
    // peer.
    const editor = mount('<p>plain text here</p>');
    render(<input data-testid='elsewhere' />);
    await openPopoverOver(editor, 0, 5);

    await userEvent.click(screen.getByTestId('elsewhere'));

    await waitFor(() => {
      expect(screen.queryByTestId('doc-link-popover')).not.toBeInTheDocument();
    });
    expect(document.activeElement).toBe(screen.getByTestId('elsewhere'));
    expect(viewOf(editor)?.hasFocus()).toBe(false);
  });

  it('hands the caret back to the body on Escape', async () => {
    const editor = mount('<p>plain text here</p>');
    await openPopoverOver(editor, 0, 5);

    fireEvent.keyDown(screen.getByTestId('doc-link-popover'), { key: 'Escape' });
    await waitFor(() => {
      expect(screen.queryByTestId('doc-link-popover')).not.toBeInTheDocument();
    });
    await act(async () => {
      await new Promise((resolve) => {
        requestAnimationFrame(() => resolve(null));
      });
    });

    expect(viewOf(editor)?.hasFocus()).toBe(true);
  });

  it('closes all the way from the edit state on Escape', async () => {
    const editor = mount(ONE_LINK);
    await openPopoverOver(editor, 3, 11);
    fireEvent.click(screen.getByTestId('doc-link-edit'));
    await waitFor(() => {
      expect(screen.getByTestId('doc-link-input')).toBeInTheDocument();
    });

    fireEvent.keyDown(screen.getByTestId('doc-link-popover'), { key: 'Escape' });

    await waitFor(() => {
      expect(screen.queryByTestId('doc-link-popover')).not.toBeInTheDocument();
    });
  });
});

// inner#2291 design 7.2: a Space hidden while the right goes and comes back may never render the read-only value
// (React renders a hidden subtree at its own pace), so the readOnly prop alone cannot drop the address being typed;
// the loss counted where the right is given does. Modelled directly: the prop stays false while the region's right
// goes true, false, true.
describe('an address typed in the panel when the right goes and comes back unrendered', () => {
  const DRAFT = 'https://draft.example/unsent';

  /**
   * Open `ONE_LINK`'s link in the edit state, in a region whose right is given, and type an address.
   * @returns Sets the region's right.
   */
  async function typeAnAddress(): Promise<(right: boolean) => void> {
    const editor = openSharedBody(ONE_LINK);
    const setRight = mountDocumentEditorWithRight(editor);
    await openPopoverOver(editor, 3, 11);
    fireEvent.click(screen.getByTestId('doc-link-edit'));
    await waitFor(() => {
      expect(screen.getByTestId('doc-link-input')).toHaveValue(HREF);
    });
    fireEvent.change(screen.getByTestId('doc-link-input'), { target: { value: DRAFT } });
    return setRight;
  }

  it('is dropped', async () => {
    const setRight = await typeAnAddress();
    setRight(false);
    setRight(true);
    expect(screen.queryByDisplayValue(DRAFT)).toBeNull();
  });

  it('control: is kept when the right never went', async () => {
    const setRight = await typeAnAddress();
    setRight(true);
    expect(screen.getByTestId('doc-link-input')).toHaveValue(DRAFT);
  });
});

describe('the panel\'s container', () => {
  it('lives in the body scroller, and in neither the bar nor the editor', async () => {
    // In the scroller so that it travels with the text it points at, and so
    // that the scroller's overflow clips it once that text scrolls away.
    //
    // The editor's own DOM is torn down when a Space tab changes, and the bar
    // steps out of sight the moment the panel opens. The panel is inside
    // neither.
    const editor = mount(ONE_LINK);
    await openPopoverOver(editor, 3, 11);

    const panel = screen.getByTestId('doc-link-popover');
    const scroller = domElementOf(editor)?.closest('[data-radix-scroll-area-viewport]');

    expect(scroller).not.toBeNull();
    expect(scroller?.contains(panel)).toBe(true);
    expect(domElementOf(editor)?.contains(panel)).toBe(false);
    expect(screen.getByTestId('doc-selection-bubble-bar').contains(panel)).toBe(false);
    // The scroller has to be the containing block, or a position computed in
    // its coordinates lands somewhere else. Asked as the class name: jsdom
    // loads no compiled stylesheet, so `getComputedStyle` answers the default
    // for every Tailwind class (measured: this one answers `static`). Whether
    // the positioning is right is measured by smoke.
    expect((scroller as Element).className).toContain('relative');
  });
});

/**
 * The first text node in the shared body.
 * @param node - Where to look.
 * @returns That node.
 * @throws {Error} When the body holds none.
 */
function firstText(node: Y.XmlFragment | Y.XmlElement): Y.XmlText {
  for (let i = 0; i < node.length; i += 1) {
    const child: unknown = node.get(i);
    if (child instanceof Y.XmlText) return child;
    if (child instanceof Y.XmlElement) return firstText(child);
  }
  throw new Error('no text node in the body');
}

describe('a co-editor changes the body', () => {
  /**
   * Change the document as the peer would.
   *
   * Under an origin other than `ySyncPluginKey`, which is how the sync plugin
   * tells that an update did not come from here — the same route a remote
   * update takes, and the same thing the repo's other collaboration tests do.
   * @param change - The change to make.
   */
  function asPeer(change: (body: Y.XmlFragment) => void): void {
    act(() => {
      const shared = sharedDoc();
      shared.transact(() => {
        change(documentBodyFragment(shared));
      }, 'remote-peer');
    });
  }

  it('closes the panel when the peer deletes the link', async () => {
    const editor = mount(ONE_LINK);
    // A selection wider than the link: with the link gone a non-empty stretch
    // of it remains, so the bar stays on screen and the panel's disappearance
    // can only come from the judgement that the link has gone.
    await openPopoverOver(editor, 1, 13);

    // Only the link's own text goes; the paragraph and the words either side
    // stay. A paragraph is one `XmlText` in Yjs and a link is an attribute over
    // a stretch of it, so this deletes by character offset: `see` occupies 0 to
    // 3, `our docs` 3 to 11.
    asPeer((body) => {
      firstText(body).delete(3, 8);
    });

    await waitFor(() => {
      expect(screen.queryByTestId('doc-link-popover')).not.toBeInTheDocument();
    });
  });

  it('closes the edit state, draft and all, when the peer deletes the link', async () => {
    const editor = mount(ONE_LINK);
    await openPopoverOver(editor, 1, 13);
    fireEvent.click(screen.getByTestId('doc-link-edit'));
    await waitFor(() => {
      expect(screen.getByTestId('doc-link-input')).toBeInTheDocument();
    });
    fireEvent.change(screen.getByTestId('doc-link-input'), {
      target: { value: 'https://typed-but-never-sent.example' },
    });

    asPeer((body) => {
      firstText(body).delete(3, 8);
    });

    await waitFor(() => {
      expect(screen.queryByTestId('doc-link-popover')).not.toBeInTheDocument();
    });
    // The draft went with it: the text that carried the link is gone, so the
    // next open is a `create` over plain text, and it opens empty. The frame
    // in between is the same one the Escape case waits out — closing hands
    // focus back to the body a frame later, and without the wait that frame
    // lands on the newly opened panel, which Radix reads as focus leaving.
    await act(async () => {
      await new Promise((resolve) => {
        requestAnimationFrame(() => resolve(null));
      });
    });
    await openPopoverOver(editor, 0, 3);
    expect(screen.getByTestId('doc-link-input')).toHaveValue('');
  });

  it('rebuilds the create panel\'s anchor when the peer edits the same block', async () => {
    // The anchor is a live DOM Range, and a peer's edit in the same block
    // replaces the text node it points into: measured, a Range held over
    // "beta" came back empty and collapsed after the peer inserted ahead of
    // it. In `view` the anchor is rebuilt because the target moves; `create`
    // has no target to move, so it has to be rebuilt on its own account, or
    // the panel spends the rest of its life at the head of the paragraph
    // while its owner is still typing an address into it.
    const editor = mount('<p>alpha beta gamma</p>');
    await openPopoverOver(editor, 6, 10);
    expect(screen.getByTestId('doc-link-input')).toBeInTheDocument();

    // Every Range this component builds, kept so the last one can be read for
    // what it covers. A count alone would pass for a rebuild over the wrong
    // span, which is the failure this case is here to catch.
    const built: Range[] = [];
    const realCreateRange = document.createRange.bind(document);
    vi.spyOn(document, 'createRange').mockImplementation(() => {
      const range = realCreateRange();
      built.push(range);
      return range;
    });

    asPeer((body) => {
      firstText(body).insert(0, 'XX');
    });
    await waitFor(() => {
      expect(editor.prosemirrorState.doc.textContent).toContain('XXalpha');
    });

    expect(built.length).toBeGreaterThan(0);
    // The selection moved two characters along with the peer's insertion, and
    // the fresh anchor covers the same words at their new place.
    expect(built[built.length - 1]!.toString()).toBe('beta');
    expect(screen.getByTestId('doc-link-popover')).toBeInTheDocument();
  });

  it('keeps the edit state and its draft when the peer types ahead of the link', async () => {
    const editor = mount(ONE_LINK);
    await enterEditState(editor);
    fireEvent.change(screen.getByTestId('doc-link-input'), {
      target: { value: 'https://half-typed.example' },
    });

    asPeer((body) => {
      firstText(body).insert(0, 'XX');
    });

    // The panel stays put and the half-typed address survives: following the
    // document re-reads where the link now is, it does not re-seed the field.
    await waitFor(() => {
      expect(screen.getByTestId('doc-link-input')).toHaveValue(
        'https://half-typed.example',
      );
    });
    // And confirming now still lands on the link, which has moved two
    // characters along.
    fireEvent.click(screen.getByTestId('doc-link-confirm'));
    await waitFor(() => {
      expect(screen.queryByTestId('doc-link-popover')).not.toBeInTheDocument();
    });
    expect(storedHrefs(editor)).toContain('https://half-typed.example');
    expect(editor.prosemirrorState.doc.textContent).toContain('XXsee');
  });

  it('writes to the link it opened on when the peer makes another one first', async () => {
    // Two links inside one selection, and the panel acts on the one the user
    // opened it over. Answering "which link does this selection hold" a second
    // time cannot tell them apart: it takes the earliest in document order,
    // which is now the peer's.
    const editor = mount(ONE_LINK);
    await openPopoverOver(editor, 1, 13);
    fireEvent.click(screen.getByTestId('doc-link-edit'));
    await waitFor(() => {
      expect(screen.getByTestId('doc-link-input')).toBeInTheDocument();
    });
    fireEvent.change(screen.getByTestId('doc-link-input'), {
      target: { value: 'https://mine.example' },
    });

    // The peer links one character of `see`, inside the selection and earlier
    // in the document than the link this panel opened on.
    asPeer((body) => {
      firstText(body).format(1, 1, {
        link: { href: 'https://peer.example' },
      });
    });
    // Wait on the peer's link reaching this document rather than on a clock:
    // what follows only means anything once it has.
    await waitFor(() => {
      expect(storedHrefs(editor)).toContain('https://peer.example');
    });

    fireEvent.click(screen.getByTestId('doc-link-confirm'));
    await waitFor(() => {
      expect(screen.queryByTestId('doc-link-popover')).not.toBeInTheDocument();
    });

    expect(linkedRuns(editor)).toContainEqual({
      text: 'our docs',
      href: 'https://mine.example',
    });
    expect(storedHrefs(editor)).toContain('https://peer.example');
    expect(storedHrefs(editor)).not.toContain(HREF);
  });

  it('closes when the peer deletes the link it opened on, second link or not', async () => {
    // The close test has to be about the link the panel holds. "Does the
    // selection hold any link" answers yes here — the peer's is still there —
    // and the panel would silently point at a link the user never opened.
    const editor = mount(ONE_LINK);
    await openPopoverOver(editor, 1, 13);
    asPeer((body) => {
      firstText(body).format(1, 1, {
        link: { href: 'https://peer.example' },
      });
    });
    // Wait on the peer's link reaching this document rather than on a clock:
    // what follows only means anything once it has.
    await waitFor(() => {
      expect(storedHrefs(editor)).toContain('https://peer.example');
    });
    expect(screen.getByTestId('doc-link-popover')).toBeInTheDocument();

    // Now the link the panel opened on goes; the peer's remains.
    asPeer((body) => {
      firstText(body).delete(3, 8);
    });

    await waitFor(() => {
      expect(screen.queryByTestId('doc-link-popover')).not.toBeInTheDocument();
    });
  });

  it('keeps the panel open when the peer types ahead of the link', async () => {
    const editor = mount(ONE_LINK);
    await openPopoverOver(editor, 3, 11);

    asPeer((body) => {
      firstText(body).insert(0, 'XX');
    });

    await waitFor(() => {
      expect(screen.getByTestId('doc-link-url')).toHaveTextContent(HREF);
    });
  });

  it('writes to the whole selection when the peer links part of it mid-create', async () => {
    // `create` means "the span I selected holds no link", and the span is what
    // it writes to. A link the peer makes inside it changes nothing about the
    // task at hand: still to put the typed address on all ten selected
    // characters.
    const editor = mount('<p>abcdefghij</p>');
    await openPopoverOver(editor, 0, 10);
    expect(screen.getByTestId('doc-link-input')).toBeInTheDocument();

    asPeer((body) => {
      // The middle four characters, `defg`, at offsets 3 through 7.
      firstText(body).format(3, 4, {
        link: { href: 'https://b.example/theirs' },
      });
    });
    await waitFor(() => {
      expect(storedHrefs(editor)).toContain('https://b.example/theirs');
    });

    fireEvent.change(screen.getByTestId('doc-link-input'), {
      target: { value: 'a.example' },
    });
    fireEvent.click(screen.getByTestId('doc-link-confirm'));

    const runs = linkedRuns(editor);
    expect(runs.map((run) => run.text).join('')).toBe('abcdefghij');
    // Every one of those ten characters carries the address that was typed
    // here — the text check alone would also pass for a split where the peer's
    // href survived on their word.
    expect(new Set(runs.map((run) => run.href))).toEqual(
      new Set(['https://a.example']),
    );
  });

  it('writes no link when the peer deletes the text this panel had selected', async () => {
    // The selection collapses to a point, and an empty selection is one the
    // bubble bar does not show itself for — so the bar goes, and the panel
    // rendered inside it goes with it. Measured: neither is in the document
    // afterwards. The user never reaches confirm, and nothing hangs a link on
    // an empty range.
    const editor = mount('<p>abcdefghij</p>');
    await openPopoverOver(editor, 0, 10);

    asPeer((body) => {
      firstText(body).delete(0, 10);
    });
    await waitFor(() => {
      expect(editor.prosemirrorState.doc.textContent).toBe('');
    });

    expect(screen.queryByTestId('doc-link-popover')).not.toBeInTheDocument();
    expect(screen.queryByTestId('doc-bubble-tool-link')).not.toBeInTheDocument();
    expect(storedHrefs(editor)).toEqual([]);
  });

  it('leaves the panel closed when the peer edits and nothing opened it', async () => {
    // One of the four writers of `mode`: the transaction effect. It may write
    // `closed` and nothing else, and it returns immediately while the panel is
    // already closed. Opening is the link button's alone.
    const editor = mount(ONE_LINK);
    await selectWithFocus(editor, 3, 11);
    expect(screen.queryByTestId('doc-link-popover')).not.toBeInTheDocument();

    asPeer((body) => {
      firstText(body).insert(0, 'XX');
    });
    await waitFor(() => {
      expect(editor.prosemirrorState.doc.textContent).toContain('XXsee');
    });

    expect(screen.queryByTestId('doc-link-popover')).not.toBeInTheDocument();
  });

  it('still unlinks the same link after the peer types ahead of it', async () => {
    const editor = mount(ONE_LINK);
    await openPopoverOver(editor, 3, 11);

    asPeer((body) => {
      firstText(body).insert(0, 'XX');
    });
    await waitFor(() => {
      expect(editor.prosemirrorState.doc.textContent).toContain('XXsee');
    });

    fireEvent.click(screen.getByTestId('doc-link-remove'));

    await waitFor(() => {
      expect(screen.queryByTestId('doc-link-popover')).not.toBeInTheDocument();
    });
    expect(storedHrefs(editor)).toEqual([]);
    expect(editor.prosemirrorState.doc.textContent).toContain('our docs');
  });
});

describe('when the editor is torn down', () => {
  it('unmounts this tree without throwing after the body container goes', async () => {
    const editor = mount(ONE_LINK);
    await selectWithFocus(editor, 3, 11);
    expect(screen.getByTestId('doc-bubble-tool-link')).toBeInTheDocument();

    // This is the order a Space tab change produces: the editor's DOM is torn
    // down first, React unmounts this tree after. An anchor living inside that
    // DOM would have React remove itself from a node that is no longer its
    // parent, and both jsdom and the browsers throw
    // `NotFoundError: Failed to execute 'removeChild' on 'Node'`.
    act(() => {
      domElementOf(editor)?.parentElement?.remove();
    });

    expect(() => {
      act(() => {
        cleanup();
      });
    }).not.toThrow();
  });
});

describe('what the bar carries and what happens around the panel', () => {
  it('puts the bar out of sight while the panel is open', async () => {
    // Out of sight rather than out of the document: the panel is rendered by a
    // component the bar owns, so a bar that leaves takes the panel with it.
    // Measured in a browser — telling the plugin to hide left bar, button and
    // panel all absent. Whether these classes really make it invisible is a
    // question for the browser too; jsdom loads no stylesheet.
    const editor = mount(ONE_LINK);
    await openPopoverOver(editor, 3, 11);

    const bar = screen.getByTestId('doc-selection-bubble-bar');
    // A plain `invisible`, no `!`. The important marker was there to beat the
    // inline `visibility` the bubble-menu plugin wrote when it showed the bar;
    // the bar now positions itself and writes that property only to hide.
    expect(bar.className).toContain('invisible');
    expect(bar.className).toContain('pointer-events-none');
  });

  it('drops the selection when the panel closes, so the bar stays away', async () => {
    const editor = mount(ONE_LINK);
    await openPopoverOver(editor, 3, 11);
    await userEvent.keyboard('{Escape}');
    await waitFor(() => {
      expect(screen.queryByTestId('doc-link-popover')).not.toBeInTheDocument();
    });
    expect(editor.prosemirrorState.selection.empty).toBe(true);
    // Which is what keeps it away: the bar shows on a selection, and there is
    // none left for it to show on.
    expect(
      screen.queryByTestId('doc-selection-bubble-bar'),
    ).not.toBeInTheDocument();
  });

  it('shows the bar again on the next selection after the panel closed', async () => {
    const editor = mount(ONE_LINK);
    await openPopoverOver(editor, 3, 11);
    await userEvent.keyboard('{Escape}');
    await waitFor(() => {
      expect(
        screen.queryByTestId('doc-selection-bubble-bar'),
      ).not.toBeInTheDocument();
    });

    await selectWithFocus(editor, 0, 2);

    const bar = screen.getByTestId('doc-selection-bubble-bar');
    expect(bar.className).not.toContain('invisible');
  });

  it('shows the bar again after the panel was carried away with the text', async () => {
    const editor = mount(ONE_LINK);
    await openPopoverOver(editor, 3, 11);

    // A co-editor deletes the linked span. The panel never gets to say it
    // closed: the collapsed selection takes the bar away and the panel with it.
    act(() => {
      const span = spanOfText(editor, 'our docs');
      const view = viewOf(editor)!;
      view.dispatch(view.state.tr.delete(span.from, span.to));
    });
    await waitFor(() => {
      expect(
        screen.queryByTestId('doc-selection-bubble-bar'),
      ).not.toBeInTheDocument();
    });

    await selectWithFocus(editor, 0, 2);

    const bar = screen.getByTestId('doc-selection-bubble-bar');
    expect(bar.className).not.toContain('invisible');
  });
});

describe('text that cannot carry a link', () => {
  it('offers the button dead over inline code', async () => {
    // `Code`'s mark spec excludes every other mark, so `setLink` over it is a
    // write that leaves the document untouched. Measured before this case
    // existed: typing an address and confirming produced identical `getHTML`
    // either side — a press that says it worked and did nothing.
    const editor = mount('<p>run <code>npm ci</code> first</p>');
    await selectWithFocus(editor, 4, 10);

    expect(screen.getByTestId('doc-bubble-tool-link')).toHaveAttribute('aria-disabled', 'true');
    // Greyed, it still takes the press (it shows its name on hover), and the
    // press opens nothing.
    fireEvent.click(screen.getByTestId('doc-bubble-tool-link'));
    expect(screen.queryByTestId('doc-link-input')).not.toBeInTheDocument();
  });

  it('offers it dead for a selection that only partly holds code', async () => {
    // Half of such a write would land and half would not, which is worse than
    // neither: the user would see one of the two words they selected turn into
    // a link.
    const editor = mount('<p>run <code>npm ci</code> first</p>');
    await selectWithFocus(editor, 0, 10);

    expect(screen.getByTestId('doc-bubble-tool-link')).toHaveAttribute('aria-disabled', 'true');
  });

  it('offers it dead inside a code block', async () => {
    // A different refusal from inline code: `codeBlock`'s content spec allows
    // no marks at all, so a question about the `code` mark answers "no code
    // here". Measured before the guard asked the right question: `setLink` over
    // this selection returned byte-identical HTML.
    const editor = mount('<pre><code>npm install</code></pre>');
    await selectWithFocus(editor, 0, 11);

    expect(screen.getByTestId('doc-bubble-tool-link')).toHaveAttribute('aria-disabled', 'true');
  });

  it('offers it dead for a selection running from prose into a code block', async () => {
    const editor = mount('<p>see this</p><pre><code>npm i x</code></pre>');
    await selectWithFocus(editor, 0, 15);

    expect(screen.getByTestId('doc-bubble-tool-link')).toHaveAttribute('aria-disabled', 'true');
  });

  it('leaves it live over ordinary text beside code', async () => {
    const editor = mount('<p>run <code>npm ci</code> first</p>');
    await selectWithFocus(editor, 11, 16);

    expect(screen.getByTestId('doc-bubble-tool-link')).not.toHaveAttribute('aria-disabled');
  });
});
