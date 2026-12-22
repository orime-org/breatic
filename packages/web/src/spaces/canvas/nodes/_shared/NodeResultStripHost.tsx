// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * A picture, video or sound node's result row, bound to its canvas (inner#2037): a click on a result puts it on the node,
 * the split square splits them, both behind the node's lock, and puts the group it built in front of the user; a
 * viewer or commenter sees the row and changes nothing. The row waits while a run is in flight on the node.
 */

import * as React from 'react';
import { t, type NodeTaskCounts } from '@breatic/shared';
import { selectNodeResult } from '@web/data/yjs/canvas-space';
import type { RunResultsView } from '@web/data/yjs/node-view';
import { useCanvasActions } from '@web/spaces/canvas/canvas-actions';
import { useCanvasContext } from '@web/spaces/canvas/canvas-context';
import { evaluateNodeGate } from '@web/spaces/canvas/node-gate';
import { warnNodeGate } from '@web/spaces/canvas/node-gate-toast';
import { NodeResultStrip } from '@web/spaces/canvas/nodes/_shared/NodeResultStrip';
import { splitNodeResults } from '@web/spaces/canvas/split-node-results';
import { useCurrentUserStore } from '@web/stores/current-user';

interface NodeResultStripHostProps {
  nodeId: string;
  /** What the node holds. */
  medium: 'image' | 'video' | 'audio';
  data: RunResultsView & { locked?: boolean; taskCounts?: NodeTaskCounts };
  /** Whether the canvas zoom leaves a square big enough to hit, as the finished task counts are. */
  shown: boolean;
}

/**
 * The row under a picture, video or sound node, hung just below its frame.
 * @param props - The node.
 * @param props.nodeId - Its id.
 * @param props.medium - What it holds.
 * @param props.data - Its view: its results, its lock and its task counts.
 * @param props.shown - Whether the canvas zoom leaves a square big enough to hit.
 * @returns The row, or nothing when the node holds no run of several results.
 */
export const NodeResultStripHost = React.memo(function NodeResultStripHost({ nodeId, medium, data, shown }: NodeResultStripHostProps): React.JSX.Element | null {
  const { projectId, spaceId, readOnly } = useCanvasContext();
  const { showSplitGroup } = useCanvasActions();
  const userId = useCurrentUserStore((s) => s.user?.id) ?? '';
  const locked = data.locked === true;
  /**
   * Whether this person may change the node now; a lock says so on a toast.
   * @returns True when the change may go ahead.
   */
  const mayChange = React.useCallback((): boolean => {
    if (readOnly) return false;
    const block = evaluateNodeGate({ locked });
    if (block !== null) warnNodeGate(t(block.toastKey));
    return block === null;
  }, [locked, readOnly]);
  const onPick = React.useCallback((index: number): void => {
    if (mayChange()) selectNodeResult(projectId, spaceId, nodeId, index);
  }, [mayChange, nodeId, projectId, spaceId]);
  const onSplit = React.useCallback((): void => {
    if (!mayChange()) return;
    const group = splitNodeResults(projectId, spaceId, nodeId, userId);
    if (group !== undefined) showSplitGroup?.(nodeId, group);
  }, [mayChange, nodeId, projectId, spaceId, userId, showSplitGroup]);
  if (data.results === undefined) return null;
  return (
    <NodeResultStrip
      nodeId={nodeId}
      medium={medium}
      results={data.results}
      selectedResult={data.selectedResult}
      running={(data.taskCounts?.running ?? 0) > 0}
      shown={shown}
      onPick={onPick}
      onSplit={onSplit}
      // Under the frame, outside it; the row keeps its own gap.
      className='absolute inset-s-0 top-full'
    />
  );
});
