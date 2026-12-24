// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * A table's row and column handles (inner#1126 A6), placed by
 * `DocumentTableHandlesController`.
 *
 * `document-table-handles.ts` reports which row and column the pointer is
 * over; everything else is here. A handle's menu acts on the cell the menu
 * was opened on, held in `document-table-target.ts` and mapped through every
 * change while the menu is open, so an edit someone else makes above the
 * table cannot point a command at another row. The hover state's cell
 * (`cellPos`) is read once, when a menu opens or a drag starts; from then on
 * the held target is what the commands act on.
 *
 * Neither is on screen while the user holds a selection: the
 * bubble bar serves a selection, the way the block handle steps aside for it.
 */

import {
  useBlockNoteEditor,
  useExtension,
  useExtensionState,
} from '@blocknote/react';
import {
  ArrowDownToLine,
  ArrowLeftToLine,
  ArrowRightToLine,
  ArrowUpToLine,
  Clipboard,
  GripHorizontal,
  GripVertical,
  PanelLeft,
  PanelTop,
} from 'lucide-react';
import type { EditorView } from '@tiptap/pm/view';
import * as React from 'react';

import { Button } from '@web/components/ui/button';
import { cn } from '@web/lib/utils';
import { useDragSourceHidden } from '@web/spaces/document/use-drag-source-hidden';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@web/components/ui/dropdown-menu';
import { useTranslation } from '@web/i18n/use-translation';
import { toast } from '@web/lib/toast';
import { attachToChat } from '@web/stores/attach-to-chat';
import { useDocumentProjectId } from '@web/spaces/document/document-project-context';
import {
  copyTableLine,
  cutTableLine,
  pasteTableLines,
  tableLineItem,
  tableLineSelection,
  type PasteSide,
} from '@web/spaces/document/document-table-line-clipboard';
import { selectionHoldsContent } from '@web/spaces/document/document-to-agent';
import { itemWithin } from '@web/spaces/document/document-block-menu-parts';
import { BLOCK_MENU_ROWS, TABLE_MENU_ROWS } from '@web/spaces/document/document-block-menu-rows';
import type { HandleEditor } from '@web/spaces/document/document-handle-commands';
import { MenuTick } from '@web/spaces/document/MenuTick';
import {
  cellAt,
  deleteColumnAt,
  deleteRowAt,
  headerOn,
  insertColumn,
  insertRow,
  toggleHeaderAt,
} from '@web/spaces/document/document-table-run';
import {
  CellAttributeMenus,
  onTargetCell,
  useCloseWhenTargetGone,
  useHoldsSelection,
} from '@web/spaces/document/document-table-menu-parts';
import {
  cellButtonBox,
  columnHandleCentre,
  type Box,
} from '@web/spaces/document/document-table-control-place';
import { cellRunsRightToLeft, runsRightToLeft } from '@web/lib/reading-direction';
import { tableLineOf } from '@web/spaces/document/document-strip-alignment';
import { setTableTarget, tableTargetOf } from '@web/spaces/document/document-table-target';
import { startTableDrag } from '@web/spaces/document/document-table-drag';
import { setDragPreview, tableLinePreviewContent } from '@web/spaces/document/document-drag-preview';
import { useEditorSnapshot } from '@web/spaces/document/use-editor-snapshot';
import { bodyLayerMark } from '@web/spaces/document/document-body-focus';
import { documentTableHandlesExtension, TABLE_CONTROL } from '@web/spaces/document/document-table-handles';

/** What the controller hands a handle. */
interface TableHandleProps {
  readonly orientation: 'row' | 'column';
  readonly hideOtherElements: (hide: boolean) => void;
}

/**
 * What a drag off a handle carries: nothing to drop anywhere else, a type of
 * its own so a drop target can tell it from text.
 */
const TABLE_LINE_TYPE = 'application/x-doc-table-line';

/** The delete row's icon, shared with the block handle's menu. */
const DeleteIcon = BLOCK_MENU_ROWS.find((row) => row.id === 'delete')!.Icon;

/** The Add to Agent row's icon and words, shared with the block handle's menu. */
const AGENT_ROW = BLOCK_MENU_ROWS.find((row) => row.id === 'addToAgent')!;

/** The copy row's icon and words, shared with the table's own menu. */
const COPY_ROW = TABLE_MENU_ROWS.find((row) => row.id === 'copy')!;

/** The cut row's icon and words, shared with the table's own menu. */
const CUT_ROW = TABLE_MENU_ROWS.find((row) => row.id === 'cut')!;

/** Where a handle is drawn against its table's scroll frame. */
interface FramePlace {
  /** How far the handle moves across, onto the part of the table in view or the frame's line the table starts at. */
  readonly shift: number;
  /** Whether it is hidden: the part in view has no room for it. */
  readonly hidden: boolean;
}

/** No move against the frame; the nudge onto its line still applies. */
const IN_PLACE: FramePlace = { shift: 0, hidden: false };

/**
 * The cell button's box, when its cell is in this table.
 * @param view - The editor view.
 * @param table - The table.
 * @param frame - The table's scroll frame.
 * @param buttonCell - The position before the cell the cell button stands on, or null.
 * @returns The box, or null when no button is shown here.
 */
function cellButtonIn(view: EditorView, table: Element, frame: DOMRect, buttonCell: number | null): Box | null {
  const cell = buttonCell === null ? null : view.nodeDOM(buttonCell);
  if (!(cell instanceof Element) || !table.contains(cell)) return null;
  const box = cell.getBoundingClientRect();
  return cellButtonBox({
    left: Math.max(box.left, frame.left),
    top: box.top,
    right: Math.min(box.right, frame.right),
    bottom: box.bottom,
  }, cellRunsRightToLeft(cell));
}

/**
 * Where a handle is drawn against the table's scroll frame. The controller
 * places the row handle at the edge the table starts at and the column handle
 * centred over the hovered cell (`DocumentTableHandlesController.tsx`
 * `referencesOf`); on a table scrolled sideways either can lie
 * outside the frame. The row handle moves across by the width scrolled out of
 * it, so it sits on the frame's line there;
 * the column handle moves onto the part of its cell in view, aside from the
 * cell button there (`columnHandleCentre`), and is hidden when that part has
 * no room for it.
 * @param view - The editor view.
 * @param blockId - The table block's id.
 * @param row - Whether this is the row handle.
 * @param cell - The hovered cell's box, as the controller read it, if it has.
 * @param buttonCell - The position before the cell the cell button stands on, or null.
 * @returns The placement.
 */
function framePlaceOf(
  view: EditorView | undefined,
  blockId: string,
  row: boolean,
  cell: DOMRect | undefined,
  buttonCell: number | null,
): FramePlace {
  const table = view?.dom.querySelector(`[data-id="${CSS.escape(blockId)}"] table`);
  const frame = table?.closest('[data-radix-scroll-area-viewport]');
  if (view === undefined || !table || !frame) return IN_PLACE;
  const box = frame.getBoundingClientRect();
  if (row) {
    const own = table.getBoundingClientRect();
    return { shift: tableLineOf(table)! - (runsRightToLeft(table) ? own.right : own.left), hidden: false };
  }
  if (cell === undefined) return IN_PLACE;
  const visible = {
    left: Math.max(cell.left, box.left),
    top: cell.top,
    right: Math.min(cell.right, box.right),
    bottom: cell.bottom,
  };
  const x = columnHandleCentre(visible, table.getBoundingClientRect().top, cellButtonIn(view, table, box, buttonCell));
  return x === null ? { shift: 0, hidden: true } : { shift: x - (cell.left + cell.width / 2), hidden: false };
}

/** The handle menu's own reading of its target cell. */
interface MenuFaces {
  /** Whether the header row (or column) applies here: the first one only. */
  readonly headerReachable: boolean;
  /** Whether the header row (or column) is on. */
  readonly headerIsOn: boolean;
  /** Whether no merged cell reaches out of the row (or column): copy, cut, paste and Add to Agent need it. */
  readonly whole: boolean;
  /** Whether the row (or column) holds words or uploaded media: Add to Agent needs them, as the bubble bar's does. */
  readonly content: boolean;
}

/**
 * The menu rows of one handle.
 * @param props - The editor and the handle's orientation.
 * @param props.editor - The editor.
 * @param props.row - Whether this is the row handle.
 * @returns The rows.
 */
function HandleMenuRows({ editor, row }: { editor: HandleEditor; row: boolean }): React.JSX.Element {
  const t = useTranslation();
  const stem = row ? 'doc-table-row-' : 'doc-table-col-';
  const faces = useEditorSnapshot(
    editor as never,
    React.useCallback(
      (current: { prosemirrorState: Parameters<typeof tableTargetOf>[0] }): MenuFaces | null => {
        const state = current.prosemirrorState;
        const pos = tableTargetOf(state);
        const at = pos === null ? null : cellAt(state.doc, pos);
        if (pos === null || at === null) return null;
        const line = tableLineSelection(state.doc, pos, row ? 'row' : 'column');
        return {
          headerReachable: row ? at.top === 0 : at.left === 0,
          headerIsOn: headerOn(state.doc, pos, row ? 'row' : 'column'),
          whole: line !== null,
          content: line !== null && selectionHoldsContent(state.doc, line),
        };
      },
      [row],
    ),
    (a, b) => a === b || (a !== null && b !== null && a.headerReachable === b.headerReachable && a.headerIsOn === b.headerIsOn && a.whole === b.whole && a.content === b.content),
  );
  const projectId = useDocumentProjectId();

  if (faces === null) return <></>;

  const scope = row ? 'row' : 'column';
  // The rows name sides of the screen, the commands sides of a table read left to right.
  const view = editor.prosemirrorView;
  const [onLeft, onRight] = view !== undefined && runsRightToLeft(view.dom) ? (['right', 'left'] as const) : (['left', 'right'] as const);
  /**
   * Says a merged cell keeps the row (or column) from being copied, cut, pasted beside or handed over.
   */
  const refuseMerged = (): void => {
    toast.warning(t('spaces.document.table.splitMergedFirst'));
  };
  const clipRows = [
    ['copy', COPY_ROW.labelKey, COPY_ROW.Icon, (pos: number) => {
      void copyTableLine(editor as never, pos, scope).then((outcome) => {
        if (outcome === 'failed') toast.error(t('spaces.document.table.copyFailed'));
      });
    }],
    ['cut', CUT_ROW.labelKey, CUT_ROW.Icon, (pos: number) => {
      void cutTableLine(editor as never, pos, scope).then((outcome) => {
        if (outcome === 'failed') toast.error(t('spaces.document.table.copyFailed'));
        if (outcome === 'merged') refuseMerged();
      });
    }],
    ...((row ? [['pasteAbove', 'above'], ['pasteBelow', 'below']] : [['pasteLeft', onLeft], ['pasteRight', onRight]]) as readonly [string, PasteSide][]).map(
      ([id, side]) => [id, `spaces.document.table.${id}`, Clipboard, (pos: number) => {
        void pasteTableLines(editor as never, pos, side).then((outcome) => {
          if (outcome === 'no-table') toast.warning(t('spaces.document.table.noTableToPaste'));
          if (outcome === 'unreadable') toast.warning(t('spaces.document.table.clipboardNotAllowed'));
          if (outcome === 'merged') refuseMerged();
        });
      }] as const,
    ),
  ] as const;

  const insertRows = row
    ? ([
      ['insertAbove', 'spaces.document.table.insertRowAbove', ArrowUpToLine, (pos: number) => insertRow(editor, pos, 'above')],
      ['insertBelow', 'spaces.document.table.insertRowBelow', ArrowDownToLine, (pos: number) => insertRow(editor, pos, 'below')],
    ] as const)
    : ([
      ['insertLeft', 'spaces.document.table.insertColumnLeft', ArrowLeftToLine, (pos: number) => insertColumn(editor, pos, onLeft)],
      ['insertRight', 'spaces.document.table.insertColumnRight', ArrowRightToLine, (pos: number) => insertColumn(editor, pos, onRight)],
    ] as const);

  return (
    <>
      {insertRows.map(([id, labelKey, Icon, run]) => (
        <DropdownMenuItem
          key={id}
          data-testid={`${stem}${id}`}
          onSelect={() => {
            onTargetCell(editor, run);
          }}
        >
          <Icon />
          {t(labelKey)}
        </DropdownMenuItem>
      ))}
      <DropdownMenuSeparator className='my-0' />
      {clipRows.map(([id, labelKey, Icon, run]) => (
        <DropdownMenuItem
          key={id}
          data-testid={`${stem}${id}`}
          {...itemWithin(faces.whole, () => {
            onTargetCell(editor, run);
          }, refuseMerged)}
        >
          <Icon />
          {t(labelKey)}
        </DropdownMenuItem>
      ))}
      <DropdownMenuSeparator className='my-0' />
      <DropdownMenuItem
        data-testid={`${stem}header`}
        data-ticked={faces.headerIsOn ? 'true' : undefined}
        {...itemWithin(faces.headerReachable, () => {
          onTargetCell(editor, (pos) => {
            toggleHeaderAt(editor, pos, row ? 'row' : 'column');
          });
        })}
      >
        {row ? <PanelTop /> : <PanelLeft />}
        <span className='flex-1 text-start'>
          {t(row ? 'spaces.document.table.headerRow' : 'spaces.document.table.headerColumn')}
        </span>
        <MenuTick on={faces.headerIsOn} />
      </DropdownMenuItem>
      <CellAttributeMenus editor={editor} scope={row ? 'row' : 'column'} stem={stem} />
      <DropdownMenuSeparator className='my-0' />
      {projectId === null ? null : (
        <>
          <DropdownMenuItem
            data-testid={`${stem}addToAgent`}
            {...itemWithin(faces.content, () => {
              onTargetCell(editor, (pos) => {
                const item = tableLineItem(editor as never, pos, scope);
                if (item !== null) void attachToChat(projectId, [item]);
              });
            }, faces.whole ? undefined : refuseMerged)}
          >
            <AGENT_ROW.Icon />
            {t(AGENT_ROW.labelKey)}
          </DropdownMenuItem>
          <DropdownMenuSeparator className='my-0' />
        </>
      )}
      <DropdownMenuItem
        data-testid={`${stem}delete`}
        className='text-status-error-foreground'
        onSelect={() => {
          onTargetCell(editor, (pos) => {
            if (row) deleteRowAt(editor, pos);
            else deleteColumnAt(editor, pos);
          });
        }}
      >
        <DeleteIcon />
        {t(row ? 'spaces.document.table.deleteRow' : 'spaces.document.table.deleteColumn')}
      </DropdownMenuItem>
    </>
  );
}

/**
 * The handle on the edge a row starts at or a column's top edge, and its menu.
 * @param props - What the controller hands it.
 * @param props.orientation - The row or the column.
 * @param props.hideOtherElements - Hides the controller's other elements.
 * @returns The handle, or null while there is nothing to point at.
 */
export function DocumentTableHandle({
  orientation,
  hideOtherElements,
}: TableHandleProps): React.JSX.Element | null {
  const t = useTranslation();
  const editor = useBlockNoteEditor() as unknown as HandleEditor;
  const handles = useExtension(documentTableHandlesExtension);
  const state = useExtensionState(documentTableHandlesExtension);
  const holdsSelection = useHoldsSelection(editor);
  const [open, setOpen] = React.useState(false);
  // The handles are frozen for this handle's drag so the handle, the drag's
  // source, stays in the page and its `dragend` reaches the document
  // (inner#1350 §5.2); frozen, it no longer follows the table, so it is hidden.
  const source = useDragSourceHidden();
  // Gives back the handles a drag off this handle froze. Its end and the
  // unmount both call it, whichever comes first.
  const releaseDrag = React.useRef<(() => void) | null>(null);
  const row = orientation === 'row';

  // What the unmount has to undo, read when it runs: the controller drops a
  // handle whose table was deleted without closing its menu, and the handles
  // stay frozen for every table after it unless this lets them go.
  // Held in a ref and read at unmount, so the cleanup runs once, on unmount,
  // whatever these were last.
  const held = React.useRef({ open: false, hideOtherElements, handles, editor });
  held.current.hideOtherElements = hideOtherElements;
  held.current.handles = handles;
  held.current.editor = editor;
  React.useEffect(
    () => () => {
      const last = held.current;
      releaseDrag.current?.();
      releaseDrag.current = null;
      if (!last.open) return;
      last.handles.unfreezeHandles();
      last.hideOtherElements(false);
      const view = last.editor.prosemirrorView;
      if (view !== undefined && !view.isDestroyed) setTableTarget(view, null);
    },
    [],
  );

  const onOpenChange = React.useCallback(
    (next: boolean): void => {
      const view = editor.prosemirrorView;
      if (view === undefined) return;
      if (next) {
        const pos = state?.cellPos;
        if (pos === undefined) return;
        setTableTarget(view, pos, row ? 'row' : 'column');
        handles.freezeHandles();
        hideOtherElements(true);
      } else {
        setTableTarget(view, null);
        handles.unfreezeHandles();
        hideOtherElements(false);
      }
      held.current.open = next;
      setOpen(next);
    },
    [editor, handles, hideOtherElements, row, state],
  );
  const close = React.useCallback((): void => {
    onOpenChange(false);
  }, [onOpenChange]);
  useCloseWhenTargetGone(editor, open, close);

  // Read against the frame whenever the controller places the handles; it
  // hides them on a scroll. The cell the cell button stands on: the hovered
  // one, while no selection is held (`DocumentTableCellButton`).
  const buttonCell = state?.show === true && !holdsSelection ? (state.cellPos ?? null) : null;
  const placeStyle = React.useMemo<React.CSSProperties | undefined>(() => {
    const place =
      state === undefined
        ? IN_PLACE
        : framePlaceOf(editor.prosemirrorView, state.block.id, row, state.referencePosCell, buttonCell);
    if (place.hidden) return { visibility: 'hidden' };
    return { transform: `translateX(${String(place.shift)}px)` };
  }, [editor, row, state, buttonCell]);

  if (state === undefined || (holdsSelection && !open)) return null;
  const index = row ? state.rowIndex : state.colIndex;
  if (index === undefined) return null;

  return (
    <DropdownMenu open={open} onOpenChange={onOpenChange}>
      <div
        className={cn('doc-table-handle relative flex', source.hidden && 'invisible')}
        style={placeStyle}
        // A layer of the body, belonging on its table (inner#1127).
        {...bodyLayerMark(editor, { block: state.block.id })}
        {...{ [TABLE_CONTROL]: '' }}
      >
        {/* The anchor, and nothing else, as on the block handle: it answers
            no pointer events, so Radix's trigger handlers never run on the
            button beside it. */}
        <DropdownMenuTrigger asChild>
          <span aria-hidden className='pointer-events-none absolute inset-0' />
        </DropdownMenuTrigger>
        <Button
          variant='chrome-ghost'
          size={null}
          aria-label={t(row ? 'spaces.document.table.rowHandle' : 'spaces.document.table.columnHandle')}
          data-testid={row ? 'doc-table-row-handle' : 'doc-table-col-handle'}
          className={
            row
              ? 'flex h-6 w-3 items-center justify-center rounded-chrome-sm border border-border bg-popover [&_svg]:size-3'
              : 'flex h-3 w-6 items-center justify-center rounded-chrome-sm border border-border bg-popover [&_svg]:size-3'
          }
          draggable
          onDragStart={(event) => {
            const view = editor.prosemirrorView;
            const pos = state.cellPos;
            if (view === undefined || pos === undefined || !startTableDrag(view, orientation, pos)) {
              event.preventDefault();
              return;
            }
            event.dataTransfer.effectAllowed = 'move';
            event.dataTransfer.setData(TABLE_LINE_TYPE, '');
            const content = tableLinePreviewContent(view, pos, orientation);
            if (content !== null) setDragPreview(view, event.dataTransfer, content);
            handles.freezeHandles();
            releaseDrag.current = () => {
              handles.unfreezeHandles();
            };
            source.hideAfterStart();
          }}
          onDragEnd={() => {
            releaseDrag.current?.();
            releaseDrag.current = null;
            source.show();
          }}
          onClick={() => {
            onOpenChange(!open);
          }}
        >
          {row ? <GripVertical /> : <GripHorizontal />}
        </Button>
      </div>
      <DropdownMenuContent
        side={row ? 'left' : 'top'}
        align='start'
        rowsClassName='flex flex-col gap-1'
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          editor.focus();
        }}
      >
        {open ? <HandleMenuRows editor={editor} row={row} /> : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
