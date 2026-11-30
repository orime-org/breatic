// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { ChevronDown } from 'lucide-react';
import * as React from 'react';

import { Button } from '@web/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@web/components/ui/dropdown-menu';
import { Separator } from '@web/components/ui/separator';
import { useTranslation } from '@web/i18n/use-translation';
import { MENU_SIDE_OFFSET, TOOL_BUTTON } from '@web/spaces/canvas/GroupSelectionToolbar';
import type { NodeMenuTool } from '@web/spaces/canvas/NodeContextMenu';
import { MINI_TOOL_ICONS } from '@web/spaces/canvas/mini-tool/tool-icons';

/** How many tools the bar shows as buttons; the rest go under More (inner#2253 demo). */
export const NODE_TOOLS_BAR_INLINE = 5;

interface NodeToolsBarProps {
  /** The node's tools, in the right-click Tools submenu's order. */
  tools: readonly NodeMenuTool[];
  /** Run one tool, as the submenu's row does. */
  onPick: (toolId: string) => void;
}

/**
 * The tools of a clicked node, shown above it (inner#2253): the first few as
 * buttons, the rest under More, in the right-click Tools submenu's order.
 * CanvasSpace places it with ReactFlow's NodeToolbar.
 * @param props - Component props.
 * @param props.tools - The node's tools.
 * @param props.onPick - Called with the picked tool's id.
 * @returns The tools bar.
 */
export const NodeToolsBar = React.memo(function NodeToolsBar({
  tools,
  onPick,
}: NodeToolsBarProps): React.JSX.Element {
  const t = useTranslation();
  const inline = tools.slice(0, NODE_TOOLS_BAR_INLINE);
  const rest = tools.slice(NODE_TOOLS_BAR_INLINE);
  return (
    <div
      data-testid='node-tools-bar'
      // NodeToolbar portals the bar outside the node, past its user-select:none.
      className='flex select-none items-center gap-1 rounded-chrome border border-border bg-popover p-1 shadow-md'
    >
      {inline.map((tool) => {
        const Icon = MINI_TOOL_ICONS[tool.icon];
        return (
          <Button
            key={tool.id}
            variant={null}
            size={null}
            type='button'
            data-testid={`node-tools-bar-tool-${tool.id}`}
            icon={<Icon className='size-3.5' />}
            onClick={() => onPick(tool.id)}
            className={TOOL_BUTTON}
          >
            {t(tool.labelKey)}
          </Button>
        );
      })}
      {rest.length > 0 ? (
        <>
          <Separator orientation='vertical' className='h-4' />
          <DropdownMenu modal={false}>
            <DropdownMenuTrigger asChild>
              <Button variant={null} size={null} type='button' data-testid='node-tools-bar-more' className={TOOL_BUTTON}>
                {t('canvas.toolsBar.more')}
                <ChevronDown className='size-3 text-muted-foreground' />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align='start' sideOffset={MENU_SIDE_OFFSET}>
              {rest.map((tool, index) => {
                const Icon = MINI_TOOL_ICONS[tool.icon];
                return (
                  <React.Fragment key={tool.id}>
                    {index > 0 && tool.model !== rest[index - 1].model ? <DropdownMenuSeparator /> : null}
                    <DropdownMenuItem data-testid={`node-tools-bar-more-tool-${tool.id}`} onSelect={() => onPick(tool.id)}>
                      <Icon className='mr-2 h-4 w-4' aria-hidden='true' />
                      {t(tool.labelKey)}
                    </DropdownMenuItem>
                  </React.Fragment>
                );
              })}
            </DropdownMenuContent>
          </DropdownMenu>
        </>
      ) : null}
    </div>
  );
});
