// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The row of a node's results under its frame (inner#2037 design 2.3): one square per result of its last run that
 * asked for several, the one the node shows framed, a failed one marked and saying why on hover; with two or more
 * that succeeded, a last square splits them into nodes of their own, and turns into a tick once it has. It gives way
 * to any panel open on its node and to a run in flight on it, and keeps its screen size at any canvas zoom the way the
 * task-count column does (`flow-node-types.tsx`).
 */

import * as React from 'react';
import { Check, ImageOff, Split, Video } from 'lucide-react';
import type { NodeResultCell } from '@breatic/shared';
import { PreviewImg } from '@web/components/PreviewImg';
import { Button } from '@web/components/ui/button';
import { Tooltip, TooltipContent, TooltipTrigger } from '@web/components/ui/tooltip';
import { useTranslation } from '@web/i18n/use-translation';
import { cn } from '@web/lib/utils';
import { useCanvasSession } from '@web/spaces/canvas/canvas-context';
import { failureSentence } from '@web/spaces/canvas/failure-sentence';
import { NodeScaleContext } from '@web/spaces/canvas/nodes/_shared/node-scale';
import { miniToolOpenOn } from '@web/stores/canvas-session';

export interface NodeResultStripProps {
  nodeId: string;
  /** The results of the node's last run that asked for several, in cell order. */
  results: NodeResultCell[] | undefined;
  /** The cell the node shows. */
  selectedResult: number | undefined;
  /** Whether the results were already split into nodes of their own. */
  split: boolean;
  /** Whether the node has a run in flight, whose results are still to come. */
  running?: boolean;
  /** Put a cell's result on the node. */
  onPick: (index: number) => void;
  /** Split the results into nodes of their own. */
  onSplit: () => void;
  className?: string;
}

/** One square of the row. */
const CELL = 'h-10 w-10 shrink-0 rounded-chrome-sm border';

/**
 * The row of a node's results.
 * @param props - The node's results and what a click does.
 * @returns The row, or nothing for a run of one result or while a panel is open on the node.
 */
export const NodeResultStrip = React.memo(function NodeResultStrip({
  nodeId,
  results,
  selectedResult,
  split,
  running = false,
  onPick,
  onSplit,
  className,
}: NodeResultStripProps): React.JSX.Element | null {
  const t = useTranslation();
  const scale = React.useContext(NodeScaleContext);
  const panelOpen = useCanvasSession((s) => s.panelHostId === nodeId || miniToolOpenOn(nodeId)(s) !== null);
  if (results === undefined || results.length < 2 || panelOpen || running) return null;
  const done = results.filter((cell) => cell.status === 'done').length;
  return (
    // Counter-scaled from its top-left corner on the node header's factor, with the gap inside the scaled box so it
    // holds the same screen distance the row does, as the task-count column is.
    <div className={cn('nodrag', className)} style={{ transform: `scale(${String(scale)})`, transformOrigin: 'top left' }}>
      <div data-testid='node-result-strip' className='flex items-center gap-1.5 pt-2'>
        {results.map((cell, index) =>
          cell.status === 'done' ? (
            <Button
            // Cells are positional: a run's cells never reorder.
              key={index}
              variant={null}
              size={null}
              data-testid={`node-result-${String(index)}`}
              aria-pressed={index === selectedResult}
              onClick={() => onPick(index)}
              className={cn(
                CELL,
                'overflow-hidden bg-muted p-0.5 transition-colors',
                index === selectedResult ? 'border-status-selected' : 'border-transparent hover-enabled:border-input',
              )}
            >
              <CellPicture cell={cell} />
            </Button>
          ) : (
            <Tooltip key={index}>
              <TooltipTrigger asChild>
                <Button
                  variant={null}
                  size={null}
                  data-testid={`node-result-${String(index)}`}
                  data-failed='true'
                  aria-disabled='true'
                  aria-pressed={false}
                  className={cn(CELL, 'flex cursor-default items-center justify-center border-border bg-muted text-status-error')}
                >
                  <ImageOff className='h-4 w-4' />
                </Button>
              </TooltipTrigger>
              <TooltipContent side='bottom'>{failureSentence(cell.reason, t)}</TooltipContent>
            </Tooltip>
          ),
        )}
        {done >= 2 && (
          <Tooltip>
            <TooltipTrigger asChild>
              {/* A disabled button takes no pointer, so the tip hangs on its wrapper. */}
              <span className='inline-flex'>
                <Button
                  variant={null}
                  size={null}
                  data-testid='node-result-split'
                  data-split={split ? 'done' : undefined}
                  disabled={split}
                  onClick={onSplit}
                  className={cn(
                    CELL,
                    'flex items-center justify-center border-border bg-card text-muted-foreground transition-colors',
                    'hover-enabled:bg-accent hover-enabled:text-foreground disabled:cursor-not-allowed disabled:opacity-50',
                  )}
                >
                  {split ? <Check className='h-4 w-4' /> : <Split className='h-4 w-4' />}
                </Button>
              </span>
            </TooltipTrigger>
            <TooltipContent side='bottom'>{split ? t('canvas.resultStrip.splitDone') : t('canvas.resultStrip.split', { count: done })}</TooltipContent>
          </Tooltip>
        )}
      </div>
    </div>
  );
});

/**
 * The small picture of a result: the picture itself, or a video's cover.
 * @param props - The cell.
 * @param props.cell - A result that succeeded.
 * @returns The picture.
 */
function CellPicture({ cell }: { cell: Extract<NodeResultCell, { status: 'done' }> }): React.JSX.Element {
  const isVideo = cell.result.mimeType?.startsWith('video/') === true;
  // Its cover when it has one; a video with none has no picture to show.
  const picture = cell.result.coverUrl ?? (isVideo ? null : cell.result.content);
  if (picture === null || picture === '') {
    return (
      <span className='flex h-full w-full items-center justify-center text-muted-foreground'>
        <Video className='h-4 w-4' />
      </span>
    );
  }
  return <PreviewImg src={picture} alt='' draggable={false} className='block h-full w-full rounded-content-xs object-cover' />;
}
