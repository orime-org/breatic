// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { ChevronDown, Columns3, Download, FileInput, LayoutGrid, Rows3, Workflow } from 'lucide-react';
import * as React from 'react';

import { Button } from '@web/components/ui/button';
import { Separator } from '@web/components/ui/separator';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from '@web/components/ui/dropdown-menu';
import { useTranslation } from '@web/i18n/use-translation';
import { SPACE_TYPE_ICON } from '@web/spaces/space-type-icon';
import type { ArrangeLayout } from '@web/spaces/canvas/arrange-layout';
import { NODE_PANEL_GAP_PX } from '@web/spaces/canvas/_shared/NodePanelMount';
import { GroupBackgroundPicker } from '@web/spaces/canvas/GroupBackgroundPicker';

/** A Document Space the selection can be inserted into. */
export interface InsertTarget {
  id: string;
  name: string;
}

/** The look every text button on the toolbar shares. */
export const TOOL_BUTTON = 'gap-1 rounded-chrome px-2 py-1 text-xs text-popover-foreground hover-enabled:bg-accent';

/**
 * How far above the selection the toolbar sits, in screen px: past the node
 * name row hung above each card (a 24px corner control at most, drawn at one
 * size at every zoom) and then the canvas panels' gap.
 */
export const SELECTION_TOOLBAR_OFFSET_PX = 24 + NODE_PANEL_GAP_PX;

/** A menu's offset from its button: the visible 4px gap plus the toolbar's own padding and border. */
export const MENU_SIDE_OFFSET = 4 + 5;

/** The Document Space icon each insert row leads with. */
const DocumentIcon = SPACE_TYPE_ICON.document;

/** The arrange menu's rows, in the order they show. */
const ARRANGE_ROWS: ReadonlyArray<{ layout: ArrangeLayout; key: string; Icon: typeof LayoutGrid }> = [
  { layout: 'grid', key: 'canvas.toolbar.arrangeGrid', Icon: LayoutGrid },
  { layout: 'row', key: 'canvas.toolbar.arrangeRow', Icon: Columns3 },
  { layout: 'column', key: 'canvas.toolbar.arrangeColumn', Icon: Rows3 },
  { layout: 'flow', key: 'canvas.toolbar.arrangeFlow', Icon: Workflow },
];

interface GroupSelectionToolbarProps {
  /** What the selection offers: group a fresh multi-selection, ungroup a selected group, or neither. */
  offer: 'group' | 'ungroup' | 'none';
  /** Group the current multi-selection into a new group. */
  onGroup: () => void;
  /** Ungroup the selected group. */
  onUngroup: () => void;
  /** Background-tint picker open state (ungroup only). */
  bgOpen: boolean;
  /** Background-tint picker open-state change. */
  onBgOpenChange: (open: boolean) => void;
  /** The group's current tint token, or undefined for none. */
  bgValue: string | undefined;
  /** Apply / clear the group tint. */
  onPickBg: (value: string | undefined) => void;
  /** Whether arrange, download and insert into Document are offered (inner#2226). */
  actions: boolean;
  /** Arrange the selection in a layout. */
  onArrange: (layout: ArrangeLayout) => void;
  /** Download the selection's files. */
  onDownload: () => void;
  /** A download is being built: the button holds still until it is handed over. */
  downloading: boolean;
  /** The Project's Document Spaces. */
  documents: ReadonlyArray<InsertTarget>;
  /** Insert the selection at the end of a Document. */
  onInsert: (spaceId: string) => void;
}

/**
 * The floating toolbar shown above a canvas selection: the background-tint
 * picker for a selected Group, then arrange, download and insert into
 * Document for a Group or a multi-selection (inner#2226), then Group or
 * Ungroup. Extracted from CanvasSpace so the offer rendering is unit-testable
 * in isolation and the toolbar chrome can carry `select-none` (ReactFlow's
 * NodeToolbar portals it outside the canvas node, so it escapes the node's
 * user-select:none — without it a stray marquee/drag highlights the button
 * label text and the button reads as "selected").
 * @param root0 - Component props.
 * @param root0.offer - Whether to offer group, ungroup or neither.
 * @param root0.onGroup - Group the current selection.
 * @param root0.onUngroup - Ungroup the selected group.
 * @param root0.bgOpen - Background picker open state.
 * @param root0.onBgOpenChange - Background picker open-state change.
 * @param root0.bgValue - Current group tint token (undefined for none).
 * @param root0.onPickBg - Apply / clear the group tint.
 * @param root0.actions - Whether arrange, download and insert are offered.
 * @param root0.onArrange - Arrange the selection in a layout.
 * @param root0.onDownload - Download the selection's files.
 * @param root0.downloading - A download is being built.
 * @param root0.documents - The Project's Document Spaces.
 * @param root0.onInsert - Insert the selection into a Document.
 * @returns The floating selection toolbar element.
 */
export const GroupSelectionToolbar = React.memo(function GroupSelectionToolbar({
  offer,
  onGroup,
  onUngroup,
  bgOpen,
  onBgOpenChange,
  bgValue,
  onPickBg,
  actions,
  onArrange,
  onDownload,
  downloading,
  documents,
  onInsert,
}: GroupSelectionToolbarProps): React.JSX.Element {
  const t = useTranslation();
  return (
    <div
      data-testid='group-selection-toolbar'
      // `select-none`: ReactFlow's NodeToolbar portals this toolbar outside the
      // canvas node, so it escapes the node's user-select:none — without it a
      // stray marquee/drag selects the button label text (reads as "selected").
      className='flex select-none items-center gap-1 rounded-chrome border border-border bg-popover p-1 shadow-md'
    >
      {offer === 'ungroup' ? (
        <GroupBackgroundPicker
          open={bgOpen}
          onOpenChange={onBgOpenChange}
          value={bgValue}
          onPick={onPickBg}
        />
      ) : null}
      {actions ? (
        <>
          {/* The toolbar menus are modal, as the selection plus's is
              (`SelectionAddButton`), so the canvas cannot pan or zoom under
              an open one and leave it behind its button. */}
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                variant={null}
                size={null}
                type='button'
                data-testid='group-toolbar-arrange'
                icon={<LayoutGrid className='size-3.5' />}
                className={TOOL_BUTTON}
              >
                {t('canvas.toolbar.arrange')}
                <ChevronDown className='size-3 text-muted-foreground' />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align='start' sideOffset={MENU_SIDE_OFFSET}>
              {ARRANGE_ROWS.map(({ layout, key, Icon }) => (
                <DropdownMenuItem key={layout} data-testid={`group-toolbar-arrange-${layout}`} onSelect={() => onArrange(layout)}>
                  <Icon className='me-2 h-4 w-4' aria-hidden='true' />
                  {t(key)}
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
          <Button
            variant={null}
            size={null}
            type='button'
            data-testid='group-toolbar-download'
            loading={downloading}
            icon={<Download className='size-3.5' />}
            onClick={onDownload}
            className={TOOL_BUTTON}
          >
            {t('canvas.toolbar.download')}
          </Button>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                variant={null}
                size={null}
                type='button'
                data-testid='group-toolbar-insert'
                icon={<FileInput className='size-3.5' />}
                className={TOOL_BUTTON}
              >
                {t('canvas.toolbar.insertDocument')}
                <ChevronDown className='size-3 text-muted-foreground' />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align='start' sideOffset={MENU_SIDE_OFFSET}>
              {documents.length === 0 ? (
                <DropdownMenuLabel className='font-normal text-muted-foreground'>
                  {t('canvas.insertDocument.none')}
                </DropdownMenuLabel>
              ) : (
                documents.map((target) => (
                  <DropdownMenuItem key={target.id} onSelect={() => onInsert(target.id)}>
                    <DocumentIcon className='me-2 h-4 w-4 shrink-0' aria-hidden='true' />
                    <span dir='auto' className='truncate'>{target.name}</span>
                  </DropdownMenuItem>
                ))
              )}
            </DropdownMenuContent>
          </DropdownMenu>
        </>
      ) : null}
      {actions && offer !== 'none' ? (
        <Separator orientation='vertical' data-testid='group-toolbar-divider' className='h-4' />
      ) : null}
      {offer === 'ungroup' ? (
        <Button
          variant={null}
          size={null}
          type='button'
          data-testid='group-toolbar-ungroup'
          onClick={onUngroup}
          className={TOOL_BUTTON}
        >
          {t('canvas.group.ungroup')}
        </Button>
      ) : null}
      {offer === 'group' ? (
        <Button
          variant={null}
          size={null}
          type='button'
          data-testid='group-toolbar-group'
          onClick={onGroup}
          className={TOOL_BUTTON}
        >
          {t('canvas.group.group')}
        </Button>
      ) : null}
    </div>
  );
});
