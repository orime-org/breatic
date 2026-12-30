// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import type { PoseScene } from '@breatic/shared';
import { Position } from '@xyflow/react';
import * as React from 'react';

import { regionOwnsKeyboard } from '@web/features/active-region/keyboard-scope';
import { isEditableTarget } from '@web/lib/is-editable-target';
import { InterfaceToolbar } from '@web/spaces/canvas/_shared/InterfaceToolbar';
import { useCanvasSession, useCanvasSessionStore } from '@web/spaces/canvas/canvas-context';
import { matchDuplicateShortcut } from '@web/spaces/canvas/canvas-duplicate-shortcut';
import { copyOf, isFull, removeFigure } from '@web/spaces/canvas/pose/pose-edit';
import { PosePanel, warnFull } from '@web/spaces/canvas/pose/PosePanel';
import { useEscapeOnPanel } from '@web/spaces/canvas/use-escape-in-space';

interface PosePanelContainerProps {
  /** Live nodes, for the node-gone guard (a collaborator deleting the host). */
  nodes: ReadonlyArray<{ id: string }>;
  /** Check the lock, draw the picture and write it into the node; settles when the panel may be pressed again. */
  onCreate: (nodeId: string, scene: PoseScene) => Promise<void>;
}

/**
 * Take Delete and duplicate for the figure being adjusted while the pose panel is open (inner#1827 design 5.4). They
 * are taken on the way down, before the canvas's own handlers, which would delete or copy the node; with no figure
 * chosen they do nothing.
 * @param open - Whether the panel is open.
 */
function usePoseKeys(open: boolean): void {
  const store = useCanvasSessionStore();
  React.useEffect(() => {
    if (!open) return undefined;
    /**
     * Act on the chosen figure.
     * @param event - The key.
     */
    const onKeyDown = (event: KeyboardEvent): void => {
      const remove = (event.key === 'Delete' || event.key === 'Backspace') && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey;
      if (!remove && !matchDuplicateShortcut(event)) return;
      if (!regionOwnsKeyboard(event.target, 'space') || isEditableTarget(event.target as Element | null)) return;
      event.preventDefault();
      event.stopPropagation();
      const { pose, editPose } = store.getState();
      if (event.repeat || pose === null || !pose.scene.figures.some((f) => f.id === pose.selectedId)) return;
      const { scene, selectedId } = pose;
      if (!remove && isFull(scene)) {
        warnFull();
        return;
      }
      const edit = remove ? removeFigure(scene, selectedId!, selectedId) : copyOf(scene, selectedId!)!;
      editPose(edit.scene, edit.selectedId);
    };
    document.addEventListener('keydown', onKeyDown, true);
    return () => document.removeEventListener('keydown', onKeyDown, true);
  }, [open, store]);
}

/**
 * The pose panel's place on the canvas (inner#1827 design 5.1): below its node, sharing the host and the lifecycle of
 * every node panel (store `panelHostId` with `panelKind === 'pose'`).
 * @param root0 - Component props.
 * @param root0.nodes - Live nodes, for the node-gone guard.
 * @param root0.onCreate - Draw the picture and write it into the node.
 * @returns The floating panel, or null when it is not open.
 */
export function PosePanelContainer({ nodes, onCreate }: PosePanelContainerProps): React.JSX.Element | null {
  const host = useCanvasSession((s) => s.panelHostId);
  const pose = useCanvasSession((s) => s.pose);
  const closeActivePanel = useCanvasSession((s) => s.closeActivePanel);
  const nodeId = pose === null ? null : host;
  useEscapeOnPanel(pose !== null, closeActivePanel);
  usePoseKeys(pose !== null);
  const create = React.useCallback(
    async (scene: PoseScene): Promise<void> => { if (nodeId !== null) await onCreate(nodeId, scene); },
    [nodeId, onCreate],
  );
  // A deleted host draws nothing here; `CanvasSpaceInner` closes the panel.
  if (pose === null || nodeId === null || !nodes.some((n) => n.id === nodeId)) return null;
  return (
    <InterfaceToolbar nodeId={nodeId} isVisible position={Position.Bottom}>
      <PosePanel key={nodeId} pose={pose} onCreate={create} onExit={closeActivePanel} />
    </InterfaceToolbar>
  );
}
