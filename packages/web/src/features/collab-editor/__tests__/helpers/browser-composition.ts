// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * An input method as the browser drives it: its events go out and its
 * characters are written on the page where the page's own selection is, over
 * what is selected at the first step. ProseMirror learns of them only by
 * reading the page, so a test sees what a user would.
 *
 * As in Chrome, the caret after a step is counted in characters from the
 * editor's start, by where the composition stood before the page heard of the
 * step, and the editor's DOM observer runs before the editor's own `input`
 * listeners (any listener further out, such as React's root, sees to that).
 */

import type { EditorView } from '@tiptap/pm/view';

/** One composition the browser runs. */
export interface BrowserComposition {
  /** The next step: the characters so far, '' to cancel. */
  readonly step: (typed: string) => Promise<void>;
  /** The characters chosen, and the end. */
  readonly commit: (typed: string) => Promise<void>;
  /** Everything taken back, and the end. */
  readonly cancel: () => Promise<void>;
}

/**
 * Lets the editor read the page, and what an event scheduled run.
 * @returns Resolves after both.
 */
export function settle(): Promise<void> {
  return new Promise((resolve) => { setTimeout(resolve, 40); });
}

/**
 * Fires a composition event on the editor.
 * @param view - The view.
 * @param type - Which one.
 * @param data - The characters it tells of.
 */
export function compositionEvent(view: EditorView, type: 'start' | 'update' | 'end', data = ''): void {
  view.dom.dispatchEvent(new CompositionEvent(`composition${type}`, { bubbles: true, data }));
}

/**
 * The text the browser writes in: where the selection starts, or, with none
 * there (a selected divider), the end of the nearest text before it.
 * @param view - The view.
 * @returns The text node and the offset.
 * @throws {Error} When the page holds no text.
 */
function writingPlace(view: EditorView): { node: Text; at: number } {
  const range = document.getSelection()!.getRangeAt(0);
  if (!range.collapsed && range.startContainer.nodeType === Node.TEXT_NODE) range.deleteContents();
  if (range.startContainer.nodeType === Node.TEXT_NODE) return { node: range.startContainer as Text, at: range.startOffset };
  const walker = document.createTreeWalker(view.dom, NodeFilter.SHOW_TEXT);
  let last: Text | null = null;
  for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
    if (last !== null && range.comparePoint(node, 0) > 0) break;
    last = node as Text;
  }
  if (last === null) throw new Error('no text on the page');
  return { node: last, at: last.length };
}

/**
 * How many characters stand before a place on the page.
 * @param view - The view.
 * @param node - The place's node.
 * @param at - Its offset there.
 * @returns The number, from the editor's start.
 */
function charactersBefore(view: EditorView, node: Node, at: number): number {
  const range = document.createRange();
  range.setStart(view.dom, 0);
  range.setEnd(node, at);
  return range.toString().length;
}

/**
 * Puts the page's caret after so many characters of the editor's.
 * @param view - The view.
 * @param count - How many.
 */
function putCaretAfter(view: EditorView, count: number): void {
  const walker = document.createTreeWalker(view.dom, NodeFilter.SHOW_TEXT);
  let left = count;
  for (let node = walker.nextNode() as Text | null; node !== null; node = walker.nextNode() as Text | null) {
    if (left <= node.length) {
      document.getSelection()!.collapse(node, left);
      return;
    }
    left -= node.length;
  }
}

/**
 * Starts a composition at the page's selection.
 * @param view - The view, focused.
 * @returns The composition.
 */
export function compose(view: EditorView): BrowserComposition {
  /**
   * Where the page's selection starts, in characters.
   * @returns The number.
   */
  const caretAt = (): number => {
    const range = document.getSelection()!.getRangeAt(0);
    return charactersBefore(view, range.startContainer, range.startOffset);
  };
  let before = caretAt();
  compositionEvent(view, 'start');
  let place: { node: Text; at: number } | null = null;
  let written = 0;
  /**
   * Writes one step.
   * @param typed - The characters so far.
   */
  const step = async (typed: string): Promise<void> => {
    compositionEvent(view, 'update', typed);
    const init = { inputType: 'insertCompositionText', data: typed, bubbles: true, isComposing: true };
    view.dom.dispatchEvent(new InputEvent('beforeinput', init));
    // Its caret moved elsewhere or its text drawn anew: the browser starts over at the caret.
    if (place === null || !place.node.isConnected || document.getSelection()!.focusNode !== place.node) {
      place = writingPlace(view);
      written = 0;
    }
    place.node.replaceData(place.at, written, typed);
    written = typed.length;
    putCaretAfter(view, before + written);
    await Promise.resolve();
    view.dom.dispatchEvent(new InputEvent('input', init));
    await settle();
    before = place.node.isConnected ? charactersBefore(view, place.node, place.at) : caretAt();
  };
  /**
   * Writes the last step and ends.
   * @param typed - The characters chosen.
   */
  const commit = async (typed: string): Promise<void> => {
    await step(typed);
    compositionEvent(view, 'end', typed);
    await settle();
  };
  return { step, commit, cancel: () => commit('') };
}
