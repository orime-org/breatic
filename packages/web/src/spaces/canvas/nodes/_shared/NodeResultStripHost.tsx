// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * A picture or video node's result row, bound to its canvas (inner#2037): a click on a result puts it on the node,
 * the split square splits them, both behind the node's lock; a viewer sees the row and changes nothing.
 */

import * as React from 'react';
import { t } from '@breatic/shared';
import { selectNodeResult } from '@web/data/yjs/canvas-space';
import type { RunResultsView } from '@web/data/yjs/node-view';
import { useCanvasContext } from '@web/spaces/canvas/canvas-context';
import { evaluateNodeGate } from '@web/spaces/canvas/node-gate';
import { warnNodeGate } from '@web/spaces/canvas/node-gate-toast';
import { NodeResultStrip } from '@web/spaces/canvas/nodes/_shared/NodeResultStrip';
import { splitNodeResults } from '@web/spaces/canvas/split-node-results';
import { useCurrentUserStore } from '@web/stores/current-user';

interface NodeResultStripHostProps {
  nodeId: string;
  data: RunResultsView & { locked?: boolean };
}

/**
 * The row under a picture or video node, hung just below its frame.
 * @param props - The node.
 * @param props.nodeId - Its id.
 * @param props.data - Its view: its results and its lock.
 * @returns The row, or nothing when the node holds no run of several results.
 */
export const NodeResultStripHost = React.memo(function NodeResultStripHost({ nodeId, data }: NodeResultStripHostProps): React.JSX.Element | null {
  const { projectId, spaceId, readOnly } = useCanvasContext();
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
    if (mayChange()) splitNodeResults(projectId, spaceId, nodeId, userId);
  }, [mayChange, nodeId, projectId, spaceId, userId]);
  if (data.results === undefined) return null;
  return (
    <NodeResultStrip
      nodeId={nodeId}
      results={data.results}
      selectedResult={data.selectedResult}
      split={data.resultsSplit === true}
      onPick={onPick}
      onSplit={onSplit}
      // 8px under the frame, outside it.
      className='absolute left-0 top-full mt-2'
    />
  );
});
