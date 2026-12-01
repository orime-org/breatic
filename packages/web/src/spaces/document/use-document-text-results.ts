// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import * as React from 'react';
import type { DocumentScope } from '@web/data/api/documents';
import { useTextResults } from '@web/features/text-results/text-results-context';
import { createTextResultDocumentAdapter } from '@web/spaces/document/document-text-result-target';
import type { ViewedEditor } from '@web/spaces/document/document-editor-view';
import type { TextToolRunDetail } from '@breatic/shared';

/**
 * Register only the current visible Document with its Project's shared records.
 * @param editor - The live Document editor.
 * @param scope - The current Project and Space.
 * @param visible - Whether this body is currently on screen.
 * @param writeAccess - Current collaboration write admission.
 * @param beforeBind - Release the transient output before binding a saved result.
 */
export function useDocumentTextResults(editor: ViewedEditor, scope: DocumentScope | null, visible: boolean, writeAccess: string, beforeBind: (run: TextToolRunDetail) => void): void {
  const context = useTextResults();
  const register = context?.registerDocument;
  const allowed = React.useRef(writeAccess);
  allowed.current = writeAccess;
  const projectId = scope?.projectId;
  const spaceId = scope?.spaceId;
  const adapter = React.useMemo(() => projectId === undefined || spaceId === undefined ? null : createTextResultDocumentAdapter(editor, { projectId, spaceId }, () => allowed.current === 'granted', beforeBind), [editor, projectId, spaceId, beforeBind]);
  React.useEffect(() => {
    if (register === undefined || adapter === null || !visible) return;
    return register(adapter);
  }, [register, adapter, visible, writeAccess]);
}
