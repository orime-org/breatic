// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import * as Y from 'yjs';
import { CANVAS_NODES_KEY, nodeMediaOf, t } from '@breatic/shared';

import { canvasApi } from '@web/data/api/canvas';
import { isNodeLocked, replaceTextBody, restoreNodeMedia, type SnapshotNode } from '@web/data/yjs/canvas-space';
import { docName, getDoc, hasDoc } from '@web/data/yjs/manager';
import { snapshotNodeData } from '@web/data/yjs/node-data-snapshot';
import { checkAdd } from '@web/data/yjs/space-write';
import { toast } from '@web/lib/toast';
import { doneResultsOf } from '@web/spaces/canvas/node-clipboard';
import { evaluateNodeGate } from '@web/spaces/canvas/node-gate';
import { warnNodeGate } from '@web/spaces/canvas/node-gate-toast';
import { collectAddresses, fillMissingMedia, historyItems } from '@web/spaces/canvas/paste-addresses';

/** What a replacement needs. */
export interface ReplaceNodeContentInput {
  projectId: string;
  spaceId: string;
  /** The node whose content is replaced. */
  targetId: string;
  /** The node the content comes from. */
  sourceId: string;
  /** Whether the user can no longer edit, read when the server answers. */
  readOnly: () => boolean;
  /** Told once the node's history holds both contents, so a history panel open on it reads them again. */
  onRecorded: () => void;
}

/**
 * A node as it stands in the document.
 * @param nodes - The canvas's nodes.
 * @param id - The node.
 * @returns Its type and data, or undefined when it is gone.
 */
function snapshotOf(nodes: Y.Map<Y.Map<unknown>>, id: string): SnapshotNode | undefined {
  const node = nodes.get(id);
  const type = node?.get('type');
  const data = node?.get('data');
  if (typeof type !== 'string' || !(data instanceof Y.Map)) return undefined;
  return { id, type, position: { x: 0, y: 0 }, data: snapshotNodeData(data) };
}

/**
 * Replace one node's content with another's (inner#2329, design 7.2). The
 * target's old content and the new one are recorded in its history first, so
 * the old one can be put back; the target takes the new content only after
 * that, and only while it is still there, unlocked and the user can edit.
 * @param input - The nodes and the canvas.
 * @returns When the replacement has settled.
 */
export async function replaceNodeContent(input: ReplaceNodeContentInput): Promise<void> {
  const { projectId, spaceId, targetId, sourceId, readOnly, onRecorded } = input;
  const name = docName.canvasSpace(projectId, spaceId);
  const nodes = getDoc(name).getMap<Y.Map<unknown>>(CANVAS_NODES_KEY);
  const target = snapshotOf(nodes, targetId);
  let source = snapshotOf(nodes, sourceId);
  // Asked before the server is, as a paste asks, so a Space that cannot take the new content records no history for it.
  if (target === undefined || source === undefined || !checkAdd(name).ok) return;
  const recorded = [target, { ...source, id: targetId }];
  try {
    const { media } = await canvasApi.paste({ project_id: projectId, ...collectAddresses(recorded), history: historyItems(recorded) });
    source = fillMissingMedia([source], media)[0]!;
  } catch {
    toast.error(t('canvas.replaceContent.failed'));
    return;
  }
  onRecorded();
  // The request waits on the server; a Space closed meanwhile is not written (as a paste is not).
  if (!hasDoc(name) || readOnly()) return;
  const block = evaluateNodeGate({ locked: isNodeLocked(projectId, spaceId, targetId) });
  if (block !== null) {
    warnNodeGate(t(block.toastKey));
    return;
  }
  if (source.type === 'text') {
    replaceTextBody(projectId, spaceId, targetId, source.data.body);
    return;
  }
  const { results, selectedResult } = doneResultsOf(source.data);
  restoreNodeMedia(projectId, spaceId, targetId, {
    content: typeof source.data.content === 'string' ? source.data.content : '',
    media: nodeMediaOf(source.data),
    // The draft the video B shows, or the figures of the pose image B, move with it, as on a paste (inner#2410, inner#1827).
    run: { results, resultIndex: selectedResult, draft: source.data.draft, pose: source.data.pose },
    // Content, so it moves with the video it stands for (`sourceAnimation` in canvas-node.ts).
    sourceAnimation: source.data.sourceAnimation ?? null,
  });
}
