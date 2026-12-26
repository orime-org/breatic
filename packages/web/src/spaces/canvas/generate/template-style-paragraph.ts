// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * A prompt paragraph's template style record in the editor (inner#2196
 * design 4.1, 4.2): the `templateStyle` attribute on every paragraph, a
 * thumbnail widget at the head of a paragraph holding a valid record, marked
 * edited while the paragraph's words are not the record's, and the style
 * paragraph kept one paragraph through the user's own input.
 *
 * The attribute is never put on the clipboard nor read back from it, and a
 * paragraph started by Enter at a style paragraph's start or end does not
 * take it; Enter in its middle does nothing. The widget is a host element
 * only: the editor's React tree renders the thumbnail into it through a
 * portal, so the tooltip and the style list sit under the same providers as
 * the rest of the panel.
 */
import { combineTransactionSteps, Extension } from '@tiptap/core';
import type { Node as PmNode } from '@tiptap/pm/model';
import { Plugin, Selection, TextSelection, type EditorState, type Transaction } from '@tiptap/pm/state';
import { Decoration, DecorationSet, type EditorView } from '@tiptap/pm/view';
import { SuggestionPluginKey } from '@tiptap/suggestion';

import { readTemplateStyle, TEMPLATE_STYLE_ATTR, templateStyleEdited, type TemplateStyleRecord } from '@breatic/shared';

import { ySyncPluginKey } from '@web/features/collab-editor/collab-plugin-keys';
import { MACHINE_EDIT_META } from '@web/features/reference-mention/reference-mention-local-input';

/** One thumbnail host on screen and the record it shows. */
export interface StyleThumbHost {
  element: HTMLElement;
  record: TemplateStyleRecord;
  /** Whether the style paragraph's words are no longer the record's. */
  edited: boolean;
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
   * Sets whether a template's style paragraph shows as edited, on its host.
   * @param template - The template.
   * @param edited - Whether its words are no longer the record's.
   */
  markEdited(template: string, edited: boolean): void {
    if (!this.hosts.some((one) => one.record.template === template && one.edited !== edited)) return;
    this.hosts = this.hosts.map((one) => (one.record.template === template ? { ...one, edited } : one));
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
 * A paragraph's words, when it holds nothing but words.
 * @param node - The paragraph.
 * @returns Its words, or null when it holds a reference or anything else besides words.
 */
function paragraphWords(node: PmNode): string | null {
  let plain = true;
  node.forEach((child) => {
    if (!child.isText) plain = false;
  });
  return plain ? node.textContent : null;
}

/**
 * The top-level paragraphs reaching into a place: a style paragraph's place
 * after the user's input holds what became of it, and a paragraph joined to
 * it reaches past the place's end.
 * @param doc - The document.
 * @param from - Where the place starts.
 * @param to - Where it ends.
 * @returns The paragraphs, with their positions, in order.
 */
function paragraphsIn(doc: PmNode, from: number, to: number): { pos: number; node: PmNode }[] {
  const out: { pos: number; node: PmNode }[] = [];
  doc.forEach((node, pos) => {
    if (node.type.name === 'paragraph' && pos < to && pos + node.nodeSize > from) out.push({ pos, node });
  });
  return out;
}

/**
 * Makes the paragraphs one style paragraph's input left in its place one
 * paragraph again: empty ones at either end are plain paragraphs (an Enter at
 * its start or end left them), the rest are joined into one holding the
 * record, a space where each paragraph broke, as a single-line field takes
 * pasted lines. Each join removes only the break between two paragraphs, so
 * the caret stays where the input put it.
 * @param tr - The transaction to write into.
 * @param found - The paragraphs, in order, each right after the one before.
 * @param record - The style paragraph's record.
 */
function joinAgain(tr: Transaction, found: { pos: number; node: PmNode }[], record: TemplateStyleRecord): void {
  let first = 0;
  let last = found.length - 1;
  while (first <= last && found[first]?.node.content.size === 0) first += 1;
  while (last >= first && found[last]?.node.content.size === 0) last -= 1;
  for (const [at, { pos, node }] of found.entries()) {
    if ((at < first || at > last) && node.attrs[TEMPLATE_STYLE_ATTR] !== null) tr.setNodeAttribute(pos, TEMPLATE_STYLE_ATTR, null);
  }
  const head = found[first];
  if (head === undefined || first > last) return;
  // From the end, so each join leaves the breaks before it where they are.
  for (let at = last; at > first; at -= 1) {
    const brk = found[at]?.pos;
    if (brk === undefined) continue;
    tr.join(brk);
    tr.insert(brk - 1, tr.doc.type.schema.text(' '));
  }
  // A head holding a record keeps it, as ProseMirror's join keeps the earlier paragraph's attributes.
  if (readTemplateStyle(head.node.attrs[TEMPLATE_STYLE_ATTR]) === null) tr.setNodeAttribute(head.pos, TEMPLATE_STYLE_ATTR, record);
}

/**
 * Keeps each style paragraph one paragraph through the user's input (design
 * 4.1): each one held before is followed through the input's steps, and the
 * paragraphs its place now holds are joined back into one. A paragraph
 * holding a record outside every such place (a copy carried out of a style
 * paragraph) is plain words, and a style paragraph left empty is no style.
 * @param transactions - The user's input.
 * @param before - The state before it.
 * @param after - The state after it.
 * @returns The transaction to append, or null when there is nothing to write.
 */
function keepWhole(transactions: readonly Transaction[], before: EditorState, after: EditorState): Transaction | null {
  const held = styleParagraphs(before.doc);
  if (held.length === 0 && styleParagraphs(after.doc).length === 0) return null;
  const tr = after.tr;
  const { mapping } = combineTransactionSteps(before.doc, [...transactions]);
  const places = held.map(({ pos, node, record }) => ({ from: mapping.map(pos, 1), to: mapping.map(pos + node.nodeSize, -1), record }));
  // From the end, so a join leaves the places before it where they are.
  for (const { from, to, record } of [...places].sort((one, other) => other.from - one.from)) {
    const found = paragraphsIn(tr.doc, from, to);
    if (found.length > 1) joinAgain(tr, found, record);
  }
  const kept = places.map(({ from, to }) => ({ from: tr.mapping.map(from, 1), to: tr.mapping.map(to, -1) }));
  for (const { pos, node } of styleParagraphs(tr.doc)) {
    if (!kept.some(({ from, to }) => pos < to && pos + node.nodeSize > from)) tr.setNodeAttribute(pos, TEMPLATE_STYLE_ATTR, null);
  }
  dropEmpty(tr);
  return tr.docChanged ? tr : null;
}

/**
 * Takes the record off every style paragraph left empty.
 * @param tr - The transaction to write into.
 * @returns The same transaction.
 */
function dropEmpty(tr: Transaction): Transaction {
  for (const { pos, node } of styleParagraphs(tr.doc)) {
    if (node.content.size === 0) tr.setNodeAttribute(pos, TEMPLATE_STYLE_ATTR, null);
  }
  return tr;
}

/**
 * Whether each template's style paragraph is edited, read at the first one,
 * should a collaborator's or an old page's write leave two.
 * @param doc - The document.
 * @returns Edited by template.
 */
function editedByTemplate(doc: PmNode): Map<string, boolean> {
  const out = new Map<string, boolean>();
  for (const { node, record } of styleParagraphs(doc)) {
    if (!out.has(record.template)) out.set(record.template, templateStyleEdited(record, paragraphWords(node)));
  }
  return out;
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
 * record are its style paragraph together (a collaborator's or an old page's
 * write can leave two),
 * tinted each, with one thumbnail at the head of the first.
 * @param doc - The document.
 * @param hosts - Where each widget's host is registered.
 * @returns The decorations.
 */
function thumbnails(doc: PmNode, hosts: StyleThumbHostRegistry): DecorationSet {
  const headed = new Set<string>();
  const edited = editedByTemplate(doc);
  return DecorationSet.create(
    doc,
    styleParagraphs(doc).flatMap(({ pos, node, record }) => {
      // The style paragraph is tinted, with a line on the side it starts at (the approved demo's second option).
      const tint = Decoration.node(pos, pos + node.nodeSize, { class: 'rounded-content-xs border-s border-status-info bg-status-info-bg px-1' });
      if (headed.has(record.template)) return [tint];
      headed.add(record.template);
      return [
        tint,
        Decoration.widget(
          pos + 1,
          () => {
            const element = document.createElement('span');
            element.contentEditable = 'false';
            element.className = 'template-style-thumb-host me-1.5';
            hosts.add({ element, record, edited: edited.get(record.template) === true });
            return element;
          },
          {
            side: -1,
            // The edited mark is the host's to update: typing, composing included, never draws the widget anew.
            key: `template-style:${record.template}:${record.set}:${record.style}:${record.part}:${record.words}`,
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

/**
 * Whether a paragraph holds a valid style record.
 * @param node - The paragraph.
 * @returns True for a style paragraph.
 */
function isStyleParagraph(node: PmNode): boolean {
  return node.type.name === 'paragraph' && readTemplateStyle(node.attrs[TEMPLATE_STYLE_ATTR]) !== null;
}

/** The template style record on every paragraph, its thumbnail and its edited mark, and the style paragraph kept whole. */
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
  addKeyboardShortcuts() {
    return {
      // A style paragraph is one line (design 4.1): Enter starts a paragraph
      // before or after it from its start or end, and does nothing in its
      // middle or over a selection in it. An open `@` list takes Enter first,
      // as on a dialogue line (dialogue-line.tsx).
      Enter: ({ editor }) => {
        if ((SuggestionPluginKey.getState(editor.state) as { active?: boolean } | undefined)?.active === true) return false;
        const { selection } = editor.state;
        const { $from, $to } = selection;
        if (!isStyleParagraph($from.parent) && !isStyleParagraph($to.parent)) return false;
        return !(selection.empty && ($from.parentOffset === 0 || $from.parentOffset === $from.parent.content.size));
      },
    };
  },
  addProseMirrorPlugins() {
    const { hosts } = this.options;
    let live: EditorView | null = null;
    let pending: ReturnType<typeof setTimeout> | undefined;
    return [
      new Plugin({
        props: {
          decorations: (state) => thumbnails(state.doc, hosts),
          handleDOMEvents: {
            compositionend: (view) => {
              clearTimeout(pending);
              // The composed words are in once the event's own dispatch is done. An input method
              // that emptied the style paragraph may send nothing more, so its record goes here,
              // in the composition's undo step.
              pending = setTimeout(() => {
                if (view.isDestroyed || view.composing) return;
                const tr = dropEmpty(view.state.tr);
                if (tr.docChanged) view.dispatch(tr);
              }, 0);
              return false;
            },
          },
        },
        appendTransaction: (transactions, before, after) => {
          // Changing a paragraph's attribute draws the paragraph anew, which would break an input method's composition.
          if (!transactions.some(isUserInput) || live?.composing === true) return null;
          return keepWhole(transactions, before, after);
        },
        view: (view) => {
          live = view;
          return {
            update: (updated, previous) => {
              if (updated.state.doc === previous.doc) return;
              for (const [template, edited] of editedByTemplate(updated.state.doc)) hosts.markEdited(template, edited);
            },
            destroy: () => clearTimeout(pending),
          };
        },
      }),
    ];
  },
});
