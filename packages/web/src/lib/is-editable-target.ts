// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Whether an element should keep the browser's native keyboard and clipboard
 * behaviour — so editing a node body or a form field isn't hijacked by an
 * app-level shortcut.
 * @param el - The element a keyboard or clipboard event is aimed at.
 * @returns True for inputs, textareas, and contenteditable elements.
 */
export function isEditableTarget(el: Element | null): boolean {
  if (!el) return false;
  const tag = el.tagName;
  // `=== true` because an element that is not an HTMLElement has no
  // `isContentEditable` at all, and the return type says boolean.
  return (
    tag === 'INPUT' ||
    tag === 'TEXTAREA' ||
    (el as HTMLElement).isContentEditable === true
  );
}

/**
 * The text box an event landed in: a textarea, or the editable root of a rich box such as an annotation write box.
 * @param target - Where the event landed.
 * @returns The box, or null when it landed outside one.
 */
export function textBoxAt(target: EventTarget | null): HTMLElement | null {
  if (target instanceof HTMLTextAreaElement) return target;
  return target instanceof Element ? target.closest<HTMLElement>('[contenteditable="true"]') : null;
}

/**
 * Whether a text box holds any words.
 * @param box - The box.
 * @returns True when it does.
 */
export function textBoxHasWords(box: HTMLElement): boolean {
  return box instanceof HTMLTextAreaElement ? box.value !== '' : (box.textContent ?? '') !== '';
}
