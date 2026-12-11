// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Driving an annotation write box (`MentionTextBox`, inner#2342) in a jsdom test: the box is a TipTap editor, so its
 * words are set through the editor and read back as the box's text.
 */
import type { Editor } from '@tiptap/core';
import { act } from '@testing-library/react';

import { docFromMentionText, mentionTextFromDoc } from '@web/features/annotation-mentions/mention-doc';

/**
 * The editor behind a write box.
 * @param box - The box's editable element (the element its test id names), or anything inside it.
 * @returns The editor.
 * @throws {Error} When the element is not inside a write box.
 */
export function mentionBoxEditor(box: Element): Editor {
  const dom = (box.closest('.ProseMirror') ?? box.querySelector('.ProseMirror')) as (HTMLElement & { editor?: Editor }) | null;
  if (!dom?.editor) throw new Error('not a mention box');
  return dom.editor;
}

/**
 * Puts words in a write box as typing them would, the box reporting the change.
 * @param box - The box.
 * @param text - The whole text, mentions written as `[@name](mention:userId)`.
 * @throws {Error} When the element is not inside a write box.
 */
export function fillMentionBox(box: Element, text: string): void {
  const editor = mentionBoxEditor(box);
  act(() => {
    editor.commands.setContent(docFromMentionText(text), { emitUpdate: true });
  });
}

/**
 * What a write box holds.
 * @param box - The box.
 * @returns Its text, mentions written as markdown.
 * @throws {Error} When the element is not inside a write box.
 */
export function mentionBoxText(box: Element): string {
  return mentionTextFromDoc(mentionBoxEditor(box).state.doc);
}
