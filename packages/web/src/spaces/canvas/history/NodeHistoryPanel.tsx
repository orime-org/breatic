// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { History, Loader2, RotateCw } from 'lucide-react';
import * as React from 'react';

import { Button } from '@web/components/ui/button';
import { CanvasPanel } from '@web/spaces/canvas/_shared/CanvasPanel';
import { ScrollArea } from '@web/components/ui/scroll-area';
import { Skeleton } from '@web/components/ui/skeleton';
import type { NodeHistoryEntry } from '@web/data/api/canvas';
import { useTranslation } from '@web/i18n/use-translation';
import { useScrolledToEnd } from '@web/lib/use-scrolled-to-end';
import { NextPageFailed } from '@web/ui/NextPageFailed';
import {
  NodeHistoryRow,
  type HistoryModality,
} from '@web/spaces/canvas/history/NodeHistoryRow';

/** Props for {@link NodeHistoryPanel}. */
export interface NodeHistoryPanelProps {
  /** Loaded rows, newest first, deduped. */
  entries: NodeHistoryEntry[];
  /** Total rows matching the node (for the header count). */
  total: number;
  /** The host node's modality. */
  modality: HistoryModality;
  /** The node's Project, for the rows' video previews. */
  projectId: string;
  /** Id of the row to tag "current" (the node's live content), or null. */
  currentEntryId: string | null;
  /** Id of the row a task row's View opened the history at, once loaded. */
  focusedEntryId: string | null;
  /** The first page is still loading (past the grace delay) → skeleton (#1812). */
  isLoading: boolean;
  /** The first page load errored (no data) → in-panel error + retry (#1812). */
  isError: boolean;
  /** Retry the first-page load — the in-panel error button calls this (#1812). */
  onRetry: () => void;
  /** An older page is available. */
  hasNextPage: boolean;
  /** Any fetch is in flight; the next page waits for it. */
  isFetching: boolean;
  /** A next-page fetch is in flight. */
  isFetchingNextPage: boolean;
  /** The next page did not arrive. */
  pageFailed: boolean;
  /** Load the next (older) page — the scroll sentinel calls this. */
  onLoadMore: () => void;
  /** Restore an entry onto the node. */
  onRestore: (entry: NodeHistoryEntry) => void;
  /** Close the panel. */
  onClose: () => void;
}

/**
 * The node-history browse + restore panel body (#1619) — presentational. Shows
 * a header with the total, then one of: a loading skeleton, an in-panel error +
 * retry, the empty hint, or the scrollable row list with an infinite-scroll
 * sentinel. The container defers mounting past a short grace delay so a fast
 * load never flashes the skeleton (#1812, C hybrid); once shown, the panel owns
 * its loading + error presentation. Restore and paging are handled by the
 * caller (the container owns the query + gate).
 * @param root0 - Component props.
 * @param root0.entries - Loaded rows.
 * @param root0.total - Total rows for the header count.
 * @param root0.modality - Host node modality.
 * @param root0.projectId - The node's Project.
 * @param root0.currentEntryId - Row id to tag "current", or null.
 * @param root0.focusedEntryId - Row id to outline and scroll to, or null.
 * @param root0.isLoading - First page still loading → skeleton.
 * @param root0.isError - First page load errored → in-panel error + retry.
 * @param root0.onRetry - Retry the first-page load.
 * @param root0.hasNextPage - An older page is available.
 * @param root0.isFetching - Any fetch is in flight.
 * @param root0.isFetchingNextPage - A page fetch is in flight.
 * @param root0.pageFailed - The next page did not arrive.
 * @param root0.onLoadMore - Load the next page.
 * @param root0.onRestore - Restore an entry onto the node.
 * @param root0.onClose - Close the panel.
 * @returns The panel body (rendered inside the container's `NodeToolbar`).
 */
export const NodeHistoryPanel = React.memo(function NodeHistoryPanel({
  entries,
  total,
  modality,
  projectId,
  currentEntryId,
  focusedEntryId,
  isLoading,
  isError,
  onRetry,
  hasNextPage,
  isFetching,
  isFetchingNextPage,
  pageFailed,
  onLoadMore,
  onRestore,
  onClose,
}: NodeHistoryPanelProps): React.JSX.Element {
  const t = useTranslation();
  const { scrollerRef, sentinelRef } = useScrolledToEnd({
    enabled: hasNextPage && !isFetching,
    onReachEnd: onLoadMore,
    // A page that did not arrive waits for the button or a scroll toward the end.
    failed: pageFailed,
  });
  // Scrolled to once, when the focused row first renders; the user's own
  // scrolling after that is theirs.
  const viewportRef = React.useRef<HTMLDivElement>(null);
  React.useEffect(() => {
    const viewport = viewportRef.current;
    if (focusedEntryId === null || viewport === null) return;
    const row = Array.from(
      viewport.querySelectorAll<HTMLElement>('[data-entry-id]'),
    ).find((element) => element.dataset.entryId === focusedEntryId);
    if (row === undefined) return;
    viewport.scrollTop +=
      row.getBoundingClientRect().top - viewport.getBoundingClientRect().top;
  }, [focusedEntryId]);

  return (
    // `nowheel` + `nodrag`: the panel floats over the ReactFlow canvas, which
    // otherwise captures the wheel to zoom — so the list would never scroll on
    // wheel (only the scrollbar drag worked). ReactFlow checks ancestors, so
    // putting them on the panel root frees the whole panel: the inner
    // ScrollArea scrolls on wheel, and dragging the panel never moves the node.
    <CanvasPanel
      title={
        <span className='text-sm font-semibold'>
          {t('canvas.history.title')}
        </span>
      }
      aside={
        total > 0 ? (
          <span className='text-2xs tabular-nums text-muted-foreground'>
            {t('canvas.history.count', { count: total })}
          </span>
        ) : null
      }
      closeLabel={t('canvas.history.close')}
      closeTestId='node-history-close'
      onClose={onClose}
    >
      {isLoading ? (
        <div
          className='flex flex-col gap-1 px-1.5 pb-2'
          data-testid='node-history-loading'
          role='status'
          aria-busy='true'
          aria-label={t('canvas.history.title')}
        >
          {[0, 1, 2].map((i) => (
            // Mirrors NodeHistoryRow's first two columns (46px thumb + text,
            // same gap / padding) so data replacing the skeleton doesn't jump;
            // the row's trailing `auto` action column is omitted while loading.
            <div
              key={i}
              className='grid grid-cols-[46px_1fr] items-center gap-2.5 px-1.5 py-1.5'
            >
              <Skeleton className='h-[46px] w-[46px] shrink-0 rounded-content-sm' />
              <div className='flex min-w-0 flex-col gap-0.5'>
                <Skeleton className='h-3 w-2/3 rounded-content-sm' />
                <Skeleton className='h-2.5 w-1/3 rounded-content-sm' />
              </div>
            </div>
          ))}
        </div>
      ) : isError ? (
        <div
          className='flex flex-col items-center gap-2 px-6 py-7 text-center'
          data-testid='node-history-error'
          role='alert'
        >
          <span className='text-xs text-status-error'>
            {t('canvas.history.loadError')}
          </span>
          <Button
            type='button'
            variant={null}
            size={null}
            data-testid='node-history-retry'
            onClick={onRetry}
            className='inline-flex items-center gap-1 rounded-content-sm border border-border px-2 py-1 text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring'
          >
            <RotateCw className='h-3 w-3' aria-hidden='true' />
            {t('canvas.history.retry')}
          </Button>
        </div>
      ) : entries.length === 0 ? (
        <div
          className='flex flex-col items-center gap-2.5 px-6 py-7 text-center'
          data-testid='node-history-empty'
        >
          <History className='h-8 w-8 text-muted-foreground' aria-hidden='true' />
          <span className='text-sm font-semibold'>
            {t('canvas.history.empty.title')}
          </span>
          <span className='max-w-[246px] text-xs leading-relaxed text-muted-foreground'>
            {t('canvas.history.empty.hint')}
          </span>
        </div>
      ) : (
        <div ref={scrollerRef}>
          <ScrollArea
            viewportRef={viewportRef}
            viewportClassName='max-h-[318px] px-1.5 pb-1.5'
          >
            <div className='flex flex-col gap-0.5'>
              {entries.map((entry) => (
                <NodeHistoryRow
                  key={entry.id}
                  entry={entry}
                  modality={modality}
                  projectId={projectId}
                  isCurrent={entry.id === currentEntryId}
                  isFocused={entry.id === focusedEntryId}
                  onRestore={onRestore}
                />
              ))}
            </div>
            <div ref={sentinelRef} aria-hidden='true' />
            <div className='flex items-center justify-center py-2 text-2xs tracking-wider text-muted-foreground'>
              {isFetchingNextPage ? (
                <Loader2 className='h-3.5 w-3.5 animate-spin' aria-hidden='true' />
              ) : pageFailed ? (
                <NextPageFailed testId='node-history-page-error' onRetry={onLoadMore} />
              ) : !hasNextPage ? (
                <span>· {t('canvas.history.end')} ·</span>
              ) : null}
            </div>
          </ScrollArea>
        </div>
      )}
    </CanvasPanel>
  );
});
