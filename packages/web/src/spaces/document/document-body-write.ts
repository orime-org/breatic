// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Writing blocks brought in from outside the body (a canvas selection, an
 * opened file) at its end or over all of it, as one undo step. An empty last
 * paragraph is the gap at the end and is taken over; anything else is kept
 * above the new blocks.
 */

import type * as Y from 'yjs';

import type { DocumentEditorHandle } from '@web/spaces/document/document-editor-cache';
import { asOneUndoStep } from '@web/spaces/document/document-proposal-landing';
import { setTableFullscreen } from '@web/spaces/document/document-table-fullscreen';

/** The block shape this reads off the body. */
interface BodyBlock {
  id: string;
  type: string;
  content?: unknown;
  children?: unknown[];
}

/**
 * Writes blocks at the end of the body, or over the whole body.
 * @param handle - The body's editor and its undo manager.
 * @param handle.editor - The editor.
 * @param handle.undoManager - Its undo manager.
 * @param blocks - The blocks, in the editor's block shape.
 * @param over - Whether they replace the whole body.
 * @returns The first new block's id, or null when the editor let none of them in.
 */
export function writeBlocksIntoBody(
  handle: { editor: DocumentEditorHandle['editor']; undoManager: Y.UndoManager },
  blocks: readonly unknown[],
  over: boolean,
): string | null {
  const { editor } = handle;
  // A table open full screen lets no write outside it through, as a pressed
  // card's landing also finds (document-proposal-landing.ts).
  setTableFullscreen(editor, null);
  const present = editor.document as BodyBlock[];
  const before = new Set(present.map((block) => block.id));
  const last = present[present.length - 1]!;
  const emptyEnd = last.type === 'paragraph' && Array.isArray(last.content) && last.content.length === 0 && (last.children ?? []).length === 0;
  asOneUndoStep(handle.undoManager, () => {
    editor.transact(() => {
      if (over) editor.replaceBlocks(present.map((block) => block.id), blocks as never);
      else if (emptyEnd) editor.replaceBlocks([last.id], blocks as never);
      else editor.insertBlocks(blocks as never, last.id, 'after');
    });
  });
  return (editor.document as BodyBlock[]).find((block) => !before.has(block.id))?.id ?? null;
}
