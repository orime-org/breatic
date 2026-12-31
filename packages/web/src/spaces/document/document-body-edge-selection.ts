// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * A selection that reaches past the first or last block of the body (#124, A6).
 *
 * A range selection in ProseMirror is a `TextSelection`, and its ends have to
 * sit in text: `TextSelection.between` (prosemirror-state 1.4.4
 * `selection.ts:287-305`) pulls any other end back to the nearest text. When
 * the last block is a divider, a fallback block or an empty line, nothing
 * after it is text, so a drag or Shift+Down past the end can never take it in.
 * Framer and prosemirror-tables answer the same limit with their own Selection
 * subclass; this is that shape. Exactly one end sits on an edge of the body
 * and the other is a text position. The edges are inside the first and last
 * root blocks — before the first one's content, after everything in the last
 * one, nested blocks included — because BlockNote reads the block a selection
 * is in off its ends (`getTextCursorPosition`, its Enter and Tab handlers) and
 * finds none for a position between blocks.
 */

import { createExtension } from '@blocknote/core';
import type { Node, ResolvedPos, Slice } from '@tiptap/pm/model';
import { AllSelection, NodeSelection, Plugin, PluginKey, Selection, TextSelection, type Transaction } from '@tiptap/pm/state';
import { CellSelection } from '@tiptap/pm/tables';
import type { Mappable } from '@tiptap/pm/transform';
import type { EditorView } from '@tiptap/pm/view';

import { arrowGoesBack } from '@web/lib/reading-direction';
import { bodyEdgeAt, bodyEdgePos, type BodyEdge } from '@web/spaces/document/document-body-edge-pos';
import { DOC_COLUMN, holdsOneEmptyParagraph } from '@web/spaces/document/document-column-geometry';
import { replaceHeld, swapHeld, tableEdgeText } from '@web/spaces/document/document-table-leave-selection';
import { tableAround } from '@web/spaces/document/document-table-nodes';

export { bodyEdgeAt, bodyEdgePos, type BodyEdge };

/** Which end of the selection sits on the edge. */
type EdgeSide = 'anchor' | 'head';

/**
 * The position of the content node of the block at one end of the body: the
 * first root block's, or the last block's in document order, nested blocks
 * included. For a table, whose own node holds its rows, the table's node.
 * @param doc - The document.
 * @param edge - Which end.
 * @returns The position, or null in an empty body.
 */
export function bodyEdgeBlockPos(doc: Node, edge: BodyEdge): number | null {
  const group = doc.firstChild;
  if (!group || group.childCount === 0) return null;
  // A table holds its rows in its own node, which stands for the block.
  if (edge === 'start') return group.firstChild!.type.name === 'blockContainer' ? 2 : 1;
  let container = group.lastChild!;
  let pos = 1 + group.content.size - container.nodeSize;
  while (container.lastChild?.type.name === 'blockGroup') {
    const nested = container.lastChild;
    const groupPos = pos + container.nodeSize - 1 - nested.nodeSize;
    container = nested.lastChild!;
    pos = groupPos + nested.nodeSize - 1 - container.nodeSize;
  }
  return container.type.name === 'blockContainer' ? pos + 1 : pos;
}

/**
 * Whether the block at this end of the body can only be reached by a selection
 * that goes past it: a block without text, or an empty line of any kind. An
 * empty line holds one position, at its start, so a range ending on it never
 * takes it in.
 * @param doc - The document.
 * @param edge - Which end.
 * @returns True when a text selection cannot take that block in.
 */
export function bodyEdgeNeedsTakeover(doc: Node, edge: BodyEdge): boolean {
  const block = edgeBlock(doc, edge);
  return block !== null && (!block.node.isTextblock || block.node.content.size === 0);
}

/**
 * The content node of the block at one end of the body, and its position.
 * @param doc - The document.
 * @param edge - Which end.
 * @returns The block, or null in an empty body.
 */
function edgeBlock(doc: Node, edge: BodyEdge): { pos: number; node: Node } | null {
  const pos = bodyEdgeBlockPos(doc, edge);
  return pos === null ? null : { pos, node: doc.nodeAt(pos)! };
}

/**
 * The edge, when the block at that end needs one; otherwise the given position.
 * @param doc - The document.
 * @param edge - Which end.
 * @param otherwise - The position to give when that block is reachable as text.
 * @returns The position.
 */
function edgeOr(doc: Node, edge: BodyEdge, otherwise: number): number {
  return bodyEdgeNeedsTakeover(doc, edge) ? bodyEdgePos(doc, edge) : otherwise;
}

/**
 * The text position nearest to a position, looking one way first.
 * @param doc - The document.
 * @param pos - The position.
 * @param dir - The way to look first: -1 back, 1 forward.
 * @returns A position in text, or the position itself when there is no text.
 */
function textToward(doc: Node, pos: number, dir: 1 | -1): number {
  const $pos = doc.resolve(pos);
  if ($pos.parent.inlineContent) return pos;
  return (Selection.findFrom($pos, dir, true) ?? Selection.findFrom($pos, -dir, true))?.head ?? pos;
}

/**
 * The text position past a position in one direction; when there is no text
 * that way, the edge of the body there, if the block at that end needs one.
 * @param doc - The document.
 * @param pos - The position.
 * @param dir - Which way.
 * @param otherwise - What to give when there is neither: no text that way and
 *   no edge to take.
 * @returns The position.
 */
export function textOrEdge(doc: Node, pos: number, dir: 1 | -1, otherwise = pos): number {
  const $pos = doc.resolve(pos);
  if ($pos.parent.inlineContent) return pos;
  return Selection.findFrom($pos, dir, true)?.head ?? edgeOr(doc, dir < 0 ? 'start' : 'end', otherwise);
}

/**
 * The text position nearest to an edge of the body.
 * @param doc - The document.
 * @param edge - Which edge.
 * @returns A position in text, or the edge itself when the body holds no text.
 */
function textNearEdge(doc: Node, edge: BodyEdge): number {
  return textNear(doc, bodyEdgePos(doc, edge), edge);
}

/**
 * The text position nearest to a position, leaning towards the inside of the
 * body from the given edge.
 * @param doc - The document.
 * @param pos - The position.
 * @param edge - The edge the selection reaches, which decides the lean.
 * @returns A position in text, or the position itself when there is no text.
 */
function textNear(doc: Node, pos: number, edge: BodyEdge): number {
  return textToward(doc, pos, edge === 'end' ? -1 : 1);
}

/**
 * A range from a position to an edge of the body.
 */
class BodyEdgeSelectionClass extends Selection {
  /**
   * Builds the selection from its two resolved ends.
   * @param $anchor - The anchor.
   * @param $head - The head.
   */
  private constructor($anchor: ResolvedPos, $head: ResolvedPos) {
    super($anchor, $head);
  }

  /**
   * A selection whose head is on an edge and whose anchor is a text position.
   * @param doc - The document.
   * @param anchor - The anchor.
   * @param edge - The edge the head sits on.
   * @returns The selection.
   */
  static create(doc: Node, anchor: number, edge: BodyEdge): BodyEdgeSelectionClass {
    return BodyEdgeSelectionClass.build(doc, 'head', edge, anchor);
  }

  /**
   * A selection whose anchor is on an edge and whose head is a text position.
   * @param doc - The document.
   * @param edge - The edge the anchor sits on.
   * @param head - The head.
   * @returns The selection.
   */
  static fromEdge(doc: Node, edge: BodyEdge, head: number): BodyEdgeSelectionClass {
    return BodyEdgeSelectionClass.build(doc, 'anchor', edge, head);
  }

  /**
   * Builds the selection with one end on an edge and the other in text.
   * @param doc - The document.
   * @param side - Which end sits on the edge.
   * @param edge - Which edge.
   * @param other - The other end, put into text.
   * @returns The selection.
   */
  private static build(doc: Node, side: EdgeSide, edge: BodyEdge, other: number): BodyEdgeSelectionClass {
    const $edge = doc.resolve(bodyEdgePos(doc, edge));
    const $other = doc.resolve(textNear(doc, other, edge));
    return side === 'head'
      ? new BodyEdgeSelectionClass($other, $edge)
      : new BodyEdgeSelectionClass($edge, $other);
  }

  /**
   * Which end sits on the edge, and which edge.
   * @returns The side and the edge.
   */
  private edgeOf(): { side: EdgeSide; edge: BodyEdge; other: number } {
    const doc = this.$head.doc;
    const headEdge = bodyEdgeAt(doc, this.head);
    if (headEdge !== null) return { side: 'head', edge: headEdge, other: this.anchor };
    return { side: 'anchor', edge: bodyEdgeAt(doc, this.anchor)!, other: this.head };
  }

  /**
   * Replaces the selection, a table its end in text stands in whole
   * (inner#1619 T14): cutting, Enter and a drag's move delete it this way.
   * @param tr - The transaction.
   * @param content - What goes in its place.
   */
  override replace(tr: Transaction, content?: Slice): void {
    if (!replaceHeld(this, tr, content, bodyEdgeBetween)) super.replace(tr, content);
  }

  /**
   * Replaces the selection with a node, a table its end in text stands in whole.
   * @param tr - The transaction.
   * @param node - The node.
   */
  override replaceWith(tr: Transaction, node: Node): void {
    if (!replaceHeld(this, tr, node, bodyEdgeBetween)) super.replaceWith(tr, node);
  }

  /**
   * Takes the selection away for what comes in its place, the caret left
   * where a typed letter lands: a letter put in, then taken out again, so
   * that no other way in works out a place of its own.
   * @param tr - The transaction.
   */
  makeWay(tr: Transaction): void {
    tr.insertText('x');
    const at = tr.selection.head;
    tr.delete(at - 1, at);
    // A column left with its empty line only has no id, or the repair would
    // take it as an emptied one (as `takeAcross` in `document-column-span-selection.ts`).
    const { $head } = tr.selection;
    for (let depth = $head.depth; depth > 0; depth -= 1) {
      const node = $head.node(depth);
      if (node.type.name === DOC_COLUMN && holdsOneEmptyParagraph(node)) tr.setNodeAttribute($head.before(depth), 'id', null);
    }
  }

  /**
   * Turns a table its end in text stands in into an empty line.
   * @param tr - The transaction.
   * @returns The selection over what is left, or null when it takes no table whole.
   */
  swapTables(tr: Transaction): Selection | null {
    return swapHeld(this, tr, bodyEdgeBetween);
  }

  /**
   * The same selection with its text end, when it stands in a table, on that
   * table's words farthest from the edge: the selection takes the table whole
   * (inner#1619 T14), and its range then holds every word of it.
   * @returns That selection, or null when the text end is outside any table or already there.
   */
  wholeTables(): Selection | null {
    const { side, edge, other } = this.edgeOf();
    const doc = this.$head.doc;
    const table = tableAround(doc.resolve(other));
    if (table === null) return null;
    const outer = tableEdgeText(doc, table, edge === 'end' ? -1 : 1);
    return outer === other ? null : BodyEdgeSelectionClass.build(doc, side, edge, outer);
  }

  /**
   * Maps the text end; the edge end stays on the same edge of the new document.
   * @param doc - The document after the change.
   * @param mapping - The change.
   * @returns The mapped selection.
   */
  map(doc: Node, mapping: Mappable): Selection {
    const { side, edge, other } = this.edgeOf();
    return BodyEdgeSelectionClass.build(doc, side, edge, mapping.map(other));
  }

  /**
   * Whether another selection is the same one.
   * @param other - The other selection.
   * @returns True for a body-edge selection with the same ends.
   */
  eq(other: Selection): boolean {
    return other instanceof BodyEdgeSelectionClass && other.anchor === this.anchor && other.head === this.head;
  }

  /**
   * The JSON form.
   * @returns `{ type, anchor, head }`.
   */
  toJSON(): { type: string; anchor: number; head: number } {
    return { type: 'bodyEdge', anchor: this.anchor, head: this.head };
  }

  /**
   * Reads the JSON form back. The end on an edge stays there; the other end is
   * put back into text, since a co-editor may have removed the block it was in.
   * @param doc - The document.
   * @param json - The JSON form.
   * @param json.anchor - The anchor.
   * @param json.head - The head.
   * @returns The selection: a caret beside the edge when both ends are the same
   *   edge, the whole document when they are the two edges.
   * @throws {RangeError} When neither end is an edge of the body.
   */
  static fromJSON(doc: Node, json: { anchor: number; head: number }): Selection {
    if (bodyEdgeAt(doc, json.anchor) === null && bodyEdgeAt(doc, json.head) === null) {
      throw new RangeError('Invalid input for BodyEdgeSelectionClass.fromJSON');
    }
    return bodyEdgeBetween(doc, json.anchor, json.head);
  }

  /**
   * A bookmark that comes back as the same class.
   * @returns The bookmark.
   */
  getBookmark(): BodyEdgeBookmark {
    const { side, edge, other } = this.edgeOf();
    return new BodyEdgeBookmark(side, edge, other);
  }
}

/**
 * The key the registered class is kept under. ProseMirror keeps one registry of
 * selection classes per loaded `prosemirror-state`, and registering an id twice
 * throws. This module can be evaluated more than once against the same
 * registry (hot reload, one test worker running several files), so the first
 * class registered is kept on `Selection` itself and every later evaluation
 * uses that one: one registry entry, one class for `instanceof`.
 */
const REGISTERED = Symbol.for('breatic.document.bodyEdgeSelection');

/** `Selection`, seen as the holder of the registered class. */
const holder = Selection as unknown as { [REGISTERED]?: typeof BodyEdgeSelectionClass };
if (holder[REGISTERED] === undefined) {
  holder[REGISTERED] = BodyEdgeSelectionClass;
  Selection.jsonID('bodyEdge', BodyEdgeSelectionClass);
}

/** The selection class, as registered with ProseMirror. */
export const BodyEdgeSelection = holder[REGISTERED];

/** The bookmark of a {@link BodyEdgeSelection}. */
class BodyEdgeBookmark {
  /**
   * Stores the edge and the text end.
   * @param side - Which end sits on the edge.
   * @param edge - Which edge.
   * @param other - The text end.
   */
  constructor(
    private readonly side: EdgeSide,
    private readonly edge: BodyEdge,
    private readonly other: number,
  ) {}

  /**
   * Maps the text end.
   * @param mapping - The change.
   * @returns The mapped bookmark.
   */
  map(mapping: Mappable): BodyEdgeBookmark {
    return new BodyEdgeBookmark(this.side, this.edge, mapping.map(this.other));
  }

  /**
   * Resolves the bookmark in a document.
   * @param doc - The document.
   * @returns The selection.
   */
  resolve(doc: Node): Selection {
    return this.side === 'head'
      ? BodyEdgeSelection.create(doc, this.other, this.edge)
      : BodyEdgeSelection.fromEdge(doc, this.edge, this.other);
  }
}

/**
 * A caret in the text nearest an edge of the body.
 * @param doc - The document.
 * @param edge - Which edge.
 * @returns A text caret, or the nearest selection of any kind when the body
 *   holds no text.
 */
function caretNear(doc: Node, edge: BodyEdge): Selection {
  const pos = textNearEdge(doc, edge);
  const $pos = doc.resolve(pos);
  return $pos.parent.inlineContent ? TextSelection.create(doc, pos) : Selection.near($pos, edge === 'end' ? -1 : 1);
}

/**
 * The selection from one position to another, either of which may be an edge
 * of the body.
 * @param doc - The document.
 * @param anchor - The anchor.
 * @param head - The head.
 * @returns A text selection when neither end is an edge; a
 *   {@link BodyEdgeSelection} when one is; a caret beside the edge when both
 *   are the same edge; the whole document when they are the two edges.
 */
export function bodyEdgeBetween(doc: Node, anchor: number, head: number): Selection {
  const anchorEdge = bodyEdgeAt(doc, anchor);
  const headEdge = bodyEdgeAt(doc, head);
  if (anchorEdge !== null && headEdge !== null) {
    return anchorEdge === headEdge ? caretNear(doc, anchorEdge) : new AllSelection(doc);
  }
  if (anchorEdge !== null) return BodyEdgeSelection.fromEdge(doc, anchorEdge, head);
  if (headEdge !== null) return BodyEdgeSelection.create(doc, anchor, headEdge);
  return TextSelection.between(doc.resolve(anchor), doc.resolve(head));
}

/**
 * The ends of a selection moved into the nearest text, for whoever places
 * something at an end: the text bar, a collaborator's caret (drawn at the
 * head, y-prosemirror `cursor-plugin.js:106-118`), the caret a closing panel
 * leaves. Two kinds of end sit outside any line of text: an edge of the body,
 * inside a block but outside its content; and an end of a selection of table
 * cells, which is the position before a cell, between two cells. The latter
 * moves to the start of its cell's text.
 * @param selection - The selection.
 * @returns Its anchor and head, each in text or where it was.
 */
export function textEnds(selection: Selection): { anchor: number; head: number } {
  if (selection instanceof CellSelection) {
    // The first place text can sit in each end cell.
    const doc = selection.$anchorCell.doc;
    /**
     * Where text starts in a cell.
     * @param cellPos - The position before the cell.
     * @returns The first text position inside it.
     */
    const textIn = (cellPos: number): number =>
      Selection.findFrom(doc.resolve(cellPos + 1), 1, true)?.from ?? cellPos + 1;
    return { anchor: textIn(selection.$anchorCell.pos), head: textIn(selection.$headCell.pos) };
  }
  if (!(selection instanceof BodyEdgeSelection)) return { anchor: selection.anchor, head: selection.head };
  const doc = selection.$head.doc;
  /**
   * Moves a position on an edge into the nearest text.
   * @param pos - The position.
   * @returns The text position, or the position itself when it is no edge.
   */
  const intoText = (pos: number): number => {
    const edge = bodyEdgeAt(doc, pos);
    return edge === null ? pos : textNearEdge(doc, edge);
  };
  return { anchor: intoText(selection.anchor), head: intoText(selection.head) };
}

/**
 * A caret at one end of a selection, in the nearest text when that end is an
 * edge of the body: where plain Left and Right leave an edge selection, and
 * where a panel acting on a selection drops it when it closes (its end).
 * @param selection - The selection.
 * @param dir - Which end: -1 its start, 1 its end.
 * @returns A text caret.
 */
export function caretAt(selection: Selection, dir: 1 | -1): Selection {
  if (selection instanceof CellSelection) {
    // The first cell in the document's order opens the selection and the last
    // one closes it, whichever corner it was dragged from; the ranges come
    // head cell first. Each range's ends sit on its cell's content edges, so
    // the caret is searched for inward, into that cell.
    const edges = selection.ranges.map((range) => (dir < 0 ? range.$from : range.$to));
    const edge = edges.reduce((best, $pos) => ((dir < 0 ? $pos.pos < best.pos : $pos.pos > best.pos) ? $pos : best));
    return Selection.near(edge, dir < 0 ? 1 : -1);
  }
  const { anchor, head } = textEnds(selection);
  return TextSelection.create(selection.$head.doc, (dir < 0 ? Math.min : Math.max)(anchor, head));
}

/**
 * The selection that extends from an anchor to an edge of the body.
 * @param doc - The document.
 * @param anchor - The anchor.
 * @param edge - The edge to reach.
 * @returns See {@link bodyEdgeBetween}.
 */
export function extendToBodyEdge(doc: Node, anchor: number, edge: BodyEdge): Selection {
  return bodyEdgeBetween(doc, anchor, bodyEdgePos(doc, edge));
}

/** Where the pointer is: over the body, or past the block at one of its ends. */
export type PointerZone = 'body' | BodyEdge;

/** A drag the pointer plugin is following. */
interface EdgeDrag {
  /** Where it was pressed. */
  readonly press: PointerZone;
  /** The anchor the selection keeps. */
  readonly anchor: number;
  /** Whether the selection is this plugin's: the pointer has left where it was pressed, or a Shift+click was taken. */
  readonly left: boolean;
}

/**
 * The selection a drag gives (design §5.10.3, the press × pointer table).
 * @param doc - The document.
 * @param drag - The drag.
 * @param zone - Where the pointer is now.
 * @param pointer - The document position under the pointer, when it is over
 *   the body; null when there is none.
 * @returns The selection, or null to leave it to ProseMirror and the browser.
 */
export function dragSelection(doc: Node, drag: EdgeDrag, zone: PointerZone, pointer: number | null): Selection | null {
  if (zone !== 'body') {
    if (drag.press === zone && !drag.left) return null;
    return extendToBodyEdge(doc, drag.anchor, zone);
  }
  if (drag.press === 'body' && !drag.left) return null;
  if (pointer === null) return null;
  // A point over a block without text reads as a position beside it; carry it
  // on past the block, so the block the pointer is on is held.
  return bodyEdgeBetween(doc, drag.anchor, textOrEdge(doc, pointer, pointer >= drag.anchor ? 1 : -1));
}

/**
 * Which edge a position the page reported stands for. The page can only say
 * "past the last block" as the position between blocks — the edge this module
 * writes, `size - 2`, reads back from the page as `size - 1` (measured,
 * probe15), since BlockNote's block element is not the block's content
 * element — so both the model's edge and the one beside it outside the block
 * count. Only an edge whose block a text selection cannot reach counts: past a
 * last block with words the browser's own range is right.
 * @param doc - The document.
 * @param pos - The position the page reported.
 * @returns The edge, or null.
 */
function pageEdgeAt(doc: Node, pos: number): BodyEdge | null {
  const edge =
    bodyEdgeAt(doc, pos) ?? (pos === 1 ? 'start' : pos === doc.content.size - 1 ? 'end' : null);
  return edge !== null && bodyEdgeNeedsTakeover(doc, edge) ? edge : null;
}

/**
 * Keeps an end that sits on an edge when the browser's range is read back
 * (design §5.10.5): after a drag that anchored past the last block, a
 * Shift+key the browser handles (Shift+Option+arrow, Shift+Home/End) extends
 * the browser's range from there, and `TextSelection.between` would pull that
 * end back into text.
 * @param _view - The view.
 * @param $anchor - The browser's anchor.
 * @param $head - The browser's head.
 * @returns The selection, or null when the range is collapsed or neither end
 *   is an edge {@link pageEdgeAt} counts.
 */
function readBackAtEdge(_view: EditorView, $anchor: ResolvedPos, $head: ResolvedPos): Selection | null {
  // A drop asks with the positions of the document it is building, before
  // the view holds it.
  const doc = $anchor.doc;
  if ($anchor.pos === $head.pos) return null;
  const anchorEdge = pageEdgeAt(doc, $anchor.pos);
  const headEdge = pageEdgeAt(doc, $head.pos);
  if (anchorEdge === null && headEdge === null) return null;
  const anchor = anchorEdge === null ? $anchor.pos : bodyEdgePos(doc, anchorEdge);
  const head = headEdge === null ? $head.pos : bodyEdgePos(doc, headEdge);
  return bodyEdgeBetween(doc, anchor, head);
}

/**
 * Whether a head is on the line of text nearest this edge, with the edge
 * block still outside the selection: the last line of the last text block for
 * the end, the first line of the first for the start. The head's own line is
 * measured from the page: `endOfTextblock` measures a range's `$from` going up
 * and its `$to` going down (prosemirror-view `endOfTextblockVertical`), and
 * asking it about a caret means swapping the view's state, which rewrites the
 * page's range and resets the column the browser keeps for vertical moves.
 * @param view - The view.
 * @param head - The head.
 * @param edge - Which edge.
 * @returns True when an arrow towards that edge has no text left to reach.
 */
function atLastLineTowards(view: EditorView, head: number, edge: BodyEdge): boolean {
  const { doc } = view.state;
  if (!bodyEdgeNeedsTakeover(doc, edge)) return false;
  const $head = doc.resolve(head);
  if (!$head.parent.isTextblock) return false;
  const dir = edge === 'end' ? 1 : -1;
  const beyond = doc.resolve(dir > 0 ? $head.after() : $head.before());
  if (Selection.findFrom(beyond, dir, true) !== null) return false;
  return headOnEdgeLine(view, head, dir);
}

/**
 * Whether a head in a text block is on that block's first line (going up) or
 * its last (going down), measured from the page at the head itself:
 * `endOfTextblock` measures a range's `$from` going up and its `$to` going
 * down (prosemirror-view `endOfTextblockVertical`).
 * @param view - The view.
 * @param head - The head, in a text block.
 * @param dir - -1 for the first line, 1 for the last.
 * @returns True when an arrow that way leaves the block.
 */
export function headOnEdgeLine(view: EditorView, head: number, dir: -1 | 1): boolean {
  const $head = view.state.doc.resolve(head);
  // At a line wrap the head's one position is both the end of a line and the
  // start of the next; it is read as the line further from the edge, so the
  // page moves it a line before the edge is taken. The block's own end is read
  // as the page lays it out: a block ending in a line break ends on the empty
  // line after it, which the head has still to reach.
  const caret = view.coordsAtPos(head, dir > 0 ? -1 : 1);
  const middle = (caret.top + caret.bottom) / 2;
  return dir > 0
    ? middle >= view.coordsAtPos($head.end()).top
    : middle <= view.coordsAtPos($head.start()).bottom;
}

/**
 * Which way an arrow goes in the text, and whether it goes by lines.
 * @param view - The view.
 * @param key - The key.
 * @returns The arrow's way, or null for any other key.
 */
function arrowOf(view: EditorView, key: string): { dir: 1 | -1; vertical: boolean } | null {
  if (key === 'ArrowUp' || key === 'ArrowDown') return { dir: key === 'ArrowUp' ? -1 : 1, vertical: true };
  if (key === 'ArrowLeft' || key === 'ArrowRight') return { dir: arrowGoesBack(view, key) ? -1 : 1, vertical: false };
  return null;
}

/**
 * The end of the body a selection that holds the whole document stands on:
 * the edge when the block there needs it, else the text nearest it.
 * @param doc - The document.
 * @param edge - Which end.
 * @returns The position.
 */
function wholeDocumentEnd(doc: Node, edge: BodyEdge): number {
  return edgeOr(doc, edge, textNearEdge(doc, edge));
}

/**
 * The anchor and head a selection is extended from (design §5.10.4): a
 * selection over the whole document runs from the start to the end, and a
 * selected block runs from the text behind it to the text past it in the
 * direction of the extension, so the block stays inside.
 * @param selection - The selection.
 * @param dir - Which way it is being extended.
 * @returns The two ends, or null for a selection that is extended from its own.
 */
export function extensionEnds(selection: Selection, dir: 1 | -1): { anchor: number; head: number } | null {
  const doc = selection.$head.doc;
  if (selection instanceof AllSelection) {
    return { anchor: wholeDocumentEnd(doc, 'start'), head: wholeDocumentEnd(doc, 'end') };
  }
  if (selection instanceof NodeSelection && !selection.node.isInline) {
    // The text behind the block and past it, or the edge where there is none.
    const [behind, past] = dir < 0 ? [selection.to, selection.from] : [selection.from, selection.to];
    return { anchor: textOrEdge(doc, behind, -dir as 1 | -1), head: textOrEdge(doc, past, dir) };
  }
  return null;
}

/** Splits a line into what a user sees as single characters. */
const GRAPHEMES = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

/**
 * The next position for a head in text, one character or one block along;
 * past the last text it is the edge, when the block there needs one. A
 * character is a grapheme, as the browser steps: an emoji spans two or more
 * positions. Inline nodes other than text hold one position and count as one
 * character.
 * @param doc - The document.
 * @param head - The head, in text.
 * @param dir - Which way.
 * @returns The position.
 */
function stepFrom(doc: Node, head: number, dir: 1 | -1): number {
  const $head = doc.resolve(head);
  const { parent, parentOffset } = $head;
  if (dir < 0 ? parentOffset > 0 : parentOffset < parent.content.size) {
    const line = GRAPHEMES.segment(parent.textBetween(0, parent.content.size, undefined, '\uFFFC'));
    const grapheme = line.containing(dir < 0 ? parentOffset - 1 : parentOffset)!;
    return head - parentOffset + grapheme.index + (dir < 0 ? 0 : grapheme.segment.length);
  }
  return textOrEdge(doc, dir < 0 ? $head.before() : $head.after(), dir, head);
}

/**
 * The text position a line up or down from a head in text, as the browser
 * lays the lines out: a caret put at the head and moved by a line
 * (`Selection.modify`). The browser does not extend a range anchored on the
 * start edge itself — that anchor stands on no line (probe25) — so a selection
 * with an end on an edge is moved here rather than left to it.
 * @param view - The view.
 * @param head - The head, in text.
 * @param dir - Which way.
 * @returns The position, or null when the page cannot move a caret by lines.
 */
function lineFrom(view: EditorView, head: number, dir: 1 | -1): number | null {
  const page = (view.root as Document).getSelection?.();
  if (!page || typeof page.modify !== 'function') return null;
  const { anchorNode, anchorOffset, focusNode, focusOffset } = page;
  const at = view.domAtPos(head);
  page.collapse(at.node, at.offset);
  page.modify('move', dir < 0 ? 'backward' : 'forward', 'line');
  const moved = page.focusNode && view.dom.contains(page.focusNode) ? view.posAtDOM(page.focusNode, page.focusOffset) : null;
  // Put the page's range back: ProseMirror reads it on the next selection
  // change, and a key that changes nothing dispatches nothing to overwrite it.
  if (anchorNode && focusNode) page.setBaseAndExtent(anchorNode, anchorOffset, focusNode, focusOffset);
  return moved === null ? null : textToward(view.state.doc, moved, dir);
}

/**
 * Which end of a text selection a vertical Shift+arrow moves, as the page
 * moves it. A range the user made with the mouse has no direction on macOS
 * (`Selection.direction` is `none`), and there Shift+Up moves its start and
 * Shift+Down its end, whichever end the drag began at (probe33, probe34); a
 * range with a direction moves its head.
 * @param view - The view.
 * @param dir - Which way the arrow goes.
 * @returns The end that stays and the end that moves.
 */
function movingEnds(view: EditorView, dir: 1 | -1): { anchor: number; head: number } {
  const { selection } = view.state;
  const page = (view.root as Document).getSelection?.() as (globalThis.Selection & { direction?: string }) | null;
  if (selection.empty || page?.direction !== 'none') return { anchor: selection.anchor, head: selection.head };
  return dir < 0 ? { anchor: selection.to, head: selection.from } : { anchor: selection.from, head: selection.to };
}

/**
 * The selection a Shift+arrow gives (design §5.10.4) on a selection reaching
 * past an end, the whole document or a selected block, which ProseMirror
 * would collapse or lose (prosemirror-view `capturekeys.ts:19-55`); and on a
 * text selection whose head has no text left that way.
 * @param view - The view.
 * @param arrow - The arrow's way.
 * @param arrow.dir - Back or on in the text.
 * @param arrow.vertical - Whether it goes by lines.
 * @returns The new selection, the current one when nothing changes, or null
 *   when the key is left to ProseMirror and the browser.
 */
function arrowOnEdge(view: EditorView, { dir, vertical }: { dir: 1 | -1; vertical: boolean }): Selection | null {
  const { doc, selection } = view.state;
  const edge: BodyEdge = dir > 0 ? 'end' : 'start';
  // The whole document already runs to the end; there is nothing past it.
  if (selection instanceof AllSelection && dir > 0) return selection;
  const swapped = extensionEnds(selection, dir);
  if (swapped !== null && selection instanceof NodeSelection) return bodyEdgeBetween(doc, swapped.anchor, swapped.head);
  if (swapped === null && !(selection instanceof BodyEdgeSelection)) {
    if (!vertical) return null;
    const { anchor: fixed, head: moving } = movingEnds(view, dir);
    return atLastLineTowards(view, moving, edge) ? extendToBodyEdge(doc, fixed, edge) : null;
  }
  const { anchor, head } = swapped ?? selection;
  const headEdge = bodyEdgeAt(doc, head);
  if (headEdge === edge) return selection;
  if (headEdge !== null) return bodyEdgeBetween(doc, anchor, textNear(doc, head, headEdge));
  if (!vertical) return bodyEdgeBetween(doc, anchor, stepFrom(doc, head, dir));
  if (atLastLineTowards(view, head, edge)) return extendToBodyEdge(doc, anchor, edge);
  const next = lineFrom(view, head, dir);
  return next === null ? null : bodyEdgeBetween(doc, anchor, next);
}

/**
 * The caret plain Left or Right leaves a selection reaching past an end at:
 * its start or its end, in text, as for any range.
 * @param selection - The selection.
 * @param arrow - The arrow's way.
 * @param arrow.dir - Back or on in the text.
 * @param arrow.vertical - Whether it goes by lines.
 * @returns The caret, or null when the key is left to ProseMirror.
 */
function collapseOnEdge(selection: Selection, { dir, vertical }: { dir: 1 | -1; vertical: boolean }): Selection | null {
  if (!(selection instanceof BodyEdgeSelection) || vertical) return null;
  return caretAt(selection, dir);
}

/**
 * Handles the arrows on selections ProseMirror does not move the way a range
 * moves (#124, A6), and Shift+arrows that reach an edge of the body.
 * @param view - The view.
 * @param event - The key press.
 * @returns True when the key was taken.
 */
function onKeyDown(view: EditorView, event: KeyboardEvent): boolean {
  if (event.metaKey || event.ctrlKey || event.altKey) return false;
  const arrow = arrowOf(view, event.key);
  if (arrow === null) return false;
  const next = event.shiftKey ? arrowOnEdge(view, arrow) : collapseOnEdge(view.state.selection, arrow);
  if (next === null) return false;
  if (!next.eq(view.state.selection)) view.dispatch(view.state.tr.setSelection(next).scrollIntoView());
  return true;
}

/**
 * The extension that lets the user's selection reach past the first or last
 * block of the body.
 * @returns The extension, for the assembly to register.
 */
export const documentBodyEdgeExtension = createExtension(() => {
  return {
    key: 'document-body-edge',
    prosemirrorPlugins: [
      new Plugin({
        key: new PluginKey('documentBodyEdge'),
        props: { handleKeyDown: onKeyDown, createSelectionBetween: readBackAtEdge },
      }),
    ],
  } as never;
});
