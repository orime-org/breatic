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
import type { DocumentEditorHandle } from '@web/spaces/document/document-editor-cache';
import { asOneUndoStep } from '@web/spaces/document/document-proposal-landing';
import { setTableFullscreen } from '@web/spaces/document/document-table-fullscreen';

/** How an insert went. */
export type CanvasInsertResult =
  | { outcome: 'inserted'; firstBlockId: string }
  | { outcome: 'nothing' | 'noUploads' | 'refused' | 'notWritten' };

/** The block shape this reads off the body. */
interface BodyBlock {
  id: string;
  type: string;
  content?: unknown;
  children?: unknown[];
}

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
  const { editor } = handle;
  // A table open full screen lets no write outside it through, as a pressed
  // card's landing also finds (document-proposal-landing.ts).
  setTableFullscreen(editor, null);
  const before = new Set((editor.document as BodyBlock[]).map((block) => block.id));
  const last = editor.document[editor.document.length - 1] as BodyBlock;
  const emptyEnd =
    last.type === 'paragraph' && Array.isArray(last.content) && last.content.length === 0 && (last.children ?? []).length === 0;
  asOneUndoStep(handle.undoManager, () => {
    editor.transact(() => {
      if (emptyEnd) editor.replaceBlocks([last.id], blocks as never);
      else editor.insertBlocks(blocks as never, last.id, 'after');
    });
  });
  const first = (editor.document as BodyBlock[]).find((block) => !before.has(block.id));
  if (first === undefined) return { outcome: 'notWritten' };
  startUploads();
  if (notPasted > 0) sink?.notPasted(notPasted);
  return { outcome: 'inserted', firstBlockId: first.id };
}
