// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Where the strip sits against the row it points at: vertically on the row's
 * first line (A2), horizontally `STRIP_OUTSET` out from the edge the
 * body's lines start at (#1097 A13, inner#1126), a block in a table cell beside its cell and a
 * table further out (inner#1619 T13, see `stripPlacement`).
 *
 * The strip is centred on the row's FIRST VISIBLE LINE, not on the row: a
 * heading is taller than the strip and a wrapped paragraph is several lines
 * tall, and in both cases the handle belongs beside the words the user is
 * looking at. `SideMenuController` places the carrier with `left-start`
 * (`right-start` right to left), which puts its top edge on the row's top edge, so what this contributes is the
 * distance from there down to the middle of that line.
 *
 * WHY NOT THE LIBRARY'S OWN OFFSET. `SideMenuController` ships a table of
 * constants keyed on block type — 39 for a level-one heading, 27 for level two,
 * 18.5 for level three, 12/4/15 for the file and media types this Space does
 * not enable, 0 for everything else — computed as `(first line height − 30) /
 * 2` for ITS strip, which is 30px tall, against ITS type scale.
 * Ours is 24px tall against our own scale, so every entry in that table is
 * wrong here by construction. Measured in a browser on 2026-09-17, the strip
 * stood off the middle of the first line by +36.66px on a level-one heading,
 * −6.94 on level two, −8.48 on level three and +1.81 / +2.22 on paragraphs —
 * the user's report was that it sat above the line on a heading. The table is
 * replaced rather than adjusted: `floatingUIOptions.useFloatingOptions` is
 * spread after the library's defaults (`SideMenuController.tsx`), so a
 * `middleware` list without it leaves the carrier exactly on the row's top
 * edge and the strip does the rest itself.
 *
 * WHY THE STRIP AND NOT THE CARRIER, VERTICALLY. The carrier's position reference is a
 * VIRTUAL element — `GenericPopover` hands floating-ui a cached
 * `getBoundingClientRect` plus `contextElement`, the block container
 * (`GenericPopover.tsx`). A line box can only be measured on the
 * element the words are in, which is a descendant of that container and is
 * looked up by id anyway (a type change replaces it, see below), so the row is
 * reached here by its id and the strip shifts itself down. Sideways the carrier
 * itself moves (`stripPlacement`): that needs no line box, only the body's
 * edge.
 *
 * Measuring the line rather than tabulating it also means nothing here has to
 * be revisited when the type scale moves, when a block type is added, or when
 * a user's own font size differs.
 */

import type { Middleware } from '@floating-ui/react';
import * as React from 'react';

import { alongReading, readingExtent, runsRightToLeft } from '@web/lib/reading-direction';
import { MEDIA_FRAME } from '@web/spaces/document/DocumentMediaBlock';
import { SCROLL_VIEWPORT } from '@web/spaces/document/document-body-autoscroll';
import { COLUMN_DIVIDER_ZONE, COLUMN_GAP } from '@web/spaces/document/document-column-geometry';
import { COLUMN_RESIZE_ZONE, DOC_TABLE } from '@web/spaces/document/document-table-nodes';

/**
 * How far the strip stands out from the edge the body's lines start at, the
 * same on every row (user 2026-10-04). A table's row handle is 12px wide and centred on the
 * line the table starts at, which is the body's edge; WCAG 2.2 SC 2.5.8 keeps a
 * 24px circle around it clear of other targets, and that circle reaches 12px
 * past the edge.
 */
export const STRIP_OUTSET = 12;

/** The strip's width: one 24px handle (`STRIP_BUTTON` in `DocumentBlockHandle`). */
export const STRIP_SIZE = 24;

/**
 * How far a table's own strip stands out from the edge the body's lines start
 * at, whatever the table's nesting: for a top-level table, which starts at the
 * body's edge, past the strip of a block in its first column, which stands where
 * every other block's does, by a 4px gap (inner#1619 T13, user 2026-10-21). The gutter
 * this side of it belongs to the first column's blocks
 * (`document-table-side-menu.ts`).
 */
export const TABLE_STRIP_OUTSET = STRIP_OUTSET + STRIP_SIZE + 4;

/**
 * How far a strip stands out from the edge its column's lines start at, clear of the
 * divider's 24px round the gap's middle (inner#1314 design §5.1): a block's in
 * the gap's 24px after it, a table's in the 24px before it.
 */
const COLUMN_STRIP_OUTSET = COLUMN_GAP / 2 - COLUMN_DIVIDER_ZONE - STRIP_SIZE;
const COLUMN_TABLE_STRIP_OUTSET = COLUMN_GAP / 2 + COLUMN_DIVIDER_ZONE;

/**
 * The gutter before the body: as far out as a table's own strip reaches, and 8px
 * more to the viewport edge, the gap the whole-document entry keeps from the
 * page at the other end (`--doc-entry-clearance`).
 */
export const BODY_GUTTER_START = TABLE_STRIP_OUTSET + STRIP_SIZE + 8;


/**
 * The left edge of a table's own strip: `TABLE_STRIP_OUTSET` out from the edge
 * the body's lines start at (its left one, the right one right to left), with
 * its width on the far side of that, the root block group, whatever the
 * table's nesting (#1097 A13). The pointer counts as over the table from here.
 * @param body - The editable element.
 * @returns The x, or undefined before the body holds a block group.
 */
export function tableStripLeft(body: Element): number | undefined {
  const root = body.querySelector('.bn-block-group');
  return root === null ? undefined : outside(root.getBoundingClientRect(), TABLE_STRIP_OUTSET, STRIP_SIZE, runsRightToLeft(body));
}

/**
 * The line a table starts at as it is drawn (its left one, the right one right
 * to left): the table body's edge, or the scroll frame's when the table is
 * scrolled sideways past it.
 * @param inTable - The table's body, an element in it, or the table's element.
 * @returns The line's x, or undefined when there is no table body.
 */
export function tableLineOf(inTable: Element): number | undefined {
  const body = inTable.closest('tbody') ?? inTable.querySelector('tbody');
  if (body === null) return undefined;
  const frame = body.closest(SCROLL_VIEWPORT);
  const rtl = runsRightToLeft(body);
  const { start } = readingExtent(body.getBoundingClientRect(), rtl);
  return alongReading(frame === null ? start : Math.max(start, readingExtent(frame.getBoundingClientRect(), rtl).start), rtl);
}

/**
 * Whether a cell's first line is drawn on the table's: the first
 * column, or a cell scrolled partly out of the frame.
 * @param cell - The cell.
 * @returns True when it is.
 */
function standsOnTableLine(cell: Element): boolean {
  const line = tableLineOf(cell);
  const rtl = runsRightToLeft(cell);
  return line !== undefined && readingExtent(cell.getBoundingClientRect(), rtl).start < alongReading(line, rtl) + 1;
}

/**
 * The left edge of something standing out from a box, past the edge its lines
 * start at: left of the box, or right of it where the layout runs right to left.
 * @param box - The box.
 * @param box.left - Its left edge.
 * @param box.right - Its right edge.
 * @param outset - The room between the two.
 * @param width - How wide it is.
 * @param rtl - Whether the layout runs right to left.
 * @returns Its left edge.
 */
function outside(box: { readonly left: number; readonly right: number }, outset: number, width: number, rtl: boolean): number {
  return rtl ? box.right + outset : box.left - outset - width;
}

/**
 * The carrier's placement: the library's left-start (right-start where the
 * body runs right to left) against the row, with its
 * table of per-type offsets replaced by one sideways move.
 *
 * The move puts the carrier `STRIP_OUTSET` out from the edge the body's
 * lines start at, whatever the row's nesting (#1097 A13, user 2026-10-01), a table's
 * `TABLE_STRIP_OUTSET` out, and a block in a table cell outside the line
 * its cell starts at, or out from the line the table starts at in the first column
 * (inner#1619 T13). For a row outside a table the reference is the row's own
 * container, which a nested row has indented with it. The body's edge is the
 * root block group, the element the library probes the pointer's line from
 * (`sideMenuHover.ts`, `probeBlockAtHeight`). Moving the carrier rather than the strip
 * inside it leaves nothing of it in the indent, where a click has to reach
 * the row; and the x comes from the same reference rect floating-ui placed
 * with, so a stale reference after a move still lands `STRIP_OUTSET` out
 * from the edge.
 * @param bodyOf - Reads the editable element, undefined before it mounts.
 * @returns The options to hand `SideMenuController`.
 */
export function stripPlacement(bodyOf: () => HTMLElement | undefined): {
  useFloatingOptions: { middleware: Middleware[] };
} {
  return {
    useFloatingOptions: {
      middleware: [
        {
          name: 'bodyEdge',
          // Both lefts are read in viewport coordinates: floating-ui's own
          // `rects` are in the carrier's offset-parent coordinates.
          fn: ({ x, elements, rects }) => {
            const body = bodyOf();
            const root = body?.querySelector('.bn-block-group');
            if (body == null || root == null) return {};
            const rtl = runsRightToLeft(body);
            const { width } = rects.floating;
            const placed = outside(elements.reference.getBoundingClientRect(), 0, width, rtl);
            /**
             * The carrier moved to a left edge read on screen.
             * @param left - The edge.
             * @returns Where the library puts it.
             */
            const at = (left: number): { x: number } => ({ x: x + left - placed });
            // A block in a table cell, whatever its nesting there: the strip
            // stands outside the line the cell starts at (inner#1619 T13), in the
            // cell before it clear of the line's column-resize zone, or in
            // the first column where every other block's strip stands, out
            // from the line the table starts at. The table's own strip stands
            // further out than that.
            // The block's element as the document draws it now: BlockNote's
            // `BlockPopover` keeps the element it found for the block id
            // (`useMemo` on the id), and a block moved into a column is drawn
            // anew under the same id, so the kept one is detached.
            const kept = elements.reference instanceof Element ? elements.reference : elements.reference.contextElement;
            /**
             * The block's element as drawn now, read through the strip's own row id.
             * @returns The element, or the kept one when none is found.
             */
            const drawn = (): Element | undefined => {
              const carrier = elements.floating as HTMLElement | undefined;
              const rowId = carrier?.querySelector('[data-row-id]')?.getAttribute('data-row-id');
              const found = rowId == null ? null : bodyOf()?.querySelector(`[data-id="${CSS.escape(rowId)}"]:not([data-node-type="blockOuter"])`);
              return found ?? kept;
            };
            const anchor = kept === undefined || kept.isConnected ? kept : drawn();
            // A block in a column stands its strip in the gap before its
            // column, a table its own further out, either side of the
            // divider (inner#1314 design §5.1), unless a cell is nearer. A group's
            // first column in a cell has no gap: its blocks' strips follow
            // the cell's rule.
            const holder = anchor?.closest('.doc-column, td, th');
            const firstInCell = holder?.previousElementSibling === null && holder.closest('td, th') !== null;
            if (holder?.matches('.doc-column') === true && !firstInCell && holder.closest('.doc-columns[data-stacked]') === null) {
              // Placed from the column itself, in the carrier's own offset
              // parent: the reference rect floating-ui measured can be the one
              // BlockNote cached before the block was drawn in the column.
              const parent = elements.floating.offsetParent;
              const origin = parent === null ? 0 : parent.getBoundingClientRect().left + parent.clientLeft - parent.scrollLeft;
              const outset = anchor?.matches(`[data-node-type="${DOC_TABLE}"]`) === true ? COLUMN_TABLE_STRIP_OUTSET : COLUMN_STRIP_OUTSET;
              return { x: outside(holder.getBoundingClientRect(), outset, width, rtl) - origin };
            }
            const cell = anchor?.closest('td, th');
            if (cell != null) {
              const line = tableLineOf(cell)!;
              return at(
                standsOnTableLine(cell)
                  ? outside({ left: line, right: line }, STRIP_OUTSET, width, rtl)
                  : outside(cell.getBoundingClientRect(), COLUMN_RESIZE_ZONE + 1, width, rtl),
              );
            }
            if (anchor?.matches(`[data-node-type="${DOC_TABLE}"]`) === true) {
              return at(tableStripLeft(body)!);
            }
            return at(outside(root.getBoundingClientRect(), STRIP_OUTSET, width, rtl));
          },
        },
      ],
    },
  };
}

/**
 * How far down from where the carrier was placed the strip has to go.
 *
 * The baseline is the BLOCK CONTAINER's top edge, which is where the carrier
 * lands — `BlockPopover` resolves the block id to that element and hands
 * floating-ui its box. A row's own content element can sit well below it: the
 * space above a block is a margin on the content
 * (`--doc-block-lift`), and a flex parent does not collapse it away, so on a
 * level-two heading the two tops stood 34px apart and on a paragraph after a
 * heading 12.75px (measured 2026-09-17). Taking the content's top as the
 * baseline left exactly those gaps in the alignment.
 * @param firstLine - The box of the row's first line, if it has one.
 * @param carrierTop - The top edge of the block container, in the same
 * coordinates.
 * @param stripHeight - The strip's own height.
 * @returns The distance, zero when the row draws no line to centre on.
 */
export function stripOffsetFromRowTop(
  firstLine: { readonly top: number; readonly height: number } | undefined,
  carrierTop: number,
  stripHeight: number,
): number {
  // A row with no line box to measure — an empty one, or a block whose content
  // is not text — keeps the strip where the placement put it. The height is
  // guarded as well as the box: a collapsed line reports a box of no height,
  // and centring on that would lift the strip by half its own.
  if (firstLine === undefined || firstLine.height <= 0) return 0;
  return firstLine.top + firstLine.height / 2 - stripHeight / 2 - carrierTop;
}

/**
 * The first line box of a row, taken over the words themselves.
 *
 * A RANGE over the content, not the element's own rects: an element's
 * `getClientRects()` answers per line only while it is inline, and the element
 * the words sit in here is block-level (`p`, `h1`…), which returns its whole
 * border box as a single rect. Measured on a paragraph wrapping onto two
 * lines, that box came back 45px tall against the 22.5px of one line, and
 * centring the strip on it put the strip between the two lines. A range's
 * rects are one per line box whatever the element is.
 *
 * A table answers with the first line of its first row (`firstLineOfTableRow`);
 * a media block with a line at the media's top edge (`firstLineOfMedia`).
 * @param row - The row's content element.
 * @returns The box, or undefined when the row shows no line.
 */
export function firstLineOf(row: Element): DOMRect | undefined {
  const media = row.querySelector(MEDIA_FRAME);
  if (media !== null) return firstLineOfMedia(row, media);
  const firstRow = row.querySelector('tr');
  if (firstRow !== null) return firstLineOfTableRow(firstRow);
  return lineOf(row.firstElementChild ?? row);
}

/**
 * The first line of a table row: the first line of words in its first cell
 * (inner#1278).
 *
 * A cell's words start at its top, after the cell's padding, so this line is
 * the same distance below the table's top line however tall the first row
 * grows; centring the strip on the row's own box put it halfway down a tall
 * row (measured 2026-10-06: 142px down a 283px first row).
 * @param tableRow - The `tr`.
 * @returns The box, or undefined when the row has no cell.
 */
function firstLineOfTableRow(tableRow: Element): DOMRect | undefined {
  const cell = tableRow.querySelector('td, th');
  if (cell === null) return undefined;
  return lineOf(cell.firstElementChild ?? cell);
}

/**
 * The line a media block's strip stands on: one line of body text at the
 * media's top edge (inner#1127). A picture has no words, and centring on its
 * whole box put the strip halfway down it; a table's strip stands beside its
 * first line, and this puts a picture's in the same place.
 * @param row - The block's content element, which carries the body's line height.
 * @param media - The media's frame.
 * @returns The box, or undefined when the line height cannot be read.
 */
function firstLineOfMedia(row: Element, media: Element): DOMRect | undefined {
  const lineHeight = Number.parseFloat(getComputedStyle(row).lineHeight);
  if (!Number.isFinite(lineHeight)) return undefined;
  const box = media.getBoundingClientRect();
  return new DOMRect(box.left, box.top, box.width, lineHeight);
}

/**
 * The first line box of the words in one element.
 * @param words - The element the words sit in.
 * @returns The box, or undefined when it draws nothing.
 */
function lineOf(words: Element): DOMRect | undefined {
  const range = document.createRange();
  range.selectNodeContents(words);
  const lines = range.getClientRects();
  // An empty row has no content to range over; its own box is the line the
  // caret stands on, which is what the strip has to meet.
  return lines[0] ?? words.getClientRects()[0];
}

/**
 * The strip's own vertical shift, for the row it currently points at.
 *
 * Measured against the ROW rather than against the strip's current position:
 * the carrier is placed asynchronously (floating-ui's `autoUpdate`), so a
 * correction read off where the strip happens to be right now would be one row
 * behind whenever the two land in the same frame.
 * @param blockId - The row the strip points at, or undefined while none.
 * @param body - The editable element the row lives in.
 * @returns The ref to put on the strip, and the vertical shift to apply to it.
 */
export function useStripOnFirstLine(
  blockId: string | undefined,
  body: HTMLElement | undefined,
): {
  readonly ref: (strip: HTMLDivElement | null) => void;
  readonly offset: number;
} {
  const [offset, setOffset] = React.useState(0);
  // The two watchers outlive a render but not the elements they watch, so they
  // are held here and dropped by the ref below — on detach, and on the way to
  // watching a different row.
  const watching = React.useRef<(() => void) | undefined>(undefined);
  React.useEffect(() => () => watching.current?.(), []);

  // A CALLBACK REF, not an effect: what the measurement waits for is the
  // element being in the document, and React calls this with the node the
  // moment it attaches. An effect keyed on the row would miss it — the strip
  // leaves and comes back on its own (the selection gate in
  // `DocumentBlockHandle`), and measured 2026-09-18 a row pointed at while it
  // was away came back 48.59px off the line, against 0.75px with this. React
  // also calls this again when the identity changes, so a new row re-measures
  // without a second mechanism.
  //
  // AND AN OBSERVER ON THE ROW'S CONTAINER, because attachment is not the only
  // thing this offset depends on: it is a function of the row's own geometry,
  // and the row can change shape while the strip stays attached to it and its
  // identity stays put. Measured 2026-09-18 — a co-editor turning the hovered
  // row into a heading left the handle 6.25px off the line, three times the
  // tolerance A2 is held to, and nothing upstream reports it: the library
  // refreshes its state on a document change (`SideMenu.ts`) but
  // `update` keeps the menu as it is while the pointer still resolves to the
  // menu's block.
  //
  // THE CONTAINER, NOT THE CONTENT ELEMENT. A type change replaces the
  // `.bn-block-content` element and detaches the old one, while the `[data-id]`
  // container survives — measured 2026-09-18 (`containerSame: true`,
  // `rowSame: false`, `rowStillAttached: false`). So the content element can
  // neither be observed nor held in a closure; it is looked up again on every
  // reading.
  //
  // AND A SECOND WATCHER FOR THE CONTAINER ITSELF, because the container is not
  // permanent either: ProseMirror rebuilds a block container when the document
  // around it changes, and this Space's own drop does exactly that — measured
  // 2026-09-18, a move leaves the old `[data-id]` element detached
  // (`movedSame: false`, `movedStillAttached: false`). A `ResizeObserver` left
  // on a detached element never reports again, and nothing else would notice,
  // so the strip would sit at whatever shift it last read.
  const ref = React.useCallback(
    (strip: HTMLDivElement | null) => {
      watching.current?.();
      watching.current = undefined;
      if (strip === null || blockId === undefined || body === undefined) {
        setOffset(0);
        return;
      }
      const selector = `[data-id="${CSS.escape(blockId)}"]`;
      const found = body.querySelector(selector);
      if (found === null) {
        setOffset(0);
        return;
      }
      let container = found;
      /** Reads the row's geometry and stores the shift it asks for. */
      const measure = (): void => {
        const row = container.querySelector('.bn-block-content');
        if (row === null) {
          setOffset(0);
          return;
        }
        const box = container.getBoundingClientRect();
        setOffset(
          stripOffsetFromRowTop(
            firstLineOf(row),
            box.top,
            strip.getBoundingClientRect().height,
          ),
        );
      };
      // `ResizeObserver` calls back once on observe, which is the first
      // reading; every reshape after it comes through the same path.
      const shape = new ResizeObserver(measure);
      shape.observe(container);
      /**
       * Points the shape watcher at the element carrying the id right now.
       *
       * A row that leaves the document altogether keeps the last shift: the
       * strip goes with it, because the side menu stops naming a block and
       * this hook is called again with none.
       */
      const followTheRow = (): void => {
        const now = body.querySelector(selector);
        if (now === null || now === container) return;
        container = now;
        shape.disconnect();
        shape.observe(now);
      };
      const rebuilds = new MutationObserver(followTheRow);
      rebuilds.observe(body, { childList: true, subtree: true });
      watching.current = (): void => {
        shape.disconnect();
        rebuilds.disconnect();
      };
    },
    [blockId, body],
  );

  return { ref, offset };
}
