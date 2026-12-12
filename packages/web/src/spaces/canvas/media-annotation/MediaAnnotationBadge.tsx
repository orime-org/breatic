// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import * as React from 'react';
import { MessageSquare } from 'lucide-react';
import * as Y from 'yjs';

import { CANVAS_NODES_KEY, type MediaAnnotationNodeType } from '@breatic/shared';
import { Button } from '@web/components/ui/button';
import { Tooltip, TooltipContent, TooltipTrigger } from '@web/components/ui/tooltip';
import { docName, getDoc } from '@web/data/yjs/manager';
import { useTranslation } from '@web/i18n/use-translation';
import { cn } from '@web/lib/utils';
import { useCanvasContext, useCanvasSession } from '@web/spaces/canvas/canvas-context';
import { annotationsForAgent } from '@web/spaces/canvas/media-annotation/media-annotation-agent';
import { mediaAnnotationThreadsOf } from '@web/spaces/canvas/media-annotation/media-annotation-store';
import { NodeIdContext } from '@web/spaces/canvas/nodes/_shared/node-id-context';

/** Props for {@link MediaAnnotationBadge}. */
interface MediaAnnotationBadgeProps {
  kind: MediaAnnotationNodeType;
  /** What the node shows; notes on anything else are not counted. */
  content: string | undefined;
  /** Where the caller places it. */
  className?: string;
}

/**
 * How many notes on what a node shows are open, followed as the canvas document changes.
 * @param doc - The canvas document.
 * @param nodeId - The node.
 * @param kind - Its type.
 * @param content - What it shows.
 * @returns The count.
 */
function useOpenAnnotationCount(doc: Y.Doc, nodeId: string, kind: MediaAnnotationNodeType, content: string | undefined): number {
  const subscribe = React.useCallback((notify: () => void): (() => void) => {
    const nodes = doc.getMap<Y.Map<unknown>>(CANVAS_NODES_KEY);
    /**
     * Tell React of a change under this node, or of the node coming or going.
     * @param events - The document's changes in one transaction.
     */
    const onChange = (events: Array<Y.YEvent<Y.AbstractType<unknown>>>): void => {
      if (events.some((event) => event.path[0] === nodeId || (event instanceof Y.YMapEvent && event.target === nodes && event.keysChanged.has(nodeId)))) notify();
    };
    nodes.observeDeep(onChange);
    return () => nodes.unobserveDeep(onChange);
  }, [doc, nodeId]);
  const count = React.useCallback(
    (): number => annotationsForAgent(mediaAnnotationThreadsOf(doc, nodeId)?.toJSON(), { kind, content }).filter((note) => note.current && !note.resolved).length,
    [doc, nodeId, kind, content],
  );
  return React.useSyncExternalStore(subscribe, count);
}

/**
 * A media node's annotation mark, opening its annotations when pressed (inner#2222). With open notes on what the node
 * shows it stays on screen with their count, so a node with notes is known at a glance; with none open it is a bare
 * icon that shows while the pointer is on the node, as the full-screen button does. Either way it opens the annotations
 * straight from the node. It is drawn on the same dark scrim as that button.
 * @param root0 - Component props.
 * @param root0.kind - The node's type.
 * @param root0.content - What the node shows.
 * @param root0.className - Where the caller places it.
 * @returns The mark.
 */
export function MediaAnnotationBadge({ kind, content, className }: MediaAnnotationBadgeProps): React.JSX.Element {
  const t = useTranslation();
  const nodeId = React.useContext(NodeIdContext) ?? '';
  const { projectId, spaceId } = useCanvasContext();
  const doc = React.useMemo(() => getDoc(docName.canvasSpace(projectId, spaceId)), [projectId, spaceId]);
  const open = useCanvasSession((s) => s.setMediaAnnotationNode);
  const count = useOpenAnnotationCount(doc, nodeId, kind, content);
  const label = count === 0 ? t('canvas.nodeMenu.annotate') : t('canvas.mediaAnnotation.openCount', { count });
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type='button'
          variant={null}
          size={null}
          aria-label={label}
          data-testid='media-annotation-badge'
          onClick={(event) => {
            event.stopPropagation();
            open(nodeId);
          }}
          className={cn(
            'nodrag inline-flex h-[var(--btn-inline)] min-w-[var(--btn-inline)] items-center justify-center gap-1 rounded-chrome bg-black/50 px-1.5 text-xs font-medium tabular-nums text-white hover:bg-black/70 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-white',
            count === 0 && 'opacity-0 transition-opacity focus-visible:opacity-100 group-hover/media:opacity-100',
            className,
          )}
        >
          <MessageSquare className='h-3.5 w-3.5' aria-hidden='true' />
          {count === 0 ? null : count}
        </Button>
      </TooltipTrigger>
      {/* Through the body: a canvas node clips its children. */}
      <TooltipContent portal>{label}</TooltipContent>
    </Tooltip>
  );
}
