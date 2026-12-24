// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The row of a node's results under its frame (inner#2037 design 2.3): one square per result of its last run that
 * made several, the one the node shows framed, a failed one marked and saying why on hover; with two or more
 * that succeeded, a last square splits them into nodes of their own, again on every press. It gives way
 * to any panel open on its node and to a run in flight on it, and keeps its screen size at any canvas zoom the way the
 * task-count column does (`flow-node-types.tsx`). More than eight results wrap into rows of eight, and more than three
 * rows scroll beside the split square, the fourth showing by half; the row holding the result the node shows is in view
 * when they appear, and every preview opens above the first row (inner#2467).
 */

import * as React from 'react';
import { AlertCircle, Film, Music, Split } from 'lucide-react';
import type { NodeResultCell, NodeTaskResult } from '@breatic/shared';
import { PreviewImg } from '@web/components/PreviewImg';
import { Button } from '@web/components/ui/button';
import { ScrollArea } from '@web/components/ui/scroll-area';
import { Tooltip, TooltipContent, TooltipTrigger } from '@web/components/ui/tooltip';
import { useKeyFailureWords } from '@web/features/byok/key-failure-words';
import { useRevealHeld } from '@web/lib/reveal-within';
import { useTranslation } from '@web/i18n/use-translation';
import { cn } from '@web/lib/utils';
import { TRANSPARENCY_BACKDROP } from '@web/spaces/canvas/_shared/checkerboard';
import { useCanvasContext, useCanvasSession } from '@web/spaces/canvas/canvas-context';
import { failureSentence } from '@web/spaces/canvas/failure-sentence';
import { HoverPreview, type HoverPreviewKind } from '@web/spaces/canvas/nodes/_shared/HoverPreview';
import { ZoomCounterScaled } from '@web/spaces/canvas/nodes/_shared/ZoomCounterScaled';

export interface NodeResultStripProps {
  nodeId: string;
  /** What the node holds, for a refusal's format list. */
  medium: 'image' | 'video' | 'audio';
  /** The results of the node's last run that made several, in cell order. */
  results: NodeResultCell[] | undefined;
  /** The cell the node shows. */
  selectedResult: number | undefined;
  /** Whether the node has a run in flight, whose results are still to come. */
  running?: boolean;
  /** Whether the canvas zoom leaves a square big enough to hit (`cellMeetsTargetSize`), as the task counts are. */
  shown?: boolean;
  /** Put a cell's result on the node. */
  onPick: (index: number) => void;
  /** Split the results into nodes of their own. */
  onSplit: () => void;
  className?: string;
}

/** One square of the row, the node history row's thumbnail (`NodeHistoryRow`). */
const CELL = 'h-[46px] w-[46px] shrink-0 overflow-hidden rounded-content-sm border bg-muted';

/** How many squares a row holds, and how many are drawn before the rows scroll. */
const PER_ROW = 8;
const UNSCROLLED = PER_ROW * 3;

/**
 * The row of a node's results.
 * @param props - The node's results and what a click does.
 * @returns The row, or nothing for a run of one result or while a panel is open on the node.
 */
export const NodeResultStrip = React.memo(function NodeResultStrip({
  nodeId,
  medium,
  results,
  selectedResult,
  running = false,
  shown = true,
  onPick,
  onSplit,
  className,
}: NodeResultStripProps): React.JSX.Element | null {
  const t = useTranslation();
  const keys = useKeyFailureWords();
  // A mini-tool open on the node is a panel hosted on it, so the host check covers both.
  const panelOpen = useCanvasSession((s) => s.panelHostId === nodeId);
  const { projectId } = useCanvasContext();
  const top = React.useRef<HTMLDivElement>(null);
  const [scroller, setScroller] = React.useState<HTMLDivElement | null>(null);
  useRevealHeld(scroller);
  if (results === undefined || results.length < 2 || panelOpen || running || !shown) return null;
  const done = results.filter((cell) => cell.status === 'done').length;
  const draftLabel = t('canvas.generatePanel.param.draft');
  const scrolls = results.length > UNSCROLLED;
  const rows = (
    <div ref={scrolls ? undefined : top} data-testid='result-rows' className={cn('gap-1', results.length > PER_ROW ? 'grid w-max grid-cols-8' : 'flex')}>
      {results.map((cell, index) =>
        cell.status === 'done' ? (
          // Cells are positional: a run's cells never reorder.
          <HoverPreview key={index} {...previewOf(cell.result, medium)} projectId={projectId || undefined} alt='' followCanvas above={top}>
            <Button
              variant={null}
              size={null}
              data-testid={`node-result-${String(index)}`}
              aria-pressed={index === selectedResult}
              onClick={() => onPick(index)}
              className={cn(
                CELL,
                'relative flex items-center justify-center p-0 text-muted-foreground transition-colors',
                index === selectedResult ? 'border-active-border' : 'border-border hover-enabled:border-foreground-disabled',
              )}
            >
              <CellPicture result={cell.result} medium={medium} />
              {/* A draft cell says so over its picture, as the Motion video tag does (inner#2410, inner#2425). */}
              {cell.result.draft === undefined ? null : (
                <span data-testid='result-cell-draft' className='pointer-events-none absolute inset-s-0.5 top-0.5 rounded-chrome-sm bg-black/60 px-1 text-2xs text-white'>
                  {draftLabel}
                </span>
              )}
            </Button>
          </HoverPreview>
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
                className={cn(CELL, 'flex cursor-default items-center justify-center border-border text-status-error')}
              >
                <AlertCircle className='h-4 w-4' />
              </Button>
            </TooltipTrigger>
            {/* Through the body: the next node would cover a tip drawn inside this one. */}
            <TooltipContent portal side='bottom' dir='auto' className='max-w-xs break-words'>{failureSentence(cell.reason, t, medium, keys)}</TooltipContent>
          </Tooltip>
        ),
      )}
    </div>
  );
  return (
    // Counter-scaled from its top-left corner on the node header's factor, with the gap inside the scaled box so it
    // holds the same screen distance the row does, as the task-count column is.
    <ZoomCounterScaled className={cn('nodrag origin-top-left', className)}>
      <div data-testid='node-result-strip' className='flex items-start gap-1 pt-2'>
        {scrolls
          ? <ScrollArea ref={top} data-testid='result-scroll' className='nowheel shrink-0' viewportRef={setScroller} viewportClassName='max-h-[173px]'>{rows}</ScrollArea>
          : rows}
        {done >= 2 && (
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant={null}
                size={null}
                data-testid='node-result-split'
                onClick={onSplit}
                className={cn(
                  CELL,
                  'flex items-center justify-center border-border bg-card text-muted-foreground transition-colors',
                  'hover-enabled:bg-accent hover-enabled:text-foreground',
                )}
              >
                <Split className='h-4 w-4' />
              </Button>
            </TooltipTrigger>
            <TooltipContent portal side='bottom'>{t('canvas.resultStrip.split', { count: done })}</TooltipContent>
          </Tooltip>
        )}
      </div>
    </ZoomCounterScaled>
  );
});

/**
 * A result's hover preview, as the history row opens one (`previewFor` in `NodeHistoryRow`): the picture itself, a
 * playable video with its cover as the poster, or a playable sound.
 * @param result - A result that succeeded.
 * @param medium - What the node holds.
 * @returns The preview's kind and sources.
 */
function previewOf(result: NodeTaskResult, medium: NodeResultStripProps['medium']): { kind: HoverPreviewKind; src: string; poster?: string } {
  if (medium === 'video') return { kind: 'video', src: result.content, poster: result.coverUrl ?? undefined };
  if (medium === 'audio') return { kind: 'audio', src: result.content };
  return { kind: 'image', src: result.content };
}

/**
 * The small picture of a result: the whole picture fitted into the square, a video's cover, a film icon for a video with
 * none, or a music icon for a sound.
 * @param props - The result.
 * @param props.result - A result that succeeded.
 * @param props.medium - What the node holds.
 * @returns The picture.
 */
function CellPicture({ result, medium }: { result: NodeTaskResult; medium: NodeResultStripProps['medium'] }): React.JSX.Element {
  if (medium === 'audio') return <Music className='h-4 w-4' aria-hidden='true' />;
  const picture = medium === 'video' ? result.coverUrl : result.content;
  if (picture === null || picture === '') return <Film className='h-4 w-4' aria-hidden='true' />;
  return <PreviewImg src={picture} alt='' draggable={false} className='max-h-full max-w-full' style={TRANSPARENCY_BACKDROP} />;
}
