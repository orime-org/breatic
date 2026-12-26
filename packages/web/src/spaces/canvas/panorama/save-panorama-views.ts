// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/** Puts what the panorama viewer shows on the canvas as ordinary pictures (inner#1696). */

import { t } from '@breatic/shared';
import { nodeNamePrefix } from '@breatic/shared/mini-tools';

import { isNodeLocked } from '@web/data/yjs/canvas-space';
import { toast } from '@web/lib/toast';
import { evaluateNodeGate } from '@web/spaces/canvas/node-gate';
import { warnNodeGate } from '@web/spaces/canvas/node-gate-toast';
import { SAVED_VIEW } from '@web/spaces/canvas/panorama/panorama-view';
import { EMPTY_NODE_SIZE } from '@web/spaces/canvas/group-geometry';
import { nodeHeight } from '@web/spaces/canvas/mini-tool/output-placement';
import type { MiniToolRun } from '@web/spaces/canvas/mini-tool/start-mini-tool-run';
import { placeBesideNode } from '@web/spaces/canvas/place-beside-node';
import { startUploadIntoNode } from '@web/spaces/canvas/upload-into-node';

/** Whose panorama is saved from, and by whom. */
interface PanoramaSource {
  projectId: string;
  spaceId: string;
  /** The panorama's node. */
  nodeId: string;
  /** The new nodes' creator. */
  userId: string;
  /** Whether the person may still edit, asked as the pictures are ready. */
  canEdit: () => boolean;
  /** Told what was put on the canvas, to select and frame it. */
  onBuilt: MiniToolRun['onBuilt'];
}

/**
 * Put the pictures right of the panorama, each a node wired from it that uploads like a file of the user's own: one
 * alone, several in one group two by two. All of them or none, in one undo step.
 * @param source - The panorama.
 * @param pictures - The pictures being made.
 * @returns Once they are on the canvas, or were not put there, which is said.
 */
export async function savePanoramaViews(source: PanoramaSource, pictures: readonly Promise<Blob>[]): Promise<void> {
  const { projectId, spaceId, nodeId, userId, canEdit, onBuilt } = source;
  let blobs: Blob[];
  try {
    blobs = await Promise.all(pictures);
  } catch (err) {
    console.warn('panorama view not made', err);
    toast.error(t('canvas.panorama.saveFailed'));
    return;
  }
  if (!canEdit()) {
    toast.warning(t('project.editRightLost'));
    return;
  }
  const gate = evaluateNodeGate({ locked: isNodeLocked(projectId, spaceId, nodeId) });
  if (gate !== null) {
    warnNodeGate(t(gate.toastKey));
    return;
  }
  const { width, height } = SAVED_VIEW;
  const placed = placeBesideNode(projectId, spaceId, nodeId, userId, {
    type: 'image',
    prefix: nodeNamePrefix('VIEW'),
    cols: 2,
    tiles: blobs.map(() => ({ size: SAVED_VIEW, data: { mediaWidth: width, mediaHeight: height } })),
  });
  if (placed === 'gone') toast.warning(t('canvas.miniTool.panel.sourceGone'));
  if (typeof placed === 'string') return;
  placed.nodes.forEach((node, index) => {
    // A name of its own: the node's may hold characters or a length an upload refuses.
    const file = new File([blobs[index]], `view-${index + 1}.png`, { type: 'image/png' });
    void startUploadIntoNode({ projectId, spaceId, nodeId: node.id }, file, { modality: 'image' });
  });
  const footprint = { width: EMPTY_NODE_SIZE.width, height: nodeHeight(SAVED_VIEW) };
  onBuilt(placed.nodes.map((node) => ({ id: node.id, position: node.position, ...footprint })), placed.group);
  toast.success(blobs.length > 1 ? t('canvas.panorama.savedAround', { count: blobs.length }) : t('canvas.panorama.savedView'));
}
