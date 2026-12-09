// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * A canvas selection the selection toolbar inserts into a Document
 * (inner#2226): read as a canvas paste reads a clipboard, written at the end
 * of the body as one undo step, its media handed to the body's uploads.
 */

import type * as Y from 'yjs';

import { docNameOf } from '@web/data/yjs/manager';
import { checkAdd } from '@web/data/yjs/space-write';
import type { ClipboardPayload } from '@web/spaces/canvas/node-clipboard';
import { planCanvasPaste } from '@web/spaces/document/document-canvas-paste';
import { canvasItemBlocks, type CanvasPasteSink } from '@web/spaces/document/document-canvas-paste-handler';
import { writeBlocksIntoBody } from '@web/spaces/document/document-body-write';
import type { DocumentEditorHandle } from '@web/spaces/document/document-editor-cache';

/** How an insert went. */
export type CanvasInsertResult =
  | { outcome: 'inserted'; firstBlockId: string }
  | { outcome: 'nothing' | 'noUploads' | 'refused' | 'notWritten' };

/**
 * Write a captured canvas selection at the end of the body: an empty last
 * paragraph is the gap at the end and is taken over, anything else is kept
 * above the new blocks.
 * @param handle - The body's editor and its undo manager.
 * @param handle.editor - The editor.
 * @param handle.undoManager - Its undo manager.
 * @param payload - The selection, as `captureClipboard` takes it.
 * @param sink - Where its media upload, or null when the body has nowhere to upload.
 * @returns How it went, and where the first new block is when it went in;
 *   `notWritten` when the editor let none of it in.
 */
export function insertCanvasAtEnd(
  handle: { editor: DocumentEditorHandle['editor']; undoManager: Y.UndoManager },
  payload: ClipboardPayload,
  sink: CanvasPasteSink | null,
): CanvasInsertResult {
  const { items, notPasted } = planCanvasPaste(payload);
  if (items.length === 0) return { outcome: 'nothing' };
  if (sink === null && items.some((item) => item.kind === 'media')) return { outcome: 'noUploads' };
  const name = docNameOf(handle.undoManager.doc);
  if (name !== null && !checkAdd(name).ok) return { outcome: 'refused' };
  const { blocks, startUploads } = canvasItemBlocks(items, sink);
  const first = writeBlocksIntoBody(handle, blocks, false);
  if (first === null) return { outcome: 'notWritten' };
  startUploads();
  if (notPasted > 0) sink?.notPasted(notPasted);
  return { outcome: 'inserted', firstBlockId: first };
}
