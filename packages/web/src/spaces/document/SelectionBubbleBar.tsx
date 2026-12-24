// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The bar that floats above a selection.
 *
 * It carries the commands whose object is the current selection or the block
 * it sits in. The ruling routes a command by that object (menu-system §9.1:
 * one object may have several entry points; what is forbidden is mixing
 * objects inside one carrier), so the block handle menu will legitimately
 * carry some of these same commands when it arrives. #112 built this carrier
 * with no command of its own; #902 started filling it (underline, inline
 * code), and the slices after it each bring their own.
 *
 * ## How it is positioned
 *
 * By `@floating-ui/react`'s `useFloating`, the same way the link panel is —
 * `strategy: 'absolute'`, mounted inside the body's scroller, recomputed by
 * `autoUpdate`. Five choices in it are ours rather than the library's
 * defaults:
 *
 * - **The anchor.** Not the selection's bounding box: over a `Mod-a` selection
 *   that box is the whole document, and the bar would sit above the first line
 *   however far it has scrolled away. A select-all anchors to the pointer,
 *   anything smaller to one of its own two ends — see {@link pickAnchorLine}.
 * - **The alignment.** `'top-start'`, because floating-ui only aligns to an
 *   edge when the placement carries `-start` or `-end` (`@floating-ui/core`
 *   `:49-51`) and the ruling asks for the bar's left edge on the selection's
 *   (the right ones right to left).
 * - **Which box decides "it does not fit".** The body's own visible area,
 *   named explicitly. `flip`'s default is the clipping ancestors (floating-ui
 *   `detectOverflow`) — measured 2026-08-22 those come out identical to the
 *   viewport on all four edges, because the 40px that used to separate them
 *   was the top bar and it is gone. Naming the box anyway keeps this
 *   independent of which ancestor happens to carry `overflow-hidden`, which is
 *   a detail of the workspace shell rather than of this bar.
 * - **The gap.** Part of the anchor rectangle (see {@link anchorRect}) rather
 *   than an `offset` middleware, so that `flip` decides with the gap already
 *   counted rather than before it exists.
 * - **When the side is decided.** Once, as the bar comes up, and it holds for
 *   as long as the bar stays up (E3, user 2026-08-26). `flip` picks the side
 *   on that first computation and is then left out of the middleware array.
 *
 * Nothing takes the bar away when its anchor scrolls out of the body: it hangs
 * inside the scroller, so the scroller's own overflow clips it, which is what
 * the link panel relies on too.
 *
 * ## The bar takes no focus
 *
 * The ruling (§5.2) keeps the whole bar out of the tab order: it floats ON TOP
 * of the body, and anything floating over the body that takes focus collides
 * with the body's own focus with no way to reconcile them. A plain div carries
 * no focusability to begin with, and a press on it is refused its default so
 * that focus does not move at all. The keyboard route to the commands it
 * carries is their shortcuts — `Mod-b` / `Mod-i` / `Mod-Shift-s` / `Mod-u` for
 * the marks, `Mod-e` for inline code, `Mod-Shift-8` / `Mod-Shift-7` /
 * `Mod-Shift-b` for the three the block type menu holds.
 */

import * as React from 'react';
import { posToDOMRect } from '@tiptap/core';

import { runsRightToLeft } from '@web/lib/reading-direction';
import {
  domElementOf,
  viewOf,
  type ViewedEditor,
} from '@web/spaces/document/document-editor-view';
import type { EditorView } from '@tiptap/pm/view';
import type { Node as ProseMirrorNode } from '@tiptap/pm/model';
import { AllSelection } from '@tiptap/pm/state';
import { CellSelection } from '@tiptap/pm/tables';
import { textEnds } from '@web/spaces/document/document-body-edge-selection';
import {
  FloatingPortal,
  useFloating,
  autoUpdate,
  flip,
  shift,
  type Placement,
  type VirtualElement,
} from '@floating-ui/react';


import { commentTool } from '@web/spaces/document/document-comment-entries';
import { holdsFormula, MATH_INLINE } from '@web/spaces/document/document-math';
import { addToAgentTool } from '@web/spaces/document/document-to-agent';
import { useTableFullscreen } from '@web/spaces/document/use-table-fullscreen';
import { mergeCellsTool } from '@web/spaces/document/document-table-tools';
import {
  BUBBLE_BAR_CLASS,
  ToolButton,
  type ToolDef,
} from '@web/spaces/document/document-tool-button';
import {
  BlockTypeSlot,
  AlignSlot,
  ColorSlot,
  AiSlot,
} from '@web/spaces/document/document-bubble-slots';
import {
  MARK_TOOLS,
  INLINE_TOOLS,
} from '@web/spaces/document/document-tools';
import { DocumentLinkPopover } from '@web/spaces/document/DocumentLinkPopover';
import { useDocumentProjectId } from '@web/spaces/document/document-project-context';
import { onEditorSettled, useEditorSnapshot } from '@web/spaces/document/use-editor-snapshot';
import { Separator } from '@web/components/ui/separator';
import { useEditRightResets } from '@web/lib/edit-right';
import { usePressKeepsFocus } from '@web/lib/use-press-keeps-focus';
import { cn } from '@web/lib/utils';
import { setBubbleBarUp, textBarsStandAside, useDocumentBars } from '@web/spaces/document/document-bars';
import { bodyFocusStore, bodyHolds, bodyLayerMark } from '@web/spaces/document/document-body-focus';

/** The document editor, as far as the bar needs to know. */
type BubbleEditor = ViewedEditor;

/** One run of controls, drawn between two separators. */
interface BubbleGroup {
  /** Names the separator drawn before this group. */
  key: string;
  tools: ToolDef[];
  /**
   * Tools drawn after the group's slot.
   *
   * The demo's order for the inline group is `link code A∨ comment`, and the
   * slot sits third — so a tool that belongs last cannot go in `tools`, which
   * is drawn before it.
   */
  after?: ToolDef[];
  /**
   * Controls that open a panel instead of running a command.
   *
   * A `ToolDef` runs one command when pressed; these own a panel and the state
   * that goes with it, which is a different shape and not one the eight
   * commands have any use for.
   */
  panels: React.ComponentType<{
    editor: BubbleEditor;
    onPanelOpenChange: (open: boolean) => void;
  }>[];
  /**
   * The slot that opens a menu on hover, for the groups that carry one.
   *
   * Its open state lives on the bar rather than on the slot, so that one is
   * open at a time (§5.3 I-7): the bar hands every slot the id that is open
   * and the setter, each compares.
   */
  slot?: React.ComponentType<{
    editor: BubbleEditor;
    container: HTMLElement | null;
    scroller: HTMLElement | null;
    openId: string | null;
    onOpenChange: (id: string, open: boolean) => void;
  }>;
  /**
   * Whether the slot belongs on the bar over a selection of table cells. Left
   * out, it does. A group left with nothing in it stands down, separator and
   * all.
   */
  slotOverCells?: boolean;
}

/**
 * The controls this carrier shows, in six groups split by five separators:
 * block type | alignment | bold italic strike underline | link inline-code
 * colour | add to Agent, AI | comment (user 2026-11-08: comment stands alone
 * at the far end, and the two that hand the words to a model sit together).
 *
 * Four groups hold a slot that opens a menu on hover; the three block commands
 * that used to sit flat in the first group live inside the block type menu,
 * which is where the demo draws them.
 */
const BUBBLE_GROUPS: BubbleGroup[] = [
  { key: 'blocks', tools: [], panels: [], slot: BlockTypeSlot },
  { key: 'align', tools: [], panels: [], slot: AlignSlot },
  { key: 'marks', tools: MARK_TOOLS, panels: [] },
  {
    key: 'inline',
    tools: INLINE_TOOLS,
    panels: [DocumentLinkPopover],
    slot: ColorSlot,
    after: [mergeCellsTool],
  },
  // The AI commands rewrite words, and a selection of several cells is not
  // words (inner#1860 design §5.2): Notion offers only its autofill over
  // cells, Word Copilot rewrites plain paragraphs only. Words selected inside
  // one cell are an ordinary text selection and keep the menu. Add to Agent
  // hands over cells as well, so the group stays.
  { key: 'ai', tools: [addToAgentTool], panels: [], slot: AiSlot, slotOverCells: false },
  { key: 'comment', tools: [commentTool], panels: [] },
];

/**
 * The entries a table open full screen leaves out (#1427 §5.1): both
 * need a panel the full-screen table covers, the comment panel and the Agent.
 */
const OUT_OF_FULLSCREEN: ReadonlySet<string> = new Set([addToAgentTool.id, commentTool.id]);

/** How far from the selection the bar sits, per the ruling's visual spec. */
const GAP_FROM_SELECTION_PX = 8;

/**
 * The line the bar sits against, for a selection that covers part of the body.
 *
 * One rule covers both ways such a selection gets made, because the head of a
 * selection IS the end the user is moving: dragging with the mouse, the head
 * is where the button came up; extending with the keyboard, it is the edge
 * being pushed. Anchor there whenever the user can see it, which is always
 * true of a drag — the pointer was on screen when it was released. Otherwise
 * fall back to `from`.
 *
 * `from` is the other end only in a FORWARD selection. ProseMirror defines
 * `from`/`to` as the min and max of anchor and head
 * (`prosemirror-state@1.4.4/dist/index.js:41`/`:45`), so dragging upward or
 * extending with Shift+Up gives `head === from` and the fallback re-measures
 * the same line. That is not a gap being papered over: when the anchored line
 * has left the body area the bar is meant to go away, and the scroller's own
 * overflow clips it there (see `middleware` below).
 *
 * Neither end being on screen is not this function's problem either: the bar
 * is meant to be gone by then, and the scroller's overflow is what takes it.
 * Neither Lexical, Slate, nor ProseMirror's own example hunts for a third
 * line the user can see.
 *
 * Lines rather than DOM rectangles, deliberately. `Range.getClientRects()`
 * hands back the BORDER BOX of any element the range wholly contains, so a
 * fully selected paragraph yields one tall rectangle instead of one per line.
 * `coordsAtPos` always yields a single line, whatever the range spans.
 *
 * A `TextSelection`'s two ends are inside text, so `coordsAtPos` answers a
 * real line box for them. It answers a zero-height separator instead at a
 * BLOCK BOUNDARY (`prosemirror-view@1.42.2/dist/index.js:618` collapses top
 * onto bottom there), which is where an `AllSelection`'s head sits. A
 * select-all reaching this far is answered by its pin before the call
 * ({@link bubbleAnchorRect}), so that reading stands only in the frames
 * between a pin being dropped and the bar being taken away with it.
 * @param view - The editor view to measure against.
 * @param bounds - The visible box of the body's scroll container.
 * @returns The anchored line's extent, in viewport coordinates.
 */
function pickAnchorLine(
  view: EditorView,
  bounds: DOMRect,
): { top: number; bottom: number } {
  // An end on an edge of the body sits outside any line, where the answer is the
  // zero-height separator described above; the nearest text stands in for it
  // (#124), the same place a collaborator's caret is drawn.
  const { anchor, head } = textEnds(view.state.selection);
  const from = Math.min(anchor, head);
  // `head` is always inside `[from, to]` — a selection defines them as the min
  // and max of its anchor and head — so the only question is whether it shows.
  const headLine = view.coordsAtPos(head);
  if (headLine.bottom > bounds.top && headLine.top < bounds.bottom) {
    return headLine;
  }
  return view.coordsAtPos(from);
}

/**
 * The box the selection occupies on screen.
 *
 * The live DOM range rather than `posToDOMRect`: that helper takes the min of
 * the two endpoints' x (`@tiptap/core` `dist/index.js:2443`), which over a
 * selection spanning several lines is neither endpoint's line nor the leftmost
 * edge the user sees — a middle line starting at the block edge is left out
 * of the sample entirely. The range's own bounding box covers every line.
 *
 * The range is in step with the editor's selection whenever the bar is up:
 * {@link isWarranted} refuses without `view.hasFocus()`, and the bar refuses
 * the focus change a press on it would cause (see the note further down), so
 * a bar on screen means an editor holding focus, which in turn means a live
 * DOM range that ProseMirror keeps synchronised with its own selection.
 * @param view - The editor view, for the fallback measurement.
 * @returns The selection's bounding box in viewport coordinates.
 */
function selectionBox(view: EditorView): DOMRect {
  const selection = view.dom.ownerDocument.defaultView?.getSelection();
  if (selection && selection.rangeCount > 0) {
    return selection.getRangeAt(0).getBoundingClientRect();
  }
  // No user path is known to reach this. Getting here needs the bar to be up
  // (so: focused editor, non-empty selection) while the document reports no
  // range at all — `getSelection()` is typed nullable and a detached document
  // returns null, but nothing in this app detaches one. It is the two calls
  // above having a value the type system does not promise, not a guard
  // against a scenario anyone could name.
  const { from, to } = view.state.selection;
  return posToDOMRect(view, from, to);
}

/**
 * A zero-width rectangle standing in for one line of text, grown by the gap.
 *
 * The gap belongs here rather than in an `offset` middleware because `flip`
 * runs first in the array below and would otherwise decide whether the bar
 * fits without knowing it needs 8px more than its own height. Growing the
 * anchor says the same thing in a form flip can see, and it says it on both
 * sides at once, so the gap comes out right whichever way the bar ends up.
 *
 * Zero width is not a shortcut: under `top-start` the floating x works out from
 * one edge of the reference — its left one, its right one right to left; the
 * width terms cancel (`@floating-ui/core@1.8.0` `computeCoordsFromPlacement`)
 * — so the caller gives that edge and the other would change no position. It would change one other thing: `flip` compares
 * reference and floating widths when picking which side to try first. `shift`
 * reads neither — it only clamps the floating element, and its implementation
 * never touches `rects.reference`.
 * @param left - The edge of the selection the bar lines up by, in viewport coordinates.
 * @param line - The anchored line's vertical extent, in viewport coordinates.
 * @param line.top - Its top edge.
 * @param line.bottom - Its bottom edge.
 * @returns The rectangle.
 */
function anchorRect(left: number, line: { top: number; bottom: number }): DOMRect {
  const top = line.top - GAP_FROM_SELECTION_PX;
  const bottom = line.bottom + GAP_FROM_SELECTION_PX;
  return new DOMRect(left, top, 0, bottom - top);
}

/** A pin: the point, plus the body area it was measured in. */
export interface BubblePin {
  x: number;
  y: number;
  area: DOMRect;
}

/**
 * Where a pin sits on screen now, given the body area's current box.
 *
 * Exported because the whole of the remapping rule lives here: a pin made in
 * one area and read in another is rescaled by the ratio between them, and two
 * degenerate cases refuse to divide.
 * @param pin - The pin, or null when nothing is pinned.
 * @param area - The body area's box right now.
 * @returns The screen point, or null when there is no pin.
 */
export function pinnedScreenPoint(
  pin: BubblePin | null,
  area: DOMRect,
): { x: number; y: number } | null {
  if (!pin) return null;
  // All four numbers, not just the two sizes: the ratio below reads `left`
  // and `top` as well, so an area that moved without resizing has to be
  // rescaled too or the bar stays behind where the body used to be.
  const unchanged =
    area.left === pin.area.left
    && area.top === pin.area.top
    && area.width === pin.area.width
    && area.height === pin.area.height;
  // Two operands, two different failures.
  //
  // The divisor is the OLD area — the box the point was placed in. It can be
  // degenerate: `isInside` accepts a rectangle collapsed to a single point,
  // and a pointer can only pass that test by sitting exactly on it, so the
  // numerator is zero too: `0 / 0` is NaN. A pin is never rewritten once made,
  // so that one is permanent.
  //
  // The NEW area is tested for a different reason. A zero there makes the
  // product zero, not NaN, and the bar would sit at the area's own corner for
  // that one frame — the next reading of a real size is correct again, because
  // this always maps from the original point. Momentary, not permanent, and
  // still worth not doing.
  const measurable =
    pin.area.width > 0 && pin.area.height > 0
    && area.width > 0 && area.height > 0;
  if (unchanged || !measurable) return { x: pin.x, y: pin.y };
  return {
    x: area.left + ((pin.x - pin.area.left) / pin.area.width) * area.width,
    y: area.top + ((pin.y - pin.area.top) / pin.area.height) * area.height,
  };
}

/**
 * Where the bar's anchor sits, as one rectangle.
 *
 * Exported because this is the whole anchoring decision in one place: which
 * line the bar hangs against, where the edge it lines up by goes, and the gap above it.
 * Tests call it rather than reaching into whatever positions the bar, so
 * changing the positioning engine does not take the anchoring coverage with it.
 * @param view - The editor view to measure against.
 * @param viewportBox - The body scroller's visible box.
 * @param pinned - The screen point a select-all is pinned to, or null.
 * @returns The anchor rectangle, or null while the selection is empty.
 */
export function bubbleAnchorRect(
  view: EditorView,
  viewportBox: DOMRect,
  pinned: { x: number; y: number } | null,
): DOMRect | null {
  if (view.state.selection.empty) return null;
  // A pinned point has no extent, so both edges of its "line" are the same
  // coordinate; the gap then gives it the shape a real line would have.
  if (pinned) return anchorRect(pinned.x, { top: pinned.y, bottom: pinned.y });
  // The two axes come from different places, and they have to. Vertically the
  // bar belongs to ONE line — the anchor. Horizontally the ruling asks for the
  // selection's left edge (its right one where the page runs right to left),
  // which is an edge of the box it occupies: the
  // anchor's own x is no such thing, and neither is `posToDOMRect`, which
  // samples only the two endpoints and so misses the block edge a middle line
  // starts at.
  const line = pickAnchorLine(view, viewportBox);
  const box = selectionBox(view);
  return anchorRect(runsRightToLeft(view.dom) ? box.right : box.left, line);
}

/**
 * Whether a range of the document holds any text at all.
 *
 * `doc.textBetween(from, to)` answers the same question by building the whole
 * string first, and this runs on every mouse event anywhere on the page: over
 * a select-all that string is the entire document, rebuilt each time. Walking
 * instead stops at the first text node it finds.
 * @param doc - The document node.
 * @param from - Range start.
 * @param to - Range end.
 * @returns True when at least one non-empty text node, or an inline formula
 *   with a source (inner#1423), lies in the range.
 */
export function hasTextIn(doc: ProseMirrorNode, from: number, to: number): boolean {
  // An empty range holds nothing, and `nodesBetween` would say otherwise: it
  // still visits the text node the position sits inside. Measured against
  // `textBetween(...).length > 0` over every (from, to) pair of ten document
  // shapes — that is the only disagreement between the two, and this removes
  // it, so the swap does not depend on the caller checking `selection.empty`
  // first (it does, but the function should not need it to).
  if (from >= to) return false;
  let found = false;
  doc.nodesBetween(from, to, (node) => {
    if (found) return false;
    // A block formula is a block without words, as a picture is (inner#1423 design §5.2).
    if ((node.isText && (node.text?.length ?? 0) > 0) || (node.type.name === MATH_INLINE && holdsFormula(node))) {
      found = true;
      return false;
    }
    return true;
  });
  return found;
}

/**
 * Whether a viewport coordinate falls inside a box.
 * @param point - A viewport coordinate.
 * @param point.x - Its horizontal position.
 * @param point.y - Its vertical position.
 * @param box - The box to test against.
 * @returns True when the point is within the box.
 */
function isInside(point: { x: number; y: number }, box: DOMRect): boolean {
  return (
    point.x >= box.left
    && point.x <= box.right
    && point.y >= box.top
    && point.y <= box.bottom
  );
}

interface SelectionBubbleBarProps {
  /** The editor this bar acts on. */
  editor: BubbleEditor;
  /**
   * The body scroller's viewport, which already holds the editor.
   *
   * The bar needs it in two places that admit no null — the portal it mounts
   * into and the box `flip` measures against.
   */
  viewport: HTMLElement;
  /**
   * True for a viewer or commenter. A viewer gets no bar at all.
   *
   * Not "rendered but disabled": this bar only appears because someone
   * selected text, and a bar whose every button is dead is nothing but noise
   * (ruling §3.3.1).
   */
  readOnly?: boolean;
  /**
   * Whether the user may comment. On a read-only body a Commenter still may
   * (inner#2291), and the bar then carries Comment alone. Defaults to
   * `!readOnly`.
   */
  mayComment?: boolean;
}

/**
 * Whether the page's selection starts and ends inside this view, the test
 * ProseMirror applies to a read-only view (`hasSelection` in prosemirror-view).
 * @param view - The editor view.
 * @returns True when both ends lie inside it.
 */
function selectionInside(view: EditorView): boolean {
  const range = view.dom.ownerDocument.getSelection();
  return range !== null && range.anchorNode !== null && range.focusNode !== null
    && view.dom.contains(range.anchorNode) && view.dom.contains(range.focusNode);
}

/**
 * The formatting bar that follows the selection.
 *
 * The viewport arrives as a prop from whoever mounted the editor, because that
 * is the only place it is known to exist. Resolving it here from the editor's
 * own element cannot work: the mount happens in the parent's effect and a
 * child's effect runs before its parent's, so this component would look while
 * the editor's DOM is still outside the scroller, find nothing, and never look
 * again — the bar would not appear at all.
 * @param root0 - Bar props.
 * @param root0.editor - The editor this bar acts on.
 * @param root0.viewport - The body scroller's viewport, holding the editor.
 * @param root0.readOnly - True for a viewer or commenter; the bar keeps only what they may do.
 * @param root0.mayComment - Whether the user may comment; a read-only bar then carries Comment alone.
 * @returns The bar, or null for a viewer.
 */
export function SelectionBubbleBar({
  editor,
  viewport,
  readOnly = false,
  mayComment = !readOnly,
}: SelectionBubbleBarProps): React.JSX.Element | null {
  // Remounted on each loss of the right, so a link address typed before it is dropped (inner#2291 design 7.2).
  const resets = useEditRightResets();
  if (readOnly && !mayComment) return null;
  return <BubbleBar key={resets} editor={editor} viewport={viewport} commentOnly={readOnly} />;
}

/**
 * The bar itself, once the scroller it lives against is known.
 * @param root0 - Bar props.
 * @param root0.editor - The editor this bar acts on.
 * @param root0.viewport - The body's visible box: what the anchor is judged
 *   against, what flip treats as its boundary, and what scrolling is watched on.
 * @param root0.commentOnly - Whether the bar carries Comment alone (a Commenter on a read-only body).
 * @returns The bar.
 */
function BubbleBar({
  editor,
  viewport,
  commentOnly,
}: {
  editor: BubbleEditor;
  viewport: HTMLElement;
  commentOnly: boolean;
}): React.JSX.Element | null {
  // The bar element, as state rather than only a ref: the four slots mount
  // their menus INSIDE it (`container`), and a ref is still null on the render
  // that creates the element. A menu that mounted with null went to `body`
  // instead, which put focus outside the bar's subtree, which took the bar off
  // the screen — measured, hovering a slot removed the whole bar.
  const [barEl, setBarEl] = React.useState<HTMLDivElement | null>(null);
  // A media block under the pointer owns the one bar the document shows
  // (`document-bars.ts`); this one steps aside, keeping its state, and is
  // back when the pointer leaves.
  const standingAside = textBarsStandAside(useDocumentBars(editor));
  const barRef = React.useRef<HTMLDivElement | null>(null);
  // Whether one of the bar's own overlays — a slot menu or the link panel — is
  // open. Read by `isWarranted`, written just below where both are tracked.
  const overlayOpenRef = React.useRef(false);
  // Whether the bar belongs on screen at all. Two paths write it: every
  // transaction (plus focus and blur), and the mouse-event path that pins a
  // select-all to the pointer — the latter carries no transaction of its own.
  const [warranted, setWarranted] = React.useState(false);
  // Which anchor the bar hangs off, as state so the render can read it: the
  // pointer when a select-all is pinned, a line of the selection otherwise.
  // The two want different coordinate systems (see `strategy` below), and
  // `useFloating` is called during the render.
  const [pinned, setPinned] = React.useState(false);
  const pointerRef = React.useRef<{ x: number; y: number } | null>(null);
  const pinnedRef = React.useRef<BubblePin | null>(null);
  // Whether the last transaction found a select-all, so the next one can tell
  // "the selection just became one" from "it already was". See `follow`.
  //
  // Seeded from the selection this bar is born looking at, not from `false`:
  // the ref's whole job is to say what the previous look found, and on the
  // first look that is whatever is there now. Hardcoding `false` would assert
  // something never measured. (Three ways of mounting this component with a
  // select-all already in place were tried and none of them holds: mounting
  // resets the selection each time. So this is not a fix for a reachable
  // defect — it is the initial value meaning what the name says.)
  const wasSelectAllRef = React.useRef(
    editor.prosemirrorState.selection instanceof AllSelection,
  );
  // Which controls the bar carries: a slot that does not act on table cells
  // stands down while cells are selected, an entry that hands the words to the
  // project needs a project, and a group left empty goes, separator and all.
  const overCells = useEditorSnapshot(
    editor,
    (current) => current.prosemirrorState.selection instanceof CellSelection,
  );
  const projectId = useDocumentProjectId();
  const fullscreen = useTableFullscreen(editor).table !== null;
  const groups = React.useMemo(
    () => BUBBLE_GROUPS.filter((group) => !commentOnly || group.key === 'comment').flatMap((group): BubbleGroup[] => {
      /**
       * The entries that can be on the bar here.
       * @param tools - A group's entries.
       * @returns Those that need no project, and the rest when there is one.
       */
      const placed = (tools: ToolDef[]): ToolDef[] =>
        tools.filter((tool) =>
          (tool.needsProject !== true || projectId !== null) && !(fullscreen && OUT_OF_FULLSCREEN.has(tool.id)));
      const slot = overCells && group.slotOverCells === false ? undefined : group.slot;
      const tools = placed(group.tools);
      const after = placed(group.after ?? []);
      if (slot === undefined && tools.length === 0 && after.length === 0 && group.panels.length === 0) return [];
      return [{ ...group, slot, tools, after }];
    }),
    [overCells, projectId, fullscreen, commentOnly],
  );

  /**
   * The conditions that hold whichever path is asking.
   *
   * Focus somewhere that counts, a selection that is not empty, text inside
   * it, and an editable editor. Both askers go through this — the transaction
   * path and the mouse-event path below. That path used to carry its own
   * shorter list and so put the bar up over an editor the user had already
   * left.
   *
   * The text condition asks what the selection HOLDS, not what class it is:
   * an `AllSelection` is not a `TextSelection`, and over an emptied document
   * it holds nothing a button on this bar could act on.
   *
   * The focus condition is the editor's focus and nothing else. It used to
   * also accept focus sitting inside the bar, from the days when the bar was
   * focusable; the bar now refuses the focus change a press would cause (see
   * the note further down), so that branch had no way left to be true.
   *
   * Takes the view rather than reading it off the editor. An editor that has
   * been unmounted answers every route to its view by raising rather than by
   * returning nothing, and the bar can outlive the editor by a frame when a
   * tab closes; {@link viewOf} is where that is absorbed.
   * @param view - The editor view the caller already holds.
   * @returns True when a bar is warranted at all.
   */
  const isWarranted = React.useCallback((view: EditorView): boolean => {
    const { doc, selection } = view.state;
    if (selection.empty) return false;
    // A Commenter's body is read-only and takes no focus. ProseMirror reads a
    // read-only view's selection while both its ends lie inside the view
    // (`hasSelection` in prosemirror-view), and the bar asks the same.
    if (commentOnly) return selectionInside(view) && hasTextIn(doc, selection.from, selection.to);
    if (!editor.isEditable) return false;
    // Focus first, then the text. Both answer in constant time now —
    // `hasTextIn` stops at the first text node — so this order is no longer
    // about cost; it is just the cheapest question asked first.
    //
    // An open overlay counts as the focus being where it should. The one that
    // needs this is the link panel: it holds an input and really does take the
    // focus. The menus refuse it in both directions
    // (`DocumentBubbleMenu.tsx`), so the body keeps it while one is down.
    //
    // The reading is OUR OWN STATE rather than the DOM's active element:
    // during a focus change the active element is `<body>` for the length of
    // the `blur`, and in a test environment with no layout the panel is not
    // focusable at all, so it stays `<body>` — measured both ways, reading the
    // DOM took the bar off screen the moment an overlay opened.
    // The body holds the focus, and the focus is in the editable element or in
    // one of the bar's own overlays (inner#1127, design 3.5.1): a press on
    // blank space lets the body go and the bar with it; the focus in another
    // of the body's layers — a row's menu — keeps the body but not the bar.
    if (!bodyHolds(view.state)) return false;
    if (!view.hasFocus() && !overlayOpenRef.current) return false;
    // Selected cells are something to act on even with no words in them: the
    // bar is where they are aligned, filled and merged (inner#1126 A9).
    if (selection instanceof CellSelection) return true;
    return hasTextIn(doc, selection.from, selection.to);
  }, [editor, commentOnly]);

  /**
   * Where the bar sits over a select-all, or null when it stays away.
   *
   * Pure: it reads the pin and never writes one. Pinning happens at the two
   * moments the ruling names and nowhere else — the transaction that makes
   * the selection a select-all, and a mouse event over the body. Keeping the
   * two apart is what makes "the pointer is only read at those moments" true.
   *
   * It used to store the rescaled point back, on the reasoning that ratios
   * would otherwise compound across resizes. They do not: this always maps
   * from the ORIGINAL point and the area it was placed in, so two resizes in
   * a row give the same answer as one straight to the final size, and with
   * one division instead of two.
   *
   * A pin survives a resize by moving with the body area rather than by
   * staying at fixed coordinates. Staying put is a rule about SCROLLING (user
   * 2026-08-20); a narrower window is a different event, and there the pin
   * keeps its relative place in the area. Fixed coordinates would leave the
   * bar outside the area, where the scroller's overflow clips it for good.
   * @returns The point the bar sits at, or null.
   */
  const pinnedPoint = React.useCallback((): { x: number; y: number } | null => {
    if (!(editor.prosemirrorState.selection instanceof AllSelection)) return null;
    return pinnedScreenPoint(pinnedRef.current, viewport.getBoundingClientRect());
  }, [editor, viewport]);

  /**
   * Pin the bar to the pointer, if there is a pointer inside the body area.
   *
   * Called only at the two moments the rule names. Answers whether there is
   * now a point to sit at, which is the same question `pinnedPoint` answers
   * afterwards.
   * @returns True when the bar has a place to be.
   */
  const pinToPointer = React.useCallback((): boolean => {
    if (!(editor.prosemirrorState.selection instanceof AllSelection)) return false;
    if (pinnedPoint()) return true;
    const pointer = pointerRef.current;
    if (!pointer) return false;
    const area = viewport.getBoundingClientRect();
    if (!isInside(pointer, area)) return false;
    pinnedRef.current = { ...pointer, area };
    return true;
  }, [editor, viewport, pinnedPoint]);

  React.useEffect(() => {
    /**
     * Pin at the moment the selection becomes a select-all, drop it when it
     * stops being one.
     *
     * Both acts ride on the transaction rather than on the question "should
     * the bar show". That question is asked again on every later transaction,
     * so a co-editor's keystroke arriving while the user's pointer has moved
     * would answer with wherever it moved to; and its first line returns on an
     * empty selection, which is the one transition the drop has to catch.
     */
    const follow = (): void => {
      const view = viewOf(editor);
      if (view === null) return;
      const isAll = view.state.selection instanceof AllSelection;
      // The ruling's FIRST moment is the INSTANT the selection becomes a
      // select-all, not every transaction that happens to find one.
      // Transactions arrive from everywhere: a co-editor's keystroke, the
      // editor regaining focus, an undo. Acting on all of them means the pin
      // is made from wherever the pointer last happened to be, at a moment
      // nobody asked about. Measured with a second Y.Doc over the wire: the
      // user select-alls with the pointer outside the body (no bar, right),
      // switches away, the pointer drifts across the text, a co-editor types,
      // the user comes back — and the bar appears at a spot they merely
      // passed over.
      const became = isAll && !wasSelectAllRef.current;
      wasSelectAllRef.current = isAll;
      if (!isAll) {
        pinnedRef.current = null;
        return;
      }
      if (!became) return;
      // Same order as the mouse path, for the same reason: pinning is a WRITE,
      // and a pin made while no bar is warranted would sit there waiting.
      if (!isWarranted(view)) return;
      pinToPointer();
    };
    return onEditorSettled(editor, follow);
  }, [editor, isWarranted, pinToPointer]);


  /**
   * Whether a bar belongs on screen right now.
   *
   * Read-only: it never pins. A select-all shows exactly when a pin already
   * exists, put there either by the transaction that made the selection a
   * select-all or by a mouse event over the body.
   *
   * The mouse-event path below reaches the same answer without coming through
   * here, and it has to: it runs on a pointer move, which carries no
   * transaction for the listener that calls this to hear. What it must not do
   * is state the rule a second time, and it does not: it calls the same
   * {@link isWarranted}, and then `pinToPointer`, whose true answer already
   * means "this is a select-all AND there is now a pin" — the second half of
   * the branch below.
   * @param root0 - The view to answer about.
   * @param root0.view - The editor view.
   * @returns True when the bar belongs on screen.
   */
  const shouldShow = React.useCallback(({
    view,
  }: {
    view: EditorView | null;
  }): boolean => {
    // No view means the editor has been unmounted out from under the bar,
    // which a tab closing does; there is nothing left to sit over.
    if (view === null) return false;
    if (!isWarranted(view)) return false;
    if (view.state.selection instanceof AllSelection) {
      return pinnedPoint() !== null;
    }
    return true;
  }, [isWarranted, pinnedPoint]);

  // The second of the two moments the ruling names: A MOUSE EVENT ARRIVES.
  // Not "the pointer moved" and not "the page scrolled" — any mouse event at
  // all, a wheel gesture included, because each one carries a fresh reading
  // of where the pointer is (user 2026-08-20; the wording is quoted in the
  // design record, §5.1). The first moment is the transaction that makes the
  // selection a select-all.
  //
  // So the question asked here is not "did the pointer cross a line" but
  // "there is a fresh reading of where the pointer is — does the bar have
  // somewhere to be now?". Both listeners below deliver that reading:
  // `mousemove` when the pointer moves, `wheel` when it does not and the
  // page does. (`scroll` is a plain `Event` and carries no coordinates, which
  // is why the wheel is the one worth listening to.)
  //
  // An earlier version compared this reading with the previous one and only
  // acted on an edge. That was a second copy of the third line of the ruling
  // ("once the bar is up, nothing re-decides where it sits") — a copy the
  // `pinnedRef` exit below already makes true — and it was wrong in its own
  // right: with the pointer standing still and the body area GROWING under it
  // (the window widened), both readings sit inside the new area, no edge is
  // ever computed, and the bar could never appear.
  //
  // On `document` rather than on the viewport: a pointer that walks out of
  // the body has to be seen leaving, or the last coordinate inside would
  // stand as the current one.
  React.useEffect(() => {
    /**
     * Record where the pointer is, and raise the bar if it now has a place.
     * @param event - A mouse event, of any kind that carries coordinates.
     */
    const remember = (event: MouseEvent): void => {
      pointerRef.current = { x: event.clientX, y: event.clientY };
      // Two field reads first, and they are not just an optimisation. On an
      // existing pin `pinToPointer` answers TRUE (it is idempotent), so
      // without this exit the two writes below would run on every mouse event
      // anywhere on the page while a bar is up. The select-all test is the
      // cheap half of what `pinToPointer` asks, and skipping the call keeps
      // this handler's reading of the rules in one place.
      if (pinnedRef.current) return;
      const view = viewOf(editor);
      if (view === null) return;
      if (!(view.state.selection instanceof AllSelection)) return;
      // `isWarranted` before `pinToPointer`, not after: pinning is a write,
      // and a pin made while no bar is warranted would sit there waiting. The
      // user would then get the bar at a place the pointer passed through
      // while they were typing somewhere else entirely.
      if (!isWarranted(view) || !pinToPointer()) return;
      // Straight to the state. This path carries no transaction of its own —
      // the user moved the pointer, they did not edit — so there is nothing
      // for the transaction listener to hear. `pinToPointer` answered true
      // just above, so this bar hangs off the pointer.
      setWarranted(true);
      setPinned(true);
    };
    /**
     * Forget the pointer once it leaves the document.
     *
     * Without this the last coordinate stands forever, and a keyboard
     * select-all made while the pointer sits in another application would put
     * the bar where the pointer used to be.
     *
     * `mouseout` with a null `relatedTarget`, not `mouseleave`. Both are
     * about the pointer leaving, and only one of them is promised to us:
     * `mouseleave` does not bubble and its target is an Element (MDN,
     * Element/mouseleave_event: "mouseleave does not bubble and mouseout
     * does"), so nothing in the specification says a listener bound here
     * would run. `mouseout` bubbles, and its `relatedTarget` is "the
     * EventTarget the pointing device entered to" (MDN,
     * MouseEvent/relatedTarget) — null exactly when it entered nothing, which
     * is to say it left the page.
     *
     * Measured in Chrome 2026-08-20 (probe: pointer moved to y = -20 with
     * listeners on document, documentElement and window): `document` received
     * `mouseout` with a null `relatedTarget` AND a `mouseleave` whose target
     * was `#document` — so the `mouseleave` form did work there, as an extra
     * the engine offers rather than one the specification requires. Two
     * moves that stayed inside produced only `mouseout`, each naming the
     * element being entered, which is what keeps the null test honest.
     * @param event - The pointer leaving something.
     */
    const forget = (event: MouseEvent): void => {
      if (event.relatedTarget !== null) return;
      pointerRef.current = null;
    };
    document.addEventListener('mousemove', remember);
    document.addEventListener('wheel', remember);
    document.addEventListener('mouseout', forget);
    return () => {
      document.removeEventListener('mousemove', remember);
      document.removeEventListener('wheel', remember);
      document.removeEventListener('mouseout', forget);
    };
  }, [editor, viewport, isWarranted, pinToPointer]);

  /**
   * This bar's anchor rectangle, read fresh.
   * @returns The rectangle, or null while the selection is empty.
   */
  const anchorLine = React.useCallback((): DOMRect | null => {
    const view = viewOf(editor);
    if (view === null) return null;
    return bubbleAnchorRect(view, viewport.getBoundingClientRect(), pinnedPoint());
  }, [editor, viewport, pinnedPoint]);

  /**
   * Step aside while a panel is up.
   *
   * The panel holds the focus and the user's attention while it is open, and
   * the two would otherwise be anchored to the same line: measured, a panel
   * that `flip` sent above its target landed on the bar's own pixels.
   *
   * Made invisible rather than taken away. Judging the bar unwarranted
   * unmounts its whole subtree, and every panel is part of that subtree:
   * measured in a browser, pressing the link button left bar, button and panel
   * all absent, because a portalled panel still belongs to the component that
   * renders it. jsdom does not show this — its bar element goes while React
   * keeps the children — which is why it is a browser case that pins it.
   *
   * Coming back is the selection's business either way: closing a panel drops
   * the selection, so `shouldShow` turns the bar off a moment later.
   */
  const [panelOpen, setPanelOpen] = React.useState(false);

  // One menu open at a time (§5.3, I-7). The bar holds it and hands every slot
  // the id that is open plus this setter, each comparing for itself — with the
  // state on each slot, the one being left would hear nothing as the pointer
  // moves to the next.
  const [openMenu, setOpenMenu] = React.useState<string | null>(null);
  // Mirrored into a ref so `isWarranted` can read it without listing it as a
  // dependency: that callback is handed to listeners registered once, and a new
  // identity on every menu open would re-register all of them.
  //
  // A panel counts the same as a menu. Both are the bar's own overlays, both
  // take the focus when they open, and the bar is what renders them — so a bar
  // that judged focus-has-left while one was up would take that overlay away
  // with itself. Measured: pressing edit inside the link panel put the whole
  // panel out of the document.
  const overlayOpen = openMenu !== null || panelOpen;
  overlayOpenRef.current = overlayOpen;
  // An open overlay is the reason the bar stays through a blur. Once the last
  // one closes that reason is spent, and nothing else arrives to say so: a
  // blur carries no transaction, and a user who has left sends no further
  // events. So closing the last one is itself a moment to re-ask.
  React.useEffect(() => {
    if (!overlayOpen) setWarranted(shouldShow({ view: viewOf(editor) }));
  }, [overlayOpen, editor, shouldShow]);
  const setMenuOpen = React.useCallback((id: string, open: boolean): void => {
    setOpenMenu((current) => {
      if (open) return id;
      // A close only counts for the slot that is open: moving from A to B,
      // A's close and B's open arrive one after the other, and a close landing
      // second would take B away with it.
      return current === id ? null : current;
    });
  }, []);

  // The bar stays away while the pointer is down (D1).
  //
  // Same route the link panel takes — a class on the bar, rather than a
  // second condition inside `shouldShow`: what it answers is whether a bar is
  // warranted at all, and mid-drag it is. The user has a selection and is
  // still extending it.
  //
  // A delay would judge "the selection stopped moving", which a pause mid-drag
  // satisfies — the bar appears, the drag goes on, and it jumps after. The
  // industry answer is a pointer gate: BlockNote's
  // `FormattingToolbar` takes the bar away on `pointerdown` and asks again on
  // `pointerup` (its comment names Notion as the source; `setTimeout` appears
  // nowhere in the file), and Plate's `useFloatingToolbar` does the same.
  const [pointerDown, setPointerDown] = React.useState(false);
  React.useEffect(() => {
    const view = viewOf(editor);
    if (view === null) return undefined;
    /** Pressed: the bar steps aside and any menu closes. */
    const down = (): void => {
      setPointerDown(true);
      setOpenMenu(null);
    };
    /** Released: the gate opens and the bar decides on the selection alone. */
    const up = (): void => {
      setPointerDown(false);
    };
    view.dom.addEventListener('pointerdown', down);
    // On the root, capturing: users often drag past the editor before
    // letting go, and a listener on `view.dom` would miss that release and
    // leave the gate shut for good.
    const root = view.root as Document | ShadowRoot;
    root.addEventListener('pointerup', up, true);
    // A cancelled pointer (dragged out of the window, the app switched away)
    // opens the gate too; without it the bar would never come back.
    root.addEventListener('pointercancel', up, true);
    return () => {
      view.dom.removeEventListener('pointerdown', down);
      root.removeEventListener('pointerup', up, true);
      root.removeEventListener('pointercancel', up, true);
    };
  }, [editor]);

  /**
   * The anchor, as floating-ui wants it.
   *
   * `getBoundingClientRect` reads the selection AT CALL TIME rather than
   * closing over a rectangle measured once. `autoUpdate` answers a scroll by
   * calling `computePosition` again, and `computePosition` asks the reference
   * where it is — a captured rectangle would send the bar back to where the
   * text used to be (E1).
   *
   * `contextElement` is load-bearing, not decoration. `autoUpdate` runs
   * `unwrapElement(reference)`, which for a virtual element reads exactly this
   * field, and the whole `getOverflowAncestors` walk is skipped when it comes
   * back undefined — with no context element, not one scroll listener is
   * attached to the body's scroller and the bar never follows anything.
   */
  const anchor = React.useMemo<VirtualElement>(
    () => ({
      getBoundingClientRect: () => anchorLine() ?? new DOMRect(0, 0, 0, 0),
      contextElement: viewOf(editor)?.dom,
    }),
    [anchorLine, editor],
  );

  // Which side the bar came up on, settled the moment it came up (E3).
  //
  // `flip` runs while this is null and is left out of the array once it holds
  // a side, which fixes the placement for as long as the bar stays up. User
  // 2026-08-26: "decide where it goes when it appears; after that do not let
  // it turn over again". A bar that keeps re-deciding jumps from above the
  // selection to below it mid-scroll, under a pointer that is not on it.
  const [side, setSide] = React.useState<Placement | null>(null);

  // Held rather than written inline: `useFloating` compares the array by
  // identity, and a new one on every render would recompute the position on
  // every render.
  const middleware = React.useMemo(
    () => (side === null
      // No `offset`: the gap is already part of the anchor rectangle
      // (`anchorRect`), and a middleware adding it again would double it.
      //
      // Both boundaries name the body's visible area rather than letting each
      // middleware find whichever ancestor happens to clip, and they keep the
      // bar inside it. Nothing has to take the bar away when the anchor
      // leaves: the bar sits inside the scroller, so the scroller's own
      // overflow clips it, which is how the link panel does it too (E5).
      ? [flip({ boundary: viewport }), shift({ boundary: viewport })]
      // `shift` stays on either side of that decision: it holds the bar inside
      // the body column horizontally, which is a different question from which
      // side of the selection it sits on.
      : [shift({ boundary: viewport })]),
    [side, viewport],
  );

  const { refs, floatingStyles, update, placement, isPositioned } = useFloating({
    // Tracked so `isPositioned` means "this bar, as it stands now, has been
    // placed" — it goes back to false each time the bar leaves.
    open: warranted,
    // Two anchors, two coordinate systems.
    //
    // Against a line of the selection the bar belongs to the scrolled content:
    // `absolute` inside the scroller puts its offsets in the content's own
    // coordinates, so it travels with the text and the scroller's overflow
    // clips it when the line goes (E1, E5).
    //
    // Against the pointer it belongs to the screen. The pin is a client point,
    // and holding a content-positioned element at a fixed client point takes a
    // correction on every scroll event — measured in a browser, the bar moved
    // with the content for the frame between the scroll and the correction
    // landing, 120px on a single wheel step. `fixed` takes its offsets from the
    // viewport, so the scroll moves nothing and there is nothing to correct
    // (E2).
    strategy: pinned ? 'fixed' : 'absolute',
    placement: side ?? 'top-start',
    middleware,
    whileElementsMounted: autoUpdate,
  });

  // Take the side down as soon as it has been placed, and let it go when the
  // bar does. The open menu goes with it: that id lives here, on a component
  // that stays mounted, while the slots unmount with the bar — left set, it
  // would open a menu again the moment the next selection brings them back.
  React.useEffect(() => {
    if (!warranted) {
      setSide(null);
      setOpenMenu(null);
      return;
    }
    // Not while the pointer is down. E3 settles the side "as the bar comes
    // up", and D1 keeps the bar off screen for the length of a drag-select, so
    // coming up IS the release. A side taken mid-drag is taken from a line the
    // user never saw the bar against: dragging upward there is room above the
    // head where the drag starts and none where it ends, and with `flip` gone
    // by then only `shift` acts — which works on the cross axis and leaves the
    // bar hanging over the body's top edge. Measured in a browser: 40px of it
    // outside, clipped by the scroller.
    if (pointerDown || side !== null || !isPositioned) return;
    setSide(placement);
  }, [warranted, isPositioned, placement, side, pointerDown]);

  React.useEffect(() => {
    refs.setPositionReference(anchor);
  }, [anchor, refs]);

  /**
   * Take the bar element three ways at once.
   *
   * Stable, not written inline: React detaches an inline ref callback and
   * re-attaches it on every render, calling it with null in between, and that
   * null reaches the slots as their menu container.
   * @param node - The bar, or null as it unmounts.
   */
  const takeBarNode = React.useCallback(
    (node: HTMLDivElement | null): void => {
      barRef.current = node;
      setBarEl(node);
      refs.setFloating(node);
    },
    [refs],
  );
  // The bar refuses the focus change a press on it would cause. Without it,
  // pressing the bar's padding took focus out of the body: measured — focus in
  // neither the editor nor the bar, the body's selection highlight gone. The
  // buttons keep working, since their commands run on click and the editor
  // never lost focus to begin with.
  //
  // Every press, with no exception passed: nothing in this bar is meant to
  // take the caret, including the menus the slots mount in here.
  usePressKeepsFocus(barEl);

  // The question is asked on every transaction, and on focus and blur — the
  // three moments that can change any of `shouldShow`'s terms. Focus and blur
  // carry no transaction of their own, so a bar left up after the user
  // clicked away would have nothing to take it down.
  React.useEffect(() => {
    /** Re-ask whether the bar belongs on screen, and where it belongs. */
    const ask = (): void => {
      setWarranted(shouldShow({ view: viewOf(editor) }));
      // Which anchor, asked at the same three moments: a selection becoming or
      // ceasing to be a select-all is a transaction, and the answer decides
      // the coordinate system the position is computed in.
      setPinned(pinnedPoint() !== null);
      // Whether and where are asked together: these same three moments are
      // the ones that move the anchor. `autoUpdate` does not cover them — it
      // listens for scrolls and for elements changing size, and a new
      // selection is neither, so without this the bar stays above the line
      // the previous selection was on.
      update();
    };
    /**
     * The editor lost focus — ask again, unless the focus is on its way into
     * the bar.
     *
     * `relatedTarget` rather than `document.activeElement`: during a focus
     * change the active element is `<body>` for the length of the `blur`, and
     * a check reading it there judges every menu opening as focus leaving for
     * nowhere. `relatedTarget` names the element about to receive it.
     * @param event - The DOM focus event.
     */
    const askOnFocusOut = (event: FocusEvent): void => {
      const next = event.relatedTarget;
      const bar = barRef.current;
      if (bar && next instanceof Node && bar.contains(next)) return;
      ask();
    };
    const stopSettled = onEditorSettled(editor, ask);
    // Whether the body holds the focus moves with no transaction the editor
    // reports as a change (`document-body-focus.ts`).
    const stopFocus = bodyFocusStore.subscribe(editor, ask);
    // Focus is a DOM fact here. BlockNote publishes no focus or blur event, so
    // these come off the editable element itself; `relatedTarget` reads the
    // same on `focusout` as it did on the editor's `blur`.
    const body = domElementOf(editor);
    body?.addEventListener('focusin', ask);
    body?.addEventListener('focusout', askOnFocusOut);
    // A read-only body takes no focus, so selecting elsewhere reaches it only
    // as a change of the page's selection.
    if (commentOnly) document.addEventListener('selectionchange', ask);
    ask();
    return () => {
      stopSettled();
      stopFocus();
      body?.removeEventListener('focusin', ask);
      body?.removeEventListener('focusout', askOnFocusOut);
      document.removeEventListener('selectionchange', ask);
    };
  }, [editor, shouldShow, pinnedPoint, update, commentOnly]);

  // Up or not, for the controls that stand aside for the bar rather than for a
  // selection the body may no longer draw (`document-bars.ts`).
  React.useEffect(() => {
    setBubbleBarUp(editor, warranted);
    return () => {
      setBubbleBarUp(editor, false);
    };
  }, [editor, warranted]);

  // The controls are built only while the bar is on screen, which is what the
  // early return below makes true: each of them runs its command's dry run on
  // every transaction, and the bar spends almost all of its life away.
  if (!warranted) return null;
  const held = viewOf(editor)?.state.selection;
  const barMark = bodyLayerMark(editor, { from: held?.from ?? 0, to: held?.to ?? 0 });

  return (
    // `FloatingPortal`, the same one the link panel uses. It mounts a
    // container of its own inside the root and puts the bar in that, which
    // matters here: `index.css` makes the body scroll viewport's direct child
    // divs full-height column flex containers, so a bar mounted as a direct
    // child came out 74 wide and 870 tall with its controls stacked vertically
    // (measured in a browser). That rule now excludes floating-ui's portal
    // containers by attribute, which is what carries the bar and the panel. Inside the portal's container the
    // bar is a grandchild and that rule does not reach it.
    <FloatingPortal root={viewport}>
      <div
        ref={takeBarNode}
        style={floatingStyles}
        data-testid='doc-selection-bubble-bar'
        data-standing-aside={standingAside ? 'true' : undefined}
        // A layer of the body, belonging where the selection is.
        {...barMark}
        // Above the whole-document entry. The bar is the transient one, summoned
        // by a selection the user just made, and its horizontal position
        // follows that selection far enough to reach the entry's corner. The
        // editor shell is `isolate`, so this number is compared against the
        // entry's and nothing else on the page.
        className={cn(
          'z-20',
          BUBBLE_BAR_CLASS,
          // `isPositioned` is the third term, and it is about the bar's first
          // frame. floating-ui has to have the element in the document before
          // it can measure it, so the bar enters carrying whatever offsets the
          // previous computation left — measured in a browser over a keyboard
          // selection, that is the scroller's own top left corner (320, 80),
          // one frame before the real place (616, 290). A mouse selection hides
          // this behind the press gate; the keyboard has no such gate.
          (panelOpen || pointerDown || !isPositioned || standingAside)
            && 'invisible pointer-events-none',
        )}
      >
        {groups.map((group, index) => (
          <React.Fragment key={group.key}>
            {index > 0 ? (
              <Separator
                orientation='vertical'
                // Not decorative: the groups this divides are meant to be
                // announced apart, which is the case the component's own
                // docstring names for this flag.
                decorative={false}
                data-testid={`doc-bubble-sep-${group.key}`}
                // The demo's `.bubble-sep` is 16 tall with 3px either side.
                // Its 1px width and its colour come from the component.
                className='mx-[3px] h-4 w-px'
              />
            ) : null}
            {group.panels.map((Panel, panelIndex) => (
              <Panel key={panelIndex} editor={editor} onPanelOpenChange={setPanelOpen} />
            ))}
            {group.tools.map((tool) => (
              <ToolButton key={tool.id} tool={tool} editor={editor} />
            ))}
            {group.slot ? (
              <group.slot
                editor={editor}
                container={barEl}
                scroller={viewport}
                openId={openMenu}
                onOpenChange={setMenuOpen}
              />
            ) : null}
            {(group.after ?? []).map((tool) => (
              <ToolButton key={tool.id} tool={tool} editor={editor} />
            ))}
          </React.Fragment>
        ))}
      </div>
    </FloatingPortal>
  );
}
