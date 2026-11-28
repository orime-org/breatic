// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * A prompt paragraph's template style record in the editor (inner#2196
 * design 4.1, 4.2): the `templateStyle` attribute on every paragraph, a
 * thumbnail widget at the head of a paragraph holding a valid record, and the
 * record marked edited once the user's own input changes that paragraph.
 *
 * The attribute is never put on the clipboard nor read back from it, and a
 * paragraph started by Enter at a style paragraph's end does not take it.
 * The widget is a host element only: the editor's React tree renders the
 * thumbnail into it through a portal, so the tooltip and the style list sit
 * under the same providers as the rest of the panel.
 */
import { Extension } from '@tiptap/core';
import type { Node as PmNode } from '@tiptap/pm/model';
import { Plugin, PluginKey, Selection, TextSelection, type EditorState, type Transaction } from '@tiptap/pm/state';
import { Decoration, DecorationSet, type EditorView } from '@tiptap/pm/view';

import { readTemplateStyle, TEMPLATE_STYLE_ATTR, type TemplateStyleRecord } from '@breatic/shared';

import { ySyncPluginKey } from '@web/features/collab-editor/collab-plugin-keys';
import { MACHINE_EDIT_META } from '@web/features/reference-mention/reference-mention-local-input';

/** One thumbnail host on screen and the record it shows. */
export interface StyleThumbHost {
  element: HTMLElement;
  record: TemplateStyleRecord;
}

/** What the extension takes. */
interface TemplateStyleOptions {
  /** Where the editor's hosts are registered. */
  hosts: StyleThumbHostRegistry;
}

/** The thumbnail hosts of one editor as its React tree reads them. */
export type StyleThumbHosts = Pick<StyleThumbHostRegistry, 'current' | 'subscribe'>;

/** A registry of hosts, shared by the plugin that makes them and the component that fills them. */
export class StyleThumbHostRegistry {
  private hosts: StyleThumbHost[] = [];
  private readonly listeners = new Set<() => void>();
  private queued = false;

  /**
   * Every host now on screen.
   * @returns The hosts.
   */
  current = (): readonly StyleThumbHost[] => this.hosts;

  /**
   * Calls back whenever the hosts change.
   * @param onChange - The callback.
   * @returns The unsubscribe.
   */
  subscribe = (onChange: () => void): (() => void) => {
    this.listeners.add(onChange);
    return () => this.listeners.delete(onChange);
  };

  /**
   * Adds a host.
   * @param host - The host.
   */
  add(host: StyleThumbHost): void {
    this.hosts = [...this.hosts, host];
    this.notify();
  }

  /**
   * Removes a host by its element.
   * @param element - The host element.
   */
  remove(element: HTMLElement): void {
    this.hosts = this.hosts.filter((one) => one.element !== element);
    this.notify();
  }

  /**
   * Tells every listener once the current task is done, once for any number of
   * changes: an editor built or destroyed while React renders adds and removes
   * hosts, and a listener told then would update during another component's
   * render. `createContentComponent` in `@tiptap/react` queues its portals' news the same way.
   */
  private notify(): void {
    if (this.queued) return;
    this.queued = true;
    queueMicrotask(() => {
      this.queued = false;
      for (const listener of this.listeners) listener();
    });
  }
}

const KEY = new PluginKey<EditorState | null>('templateStyleParagraphs');

/**
 * Whether a transaction is the user's own input: typing, a paste or a command
 * they ran, never a change that came in from Yjs (a collaborator, an undo, a
 * canvas batch) nor a machine edit.
 * @param tr - The transaction.
 * @returns True for the user's own input.
 */
function isUserInput(tr: Transaction): boolean {
  return tr.docChanged && tr.getMeta(ySyncPluginKey) === undefined && tr.getMeta(MACHINE_EDIT_META) !== true && tr.getMeta('addToHistory') !== false;
}

/**
 * Each top-level paragraph holding a valid record, with its position.
 * @param doc - The document.
 * @returns The paragraphs.
 */
function styleParagraphs(doc: PmNode): { pos: number; node: PmNode; record: TemplateStyleRecord }[] {
  const out: { pos: number; node: PmNode; record: TemplateStyleRecord }[] = [];
  doc.forEach((node, pos) => {
    if (node.type.name !== 'paragraph') return;
    const record = readTemplateStyle(node.attrs[TEMPLATE_STYLE_ATTR]);
    if (record !== null) out.push({ pos, node, record });
  });
  return out;
}

/**
 * The unedited style paragraphs whose words the transactions changed: those
 * no paragraph of the same template's style held before. Judged by the words,
 * so a split at a paragraph's start, which moves its words whole, changes
 * nothing, while a split in its middle changes both halves.
 * @param before - The state before the transactions.
 * @param after - The state after them.
 * @returns Their positions in the state after.
 */
function changedStyleParagraphs(before: EditorState, after: EditorState): number[] {
  const held = styleParagraphs(before.doc);
  return styleParagraphs(after.doc).flatMap(({ pos, node, record }) =>
    record.edited || held.some((one) => one.record.template === record.template && one.node.content.eq(node.content)) ? [] : [pos],
  );
}

/**
 * Marks the paragraphs at these positions edited, and takes the record off a
 * style paragraph left empty.
 * @param tr - The transaction to write into.
 * @param edited - Positions of paragraphs to mark edited.
 * @returns The same transaction.
 */
function settle(tr: Transaction, edited: readonly number[]): Transaction {
  for (const pos of edited) {
    const node = tr.doc.nodeAt(pos);
    const record = node === null ? null : readTemplateStyle(node.attrs[TEMPLATE_STYLE_ATTR]);
    if (record !== null && !record.edited) tr.setNodeAttribute(pos, TEMPLATE_STYLE_ATTR, { ...record, edited: true });
  }
  for (const { pos, node } of styleParagraphs(tr.doc)) {
    if (node.content.size === 0) tr.setNodeAttribute(pos, TEMPLATE_STYLE_ATTR, null);
  }
  return tr;
}

/**
 * The end of the last paragraph holding no style record.
 * @param doc - The document.
 * @returns The position, or null when every paragraph holds one.
 */
function freeEnd(doc: PmNode): number | null {
  for (let index = doc.childCount - 1, end = doc.content.size; index >= 0; index -= 1) {
    const node = doc.child(index);
    if (node.isTextblock && readTemplateStyle(node.attrs[TEMPLATE_STYLE_ATTR]) === null) return end - 1;
    end -= node.nodeSize;
  }
  return null;
}

/**
 * Puts the caret where the user placed none: the end of the last paragraph
 * holding no style record, or the end of the document when every paragraph
 * holds one. It writes nothing.
 * @param tr - The transaction to write into.
 * @returns The same transaction.
 */
export function caretOutsideStyle(tr: Transaction): Transaction {
  const end = freeEnd(tr.doc);
  return tr.setSelection(end === null ? Selection.atEnd(tr.doc) : TextSelection.create(tr.doc, end));
}

/**
 * Makes room for words the panel puts in with no caret placed, so the style
 * paragraph's words stay as the template wrote them: the caret goes to the
 * end of the last paragraph holding no style record, or into a new paragraph
 * before the first style paragraph when every paragraph holds one.
 * @param tr - The transaction to write into.
 * @returns The same transaction.
 */
export function roomOutsideStyle(tr: Transaction): Transaction {
  if (freeEnd(tr.doc) !== null) return caretOutsideStyle(tr);
  // The prompt holds `paragraph+`, so with no free paragraph there is a style paragraph.
  const at = styleParagraphs(tr.doc)[0]?.pos ?? 0;
  tr.insert(at, tr.doc.type.schema.nodes.paragraph.create());
  return tr.setSelection(TextSelection.create(tr.doc, at + 1));
}

/**
 * The thumbnail widgets of a document: the paragraphs holding one template's
 * record are its style paragraph together (a split in the middle leaves two),
 * tinted each, with one thumbnail at the head of the first.
 * @param doc - The document.
 * @param hosts - Where each widget's host is registered.
 * @returns The decorations.
 */
function thumbnails(doc: PmNode, hosts: StyleThumbHostRegistry): DecorationSet {
  const headed = new Set<string>();
  return DecorationSet.create(
    doc,
    styleParagraphs(doc).flatMap(({ pos, node, record }) => {
      // The style paragraph is tinted, with a line on its left (the approved demo's second option).
      const tint = Decoration.node(pos, pos + node.nodeSize, { class: 'rounded-chrome-sm border-l border-status-info-border bg-status-info-bg px-1' });
      if (headed.has(record.template)) return [tint];
      headed.add(record.template);
      return [
        tint,
        Decoration.widget(
          pos + 1,
          () => {
            const element = document.createElement('span');
            element.contentEditable = 'false';
            element.className = 'template-style-thumb-host';
            hosts.add({ element, record });
            return element;
          },
          {
            side: -1,
            key: `template-style:${record.template}:${record.set}:${record.style}:${record.part}:${String(record.edited)}`,
            // Every event on the thumbnail is its own and the canvas's: the
            // editor neither takes an undo pressed there nor reads its selection.
            stopEvent: () => true,
            ignoreSelection: true,
            destroy: (node) => hosts.remove(node as HTMLElement),
          },
        ),
      ];
    }),
  );
}

/** The template style record on every paragraph, its thumbnail and its edited mark. */
export const TemplateStyleParagraphs = Extension.create<TemplateStyleOptions>({
  name: 'templateStyleParagraphs',
  addOptions() {
    return { hosts: new StyleThumbHostRegistry() };
  },
  addGlobalAttributes() {
    return [
      {
        types: ['paragraph'],
        attributes: {
          [TEMPLATE_STYLE_ATTR]: {
            default: null,
            rendered: false,
            keepOnSplit: false,
            // Pasted words are the user's own, whatever the HTML claims.
            parseHTML: () => null,
          },
        },
      },
    ];
  },
  addProseMirrorPlugins() {
    const { hosts } = this.options;
    let live: EditorView | null = null;
    let pending: ReturnType<typeof setTimeout> | undefined;
    return [
      new Plugin<EditorState | null>({
        key: KEY,
        // The state before an input method began composing, judged against once it ends.
        state: {
          init: () => null,
          apply: (tr, held) => {
            const meta = tr.getMeta(KEY) as EditorState | null | undefined;
            return meta === undefined ? held : meta;
          },
        },
        props: {
          decorations: (state) => thumbnails(state.doc, hosts),
          handleDOMEvents: {
            compositionend: (view) => {
              clearTimeout(pending);
              // The composed words are in once the event's own dispatch is done.
              pending = setTimeout(() => {
                if (view.isDestroyed || view.composing) return;
                const from = KEY.getState(view.state) ?? null;
                if (from === null) return;
                // Part of the composition's undo step, so one undo takes the words and the mark back together.
                view.dispatch(settle(view.state.tr, changedStyleParagraphs(from, view.state)).setMeta(KEY, null));
              }, 0);
              return false;
            },
          },
        },
        appendTransaction: (transactions, before, after) => {
          if (!transactions.some(isUserInput)) return null;
          if (live?.composing === true) return KEY.getState(after) === null ? after.tr.setMeta(KEY, before) : null;
          const tr = settle(after.tr, changedStyleParagraphs(before, after));
          return tr.docChanged ? tr : null;
        },
        view: (view) => {
          live = view;
          return { destroy: () => clearTimeout(pending) };
        },
      }),
    ];
  },
});
