// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import * as React from 'react';
import { SceneModelImportDialog } from '@web/spaces/three-d/SceneModelImportDialog';
import type { ModelImportController } from '@web/spaces/three-d/model-import-controller';

interface SceneModelImportHostProps {
  projectId: string;
  controller: ModelImportController;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  canEdit: boolean;
  archived?: boolean;
  maxInputBytes: number;
  onStarted: (taskId: string) => void;
}

/**
 * The lazily loaded import dialog of one document.
 * @param props - Active view bindings to the document's import owner.
 * @param props.projectId - The Project whose storage the model goes to.
 * @param props.controller - Input retained by the current document.
 * @param props.open - Whether its dialog is visible.
 * @param props.onOpenChange - Opens or hides the dialog.
 * @param props.canEdit - Current scene write permission.
 * @param props.archived - The Project is archived.
 * @param props.maxInputBytes - Configured input-byte budget.
 * @param props.onStarted - Told the new task row once the upload has one.
 * @returns The controlled dialog.
 * @throws {never} Import state carries operational failures.
 */
export default function SceneModelImportHost({ projectId, controller, open, onOpenChange, canEdit, archived, maxInputBytes, onStarted }: SceneModelImportHostProps): React.JSX.Element {
  return <SceneModelImportDialog projectId={projectId} controller={controller} open={open} onOpenChange={onOpenChange} canEdit={canEdit} archived={archived} maxInputBytes={maxInputBytes} onStarted={onStarted} />;
}
