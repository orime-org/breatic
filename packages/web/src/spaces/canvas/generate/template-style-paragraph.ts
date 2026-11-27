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
import { Plugin, PluginKey, type EditorState, type Transaction } from '@tiptap/pm/state';
import { Mapping } from '@tiptap/pm/transform';
import { Decoration, DecorationSet, type EditorView } from '@tiptap/pm/view';

import { readTemplateStyle, TEMPLATE_STYLE_ATTR, type TemplateStyleRecord } from '@breatic/shared';

import { ySyncPluginKey } from '@web/features/collab-editor/collab-plugin-keys';
import { MACHINE_EDIT_META } from '@web/features/reference-mention/reference-mention-local-input';

/** One thumbnail host on screen and the record it shows. */
export interface StyleThumbHost {
  element: HTMLElement;
  record: TemplateStyleRecord;
}

/** The thumbnail hosts of one editor, which its React tree renders into. */
export interface StyleThumbHosts {
  /** Every host now on screen. */
  current: () => readonly StyleThumbHost[];
  /** Calls back whenever the hosts change; returns the unsubscribe. */
  subscribe: (onChange: () => void) => () => void;
}

/** What the extension takes. */
interface TemplateStyleOptions {
  /** Where the editor's hosts are registered. */
  hosts: StyleThumbHostRegistry;
}

/** A registry of hosts, shared by the plugin that makes them and the component that fills them. */
export class StyleThumbHostRegistry implements StyleThumbHosts {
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

const KEY = new PluginKey<number[]>('templateStyleParagraphs');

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
 * The unedited style paragraphs whose words the transactions changed.
 * @param transactions - The transactions.
 * @param before - The state before them.
 * @param after - The state after them.
 * @returns Their positions in the state after.
 */
function changedStyleParagraphs(transactions: readonly Transaction[], before: EditorState, after: EditorState): number[] {
  const mapping = new Mapping();
  for (const tr of transactions) mapping.appendMapping(tr.mapping);
  const back = mapping.invert();
  return styleParagraphs(after.doc).flatMap(({ pos, node, record }) => {
    if (record.edited) return [];
    const was = before.doc.nodeAt(back.map(pos, 1));
    return was !== null && was.type === node.type && was.content.eq(node.content) ? [] : [pos];
  });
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
      new Plugin<number[]>({
        key: KEY,
        // Style paragraphs changed while an input method composed, marked once it ends.
        state: {
          init: () => [],
          apply: (tr, held) => {
            const mapped = held.map((pos) => tr.mapping.map(pos, 1));
            const add = tr.getMeta(KEY) as number[] | 'clear' | undefined;
            return add === 'clear' ? [] : add === undefined ? mapped : [...new Set([...mapped, ...add])];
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
                const held = KEY.getState(view.state) ?? [];
                if (held.length === 0) return;
                // Part of the composition's undo step, so one undo takes the words and the mark back together.
                view.dispatch(settle(view.state.tr, held).setMeta(KEY, 'clear'));
              }, 0);
              return false;
            },
          },
        },
        appendTransaction: (transactions, before, after) => {
          if (!transactions.some(isUserInput)) return null;
          const changed = changedStyleParagraphs(transactions, before, after);
          if (live?.composing === true) return changed.length === 0 ? null : after.tr.setMeta(KEY, changed);
          const tr = settle(after.tr, changed);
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
