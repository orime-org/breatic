// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import * as Y from 'yjs';
import { t, type NodeMediaFields } from '@breatic/shared';

import { canvasApi } from '@web/data/api/canvas';
import { isNodeLocked, replaceTextBody, restoreNodeMedia, type SnapshotNode } from '@web/data/yjs/canvas-space';
import { docName, getDoc } from '@web/data/yjs/manager';
import { snapshotNodeData } from '@web/data/yjs/node-data-snapshot';
import { toast } from '@web/lib/toast';
import { doneResultsOf } from '@web/spaces/canvas/node-clipboard';
import { evaluateNodeGate } from '@web/spaces/canvas/node-gate';
import { warnNodeGate } from '@web/spaces/canvas/node-gate-toast';
import { collectAddresses, historyItems } from '@web/spaces/canvas/paste-addresses';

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
 * The cover and media numbers a node's data holds.
 * @param data - The data snapshot.
 * @returns Each field, null when the node has none.
 */
function mediaOf(data: Record<string, unknown>): NodeMediaFields {
  /**
   * A number field.
   * @param value - The stored value.
   * @returns It, or null.
   */
  const num = (value: unknown): number | null => (typeof value === 'number' ? value : null);
  /**
   * A text field.
   * @param value - The stored value.
   * @returns It, or null.
   */
  const str = (value: unknown): string | null => (typeof value === 'string' ? value : null);
  return {
    coverUrl: str(data.coverUrl),
    width: num(data.mediaWidth),
    height: num(data.mediaHeight),
    duration: num(data.duration),
    mimeType: str(data.mimeType),
    size: num(data.size),
  };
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
  const { projectId, spaceId, targetId, sourceId, readOnly } = input;
  const nodes = getDoc(docName.canvasSpace(projectId, spaceId)).getMap<Y.Map<unknown>>('nodesMap');
  const target = snapshotOf(nodes, targetId);
  const source = snapshotOf(nodes, sourceId);
  if (target === undefined || source === undefined) return;
  const recorded = [target, { ...source, id: targetId }];
  try {
    await canvasApi.paste({ project_id: projectId, ...collectAddresses(recorded), history: historyItems(recorded) });
  } catch {
    toast.error(t('canvas.replaceContent.failed'));
    return;
  }
  if (!nodes.has(targetId) || readOnly()) return;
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
    media: mediaOf(source.data),
    run: { results, resultIndex: selectedResult },
  });
}
