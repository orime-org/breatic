// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The box a text node's words are drawn in: the classes its editor and its
 * display share, and how tall the node is with given words in it.
 */

import { EMPTY_NODE_SIZE, NODE_BORDER_PX } from '@web/spaces/canvas/group-geometry';

/**
 * The box metrics the two states of a text node's body MUST share.
 *
 * Exported and consumed by the display body as well, because "the same words
 * wrap the same way whether or not you are editing" is a promise nothing else
 * enforces: it used to be two hand-kept class strings in two files, and
 * changing the padding on one of them typechecked, passed the suite, and
 * silently broke the promise (round-6). One string, one place to change.
 *
 * All of them belong on the element the caret lives in, not on a wrapper. The
 * minimum height on a wrapper becomes dead space that does not take a click;
 * `outline-none` on a wrapper leaves the browser drawing its own ring on the
 * focused element, against the node frame's one-hairline rule; and the global
 * `box-sizing: border-box` makes the minimum include the padding, so one
 * element is 192px tall exactly like the display body — splitting them across
 * two elements would add a padding's worth of height on entering edit mode.
 *
 * Deliberately NO whitespace class. TipTap's own injected `.ProseMirror` rule
 * sets `white-space: break-spaces` on the editable element, and being unlayered
 * it beats anything Tailwind's layered utilities say — a whitespace class here
 * would be inert on the editor while real on the display, which is the one way
 * these two could still disagree. The display body declares
 * `whitespace-break-spaces` itself, to MATCH what the editor computes.
 */
export const TEXT_BODY_BOX =
  'min-h-48 break-words p-3 text-sm outline-none';

/**
 * The height the body is allowed to reach before it scrolls (edit) or clips
 * (display). Shared for the same reason as {@link TEXT_BODY_BOX}.
 */
export const TEXT_BODY_MAX_HEIGHT = 'max-h-144';

/**
 * What the display body draws its words with: the box the editor shares, its
 * cap with clipping (the editor scrolls instead), and `break-spaces`, which
 * ProseMirror sets on its editable element.
 */
export const TEXT_DISPLAY_CLASS = `${TEXT_BODY_MAX_HEIGHT} ${TEXT_BODY_BOX} [unicode-bidi:plaintext] overflow-hidden whitespace-break-spaces`;

/** The most characters measured: more than fill the capped body in any script. */
const MEASURED_CHARS = 10_000;

/**
 * How tall a text node is with these words in it, drawn or not: a hidden body
 * of the node's own width and classes is laid out and measured, so the browser
 * wraps the words exactly as the node does.
 * @param text - The words.
 * @returns The node's height in flow coordinates.
 */
export function textNodeHeight(text: string): number {
  const body = document.createElement('div');
  body.className = TEXT_DISPLAY_CLASS;
  body.dir = 'auto';
  body.style.cssText = `position:fixed;visibility:hidden;width:${EMPTY_NODE_SIZE.width - NODE_BORDER_PX}px`;
  body.textContent = text.slice(0, MEASURED_CHARS);
  document.body.append(body);
  const height = body.offsetHeight + NODE_BORDER_PX;
  body.remove();
  // Where nothing is laid out (jsdom) the least a node can be stands in.
  return Math.max(height, EMPTY_NODE_SIZE.height);
}

/**
 * Loads the fonts that draw these texts. A font file covers some scripts and
 * loads when the page first draws one, so a text nobody has scrolled to would
 * be measured in the fallback font. When one file cannot be had the others are
 * still waited for: the one draws in the fallback font, they do not.
 * @param texts - The texts.
 * @returns Settles once no file is on its way, or null when there is nothing to load.
 */
export function loadTextFonts(texts: readonly string[]): Promise<unknown> | null {
  const words = texts.map((text) => text.slice(0, MEASURED_CHARS)).join('');
  // jsdom has no `document.fonts`.
  if (words === '' || !('fonts' in document)) return null;
  return document.fonts.load(`14px ${getComputedStyle(document.body).fontFamily}`, words).catch(() => document.fonts.ready);
}

/**
 * Runs something that measures these texts once their fonts are in, or once
 * the wait is over: the fallback font is then what they are drawn in as well.
 * @param texts - The texts about to be measured.
 * @param waitMs - The longest wait.
 * @param run - What measures them.
 */
export function withTextFonts(texts: readonly string[], waitMs: number, run: () => void): void {
  const loading = loadTextFonts(texts);
  if (loading === null) run();
  else void Promise.race([loading, new Promise((resolve) => { setTimeout(resolve, waitMs); })]).then(run);
}
