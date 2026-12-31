// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Keeps an input method's composition out of an editor that takes none of it:
 * one the Space has no room for (inner#1790 design 5.3), or one started on a
 * selected divider or picture (#124, A5).
 *
 * The browser writes a composition where its caret is, whatever the editor
 * says. A refused one gets a hidden spot of the editor's own to be written in,
 * so the page's text is never touched and co-editors' changes go on showing;
 * the spot goes when the composition ends. CKEditor 5 (`renderer.ts`, the fake
 * selection), TinyMCE (`SelectionOverrides.ts`) and Slate (`element.tsx`, the
 * void spacer) give the caret such a spot on a selected object, and CodeMirror 5
 * (`TextareaInput.js`) for everything typed.
 *
 * The state's selection stays what it was: neither ProseMirror nor any plugin
 * hears of a composition written in the spot, but for its end.
 */

import { NodeSelection, Plugin, PluginKey } from '@tiptap/pm/state';
import { Decoration, DecorationSet, type EditorView } from '@tiptap/pm/view';

import { readDocSize } from '@web/data/yjs/doc-size';
import { spaceRefusalMessage } from '@web/data/yjs/space-write';
import { toast } from '@web/lib/toast';

/** What an editor tells the plugin about itself. */
export interface RefusedCompositionOptions {
  /** The Space document's canonical name, or null when it is not a registered document. */
  readonly docName: () => string | null;
  /** Whether a composition on a selected node is refused too, as in the Document body. */
  readonly onSelectedNode?: boolean;
}

/** Whether the spot is on the page. */
const spotKey = new PluginKey<boolean>('refusedComposition');

/** Keys that write nothing themselves and may be pressed amid a composition. */
const MODIFIERS = ['Shift', 'Meta', 'Control', 'Alt', 'CapsLock'];

/**
 * Draws the spot. Its space keeps a caret possible in it.
 * @param view - The view.
 * @returns The element.
 */
function drawSpot(view: EditorView): HTMLElement {
  const spot = view.dom.ownerDocument.createElement('span');
  spot.dataset['compositionSpot'] = '';
  spot.className = 'pointer-events-none absolute w-px overflow-hidden whitespace-nowrap opacity-0';
  spot.textContent = '\u00a0';
  return spot;
}

/**
 * Whether an event belongs to a field of its own inside the editor (a media
 * block's caption, inner#1127).
 * @param event - The event.
 * @returns True when it does.
 */
function inOwnField(event: Event): boolean {
  const { target } = event;
  return target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement;
}

/**
 * The plugin that gives a refused composition its spot.
 * @param options - The editor's document name and what else it refuses.
 * @returns The ProseMirror plugin.
 */
export function refusedCompositionPlugin(options: RefusedCompositionOptions): Plugin {
  /**
   * Whether a composition about to write is refused; tells the user when the
   * Space is full.
   * @param view - The view.
   * @returns True when it is.
   */
  const refuses = (view: EditorView): boolean => {
    const name = options.docName();
    const size = name === null ? null : readDocSize(name);
    if (size?.phase === 'full') toast.warning(spaceRefusalMessage('add', size.overCeiling ? 'over_ceiling' : 'full'));
    return size?.phase === 'full' || size?.phase === 'resyncing' ||
      (options.onSelectedNode === true && view.state.selection instanceof NodeSelection);
  };

  /**
   * Whether the browser is writing a step. It then leaves its caret by a count
   * taken before the spot was there, and ProseMirror may read it before `input`
   * reaches the editor.
   */
  let writing = false;

  /**
   * Whether a composition in the spot ended and no key came since. Safari sends
   * the key it ended with after the end; ProseMirror passes over that one for
   * the compositions it heard start (`prosemirror-view` `input.ts`,
   * `inOrNearComposition`).
   */
  let ended = false;

  return new Plugin<boolean>({
    key: spotKey,
    filterTransaction: (tr): boolean => !writing || tr.docChanged || !tr.selectionSet,
    state: {
      init: (): boolean => false,
      apply: (tr, on, before): boolean => {
        const shown = tr.getMeta(spotKey) as boolean | undefined;
        if (shown !== undefined) return shown;
        // A selection the user moves ends it; one a change moves along does not.
        return on && (tr.docChanged || tr.selection.eq(before.selection));
      },
    },
    props: {
      // Ahead of the blocks: a co-editor's change leaves it there.
      decorations: (state) => spotKey.getState(state) === true
        ? DecorationSet.create(state.doc, [
          Decoration.widget(0, drawSpot, { key: 'composition-spot', raw: true, ignoreSelection: true, side: -1 }),
        ])
        : null,
    },
    view: (view) => {
      const { dom } = view;

      /**
       * Whether the spot is on the page.
       * @returns True while a refused composition is written in it.
       */
      const shown = (): boolean => spotKey.getState(view.state) === true;

      /**
       * Puts the spot on the page or takes it away.
       * @param on - Which.
       */
      const show = (on: boolean): void => {
        writing = false;
        view.dispatch(view.state.tr.setMeta(spotKey, on).setMeta('addToHistory', false));
      };

      /** Puts the browser's caret in the spot, after what is composed there. */
      const holdCaret = (): void => {
        const text = dom.querySelector('[data-composition-spot]')?.firstChild;
        const selection = dom.ownerDocument.getSelection();
        if (text === null || text === undefined || selection === null) return;
        const end = Math.max(0, (text.nodeValue ?? '').length - 1);
        if (selection.focusNode !== text || selection.focusOffset !== end) selection.collapse(text, end);
      };

      /** Moves the spot to the selection, where the input method opens its list of candidates. */
      const placeAtSelection = (): void => {
        const spot = dom.querySelector<HTMLElement>('[data-composition-spot]');
        if (spot === null) return;
        const to = view.coordsAtPos(view.state.selection.from);
        const at = spot.getBoundingClientRect();
        // The canvas draws its nodes scaled.
        const scale = dom.getBoundingClientRect().width / dom.offsetWidth || 1;
        spot.style.transform = `translate(${(to.left - at.left) / scale}px, ${(to.top - at.top) / scale}px)`;
      };

      /**
       * Gives a composition that is refused the spot, as it starts or at the
       * step the Space fills up at.
       * @param event - The composition's start or one of its steps.
       */
      const onCompose = (event: Event): void => {
        if (inOwnField(event)) return;
        if (event.type === 'compositionstart' && shown()) show(false);
        if (!shown()) {
          if (!refuses(view)) return;
          if (view.composing) dom.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }));
          show(true);
          placeAtSelection();
          holdCaret();
        }
        event.stopImmediatePropagation();
      };

      /**
       * Keeps what the browser writes in the spot from the editor.
       * @param event - The event.
       */
      const onWrite = (event: Event): void => {
        if (!shown() || inOwnField(event)) return;
        event.stopImmediatePropagation();
        writing = event.type === 'beforeinput';
        if (!writing) holdCaret();
      };

      /**
       * Keeps the input method's keys from the editor. Any other is pressed
       * after a composition the browser dropped without an end, which it does
       * when the editor leaves the page or turns read-only.
       * @param event - The key press.
       */
      const onKeyDown = (event: KeyboardEvent): void => {
        if (inOwnField(event)) return;
        const ending = ended && event.keyCode === 229;
        ended = false;
        if (!shown() && !ending) return;
        if (event.isComposing || event.keyCode === 229) event.stopImmediatePropagation();
        else if (!MODIFIERS.includes(event.key)) show(false);
      };

      /**
       * Takes the spot away once the composition is over, or before a press.
       * @param event - The composition's end or a mouse press.
       */
      const onEnd = (event: Event): void => {
        if (!shown() || inOwnField(event)) return;
        ended = event.type === 'compositionend';
        show(false);
      };

      const listening = new AbortController();
      const capture = { capture: true, signal: listening.signal };
      dom.addEventListener('compositionstart', onCompose, capture);
      dom.addEventListener('compositionupdate', onCompose, capture);
      dom.addEventListener('beforeinput', onWrite, capture);
      dom.addEventListener('input', onWrite, capture);
      dom.addEventListener('keydown', onKeyDown, capture);
      dom.addEventListener('compositionend', onEnd, capture);
      dom.addEventListener('mousedown', onEnd, capture);
      return {
        // A co-editor's change puts the state's selection on the page.
        update: (): void => {
          if (shown()) holdCaret();
        },
        destroy: (): void => {
          listening.abort();
        },
      };
    },
  });
}
