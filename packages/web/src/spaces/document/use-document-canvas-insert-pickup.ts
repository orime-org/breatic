// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The document Space taking up the canvas selections inserted into it
 * (inner#2226). The project page has opened this document; here each
 * selection waiting on it is written at the end of the body once there is an
 * editor and the connection has said whether it may write, the same moment a
 * pressed card lands (`use-document-proposal-pickup.ts`), and the body is
 * scrolled to what came in.
 */

import * as React from 'react';

import type { WriteAccess } from '@web/data/yjs/collab-socket';
import { parseClipboard } from '@web/spaces/canvas/node-clipboard';
import { blockLine } from '@web/spaces/document/block-scroll';
import { insertCanvasAtEnd, type CanvasInsertResult } from '@web/spaces/document/document-canvas-insert';
import type { DocumentEditorHandle } from '@web/spaces/document/document-editor-cache';
import { useDocumentCanvasInserts, type CanvasInsertOutcome } from '@web/stores/document-canvas-inserts';

/**
 * How a landing ends the insert.
 * @param result - What the landing did.
 * @returns The outcome to end it with.
 */
function endingOf(result: CanvasInsertResult): CanvasInsertOutcome {
  if (result.outcome === 'inserted' || result.outcome === 'refused') return result.outcome;
  return 'failed';
}

/**
 * Lands the canvas selections waiting on one document.
 * @param spaceId - The document Space.
 * @param handle - Its editor, or null while there is none.
 * @param writeAccess - What the connection said about writing.
 * @param unbuildable - Whether this document's editor cannot be built.
 */
export function useDocumentCanvasInsertPickup(
  spaceId: string,
  handle: DocumentEditorHandle | null,
  writeAccess: WriteAccess,
  unbuildable: boolean,
): void {
  const pending = useDocumentCanvasInserts((s) => s.pending);

  React.useEffect(() => {
    // Read from the store, not the render's `pending`: an effect that runs
    // again before the next render (a remount) would land what the run
    // before it already ended.
    const mine = Object.values(useDocumentCanvasInserts.getState().pending).filter((insert) => insert?.spaceId === spaceId);
    if (mine.length === 0) return;
    const { end } = useDocumentCanvasInserts.getState();
    if (unbuildable) {
      for (const insert of mine) if (insert !== undefined) end(insert.insertId, 'failed');
      return;
    }
    if (handle === null || writeAccess === 'unknown') return;
    if (writeAccess === 'denied' || !handle.editor.isEditable) {
      for (const insert of mine) if (insert !== undefined) end(insert.insertId, 'readOnly');
      return;
    }
    let firstBlockId: string | null = null;
    for (const insert of mine) {
      if (insert === undefined) continue;
      const payload = parseClipboard(insert.clipboard);
      if (payload === null) {
        end(insert.insertId, 'failed');
        continue;
      }
      let result: CanvasInsertResult;
      try {
        result = insertCanvasAtEnd(handle, payload, handle.canvasInsert);
      } catch {
        end(insert.insertId, 'failed');
        continue;
      }
      if (result.outcome === 'inserted') firstBlockId ??= result.firstBlockId;
      end(insert.insertId, endingOf(result));
    }
    const surface = (handle as Partial<DocumentEditorHandle>).surface;
    if (firstBlockId !== null && surface instanceof HTMLElement) {
      const at = firstBlockId;
      requestAnimationFrame(() => {
        blockLine(surface, at, true)?.scrollIntoView({ block: 'center' });
      });
    }
  }, [handle, pending, spaceId, unbuildable, writeAccess]);
}
