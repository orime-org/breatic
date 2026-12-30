// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Keeps an input method's composition out of an editor that takes none of it:
 * one the Space has no room for (inner#1790 design 5.3), or one started on a
 * selected divider or picture (#124, A5).
 *
 * | when | what |
 * |---|---|
 * | `compositionstart` or `compositionupdate`, ahead of ProseMirror's handlers | the owner is asked whether it refuses; if so, start holding |
 * | while holding | the editor neither reads nor redraws the page, its selection included, and `refuses` answers for the owner's transaction filter |
 * | `compositionend`, once no composition is running | redraw the page from the state, which never took the characters, and let go |
 * | a mouse press, a key outside any composition or another one starting, with no end seen; a co-editor's change drawing the composed text anew | the browser has dropped the composition: end it here, then the same |
 *
 * The page is left alone because a redraw takes away the text the browser
 * composes in: Chrome then starts anew at each step and may never send the
 * end. CKEditor 5 (`renderer.ts`), Quill (`composition.ts`) and Draft.js
 * (`DraftEditorCompositionHandler.js`) leave it alone while composing too.
 *
 * "Once no composition is running" matters because a Korean input method ends
 * one syllable's composition and starts the next in the same task: the run of
 * them is held as one.
 */

import type { Node as ProseMirrorNode } from '@tiptap/pm/model';
import type { EditorState, Transaction } from '@tiptap/pm/state';
import type { EditorView } from '@tiptap/pm/view';

/** What this file uses of prosemirror-view (1.42.6) that its types leave out. */
interface ViewInternals {
  readonly docView: {
    markDirty: (from: number, to: number) => void;
    /** Puts the state's selection on the page; set on the instance while holding. */
    setSelection?: (anchor: number, head: number, view: EditorView, force: boolean) => void;
  };
  readonly domObserver: {
    /** Reads what changed on the page into the state; set on the instance while holding. */
    flush?: () => void;
    pendingRecords: () => MutationRecord[];
    queue: MutationRecord[];
    /** The positions a change on the page lies in, or null for one that is none of the document's. */
    registerMutation: (record: MutationRecord, added: Node[]) => { from: number; to: number } | null;
  };
}

/** One editor's hold on refused compositions. */
export interface CompositionHold {
  /**
   * Whether the owner's filter refuses a transaction, one that did not come
   * from Yjs: while holding, whatever changes the document or the selection.
   */
  readonly refuses: (tr: Transaction, state: EditorState) => boolean;
  /** Attaches to the view; for a plugin's `view`. */
  readonly attach: (view: EditorView) => { update: () => void; destroy: () => void };
}

/**
 * Builds the hold for one editor.
 * @param refuse - Whether a composition about to write is refused. Asked at
 *   its start and at each step until it is, so it may tell the user.
 * @returns The hold.
 */
export function compositionHold(refuse: (view: EditorView) => boolean): CompositionHold {
  let held = false;
  /** Its end has come and is being handled; the next syllable may start meanwhile. */
  let ended = false;
  /** The text composed in and what the browser last had in it. */
  let composed: { node: Node; text: string | null } | null = null;
  /** The positions the browser changed on the page, in the document they were in. */
  let touched: { from: number; to: number; doc: ProseMirrorNode } | null = null;
  /** The drawing whose selection is kept off the page. */
  let still: ViewInternals['docView'] | null = null;

  return {
    refuses: (tr, state) => held && (tr.docChanged || !tr.selection.eq(state.selection)),
    attach: (view) => {
      const { domObserver } = view as unknown as ViewInternals;
      const page = view.dom.ownerDocument;

      /**
       * Drops what the browser changed on the page, noting where, as
       * ProseMirror's own `flush` does, and the text it composes in. Until it
       * has changed any, a redraw takes nothing from it.
       */
      const drop = (): void => {
        const { doc } = view.state;
        const added: Node[] = [];
        const ranges = domObserver.pendingRecords().flatMap((record) => domObserver.registerMutation(record, added) ?? []);
        domObserver.queue = [];
        if (ranges.length === 0) return;
        if (touched !== null) ranges.push(touched);
        touched = { from: Math.min(...ranges.map(({ from }) => from)), to: Math.max(...ranges.map(({ to }) => to)), doc: touched?.doc ?? doc };
        const node = page.getSelection()?.focusNode ?? null;
        composed = node !== null && node.nodeType === Node.TEXT_NODE ? { node, text: node.nodeValue } : null;
      };

      /**
       * Redraws from the state what the browser changed and lets go. The lines
       * it did not touch keep their elements: a press on one of them that ends
       * the composition still lands.
       */
      const release = (): void => {
        if (!held || view.isDestroyed || view.composing) return;
        drop();
        held = false;
        delete domObserver.flush;
        delete still?.setSelection;
        const { doc } = view.state;
        const { from, to } = touched !== null && touched.doc === doc ? touched : { from: 0, to: doc.content.size };
        // Without `markDirty`, `updateState` with an unchanged document finds
        // nothing to do and leaves the composed characters on the page.
        (view as unknown as ViewInternals).docView.markDirty(from, to);
        view.updateState(view.state);
      };

      /** Ends a composition the browser has dropped and sends no end for. */
      const end = (): void => {
        if (held && !view.isDestroyed) view.dom.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }));
      };

      /**
       * Leaves the page to the browser, ahead of what it writes. What plugins
       * draw for a composition goes there first: the document's span for
       * Safari, drawn at a later redraw, would split the composed text. From
       * then on the state's selection stays off the page: written when a
       * co-editor's change moves it, it may lie past the composed text's end,
       * which throws.
       */
      const leavePage = (): void => {
        if (!held) return;
        view.updateState(view.state);
        still = (view as unknown as ViewInternals).docView;
        still.setSelection = (): void => {};
      };

      /**
       * Starts holding when the composition is refused. One in a field of its
       * own (a media block's caption, inner#1127) is that field's.
       * @param event - The composition's start or one of its steps.
       */
      const onCompose = (event: Event): void => {
        const { target, type } = event;
        if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) return;
        // Another one starts, and the one held never ended: the browser drops
        // one without a word when its text leaves the page or turns read-only.
        if (held && !ended && type === 'compositionstart') onPress(event);
        if (held || !refuse(view)) return;
        held = true;
        composed = null;
        touched = null;
        domObserver.flush = drop;
        // At a start, ProseMirror's own handler and the plugins' come first.
        if (type === 'compositionupdate') leavePage();
      };

      /** Lets go once ProseMirror's own handler has run for this event. */
      const onEnd = (): void => {
        if (!held) return;
        drop();
        ended = true;
        setTimeout(() => {
          ended = false;
          release();
        }, 0);
      };

      /**
       * Lets go before what comes after the composition, whether or not the
       * browser sent its end: a mouse press, where ProseMirror ends one too, or
       * a key outside any (an input method's own read 229).
       * @param event - The press.
       */
      const onPress = (event: Event): void => {
        if (!held || (event instanceof KeyboardEvent && (event.isComposing || event.keyCode === 229))) return;
        end();
        release();
      };

      view.dom.addEventListener('compositionstart', onCompose, true);
      view.dom.addEventListener('compositionstart', leavePage);
      view.dom.addEventListener('compositionupdate', onCompose, true);
      view.dom.addEventListener('compositionend', onEnd, true);
      page.addEventListener('keydown', onPress, true);
      page.addEventListener('mousedown', onPress, true);
      return {
        update: () => {
          // A co-editor's change drew the composed text anew: the browser has
          // lost its composition with it.
          if (!held || composed === null || (view.dom.contains(composed.node) && composed.node.nodeValue === composed.text)) return;
          composed = null;
          setTimeout(end, 0);
        },
        destroy: () => {
          view.dom.removeEventListener('compositionstart', onCompose, true);
          view.dom.removeEventListener('compositionstart', leavePage);
          view.dom.removeEventListener('compositionupdate', onCompose, true);
          view.dom.removeEventListener('compositionend', onEnd, true);
          page.removeEventListener('keydown', onPress, true);
          page.removeEventListener('mousedown', onPress, true);
        },
      };
    },
  };
}
