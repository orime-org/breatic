// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * What an opened file brings into the body (inner#2351 design §5). It is read
 * into blocks as a paste is read, before the user chooses where it goes, so a
 * file that reads into nothing is told at once. Written at the end or over the
 * whole body as one undo step (`writeBlocksIntoBody`), after the size check;
 * pictures are judged by the pasted-media extension only once the write will
 * run, so nothing is queued or told for a write that is refused, and the
 * extension starts the uploads of the blocks that went in.
 */

import { nodeToBlock } from '@blocknote/core';
import type { Node as PMNode } from '@tiptap/pm/model';
import type * as Y from 'yjs';

import { checkAdd, type SpaceRefusal } from '@web/data/yjs/space-write';
import { writeBlocksIntoBody } from '@web/spaces/document/document-body-write';
import type { DocumentEditorHandle } from '@web/spaces/document/document-editor-cache';
import { PASTED_MEDIA_KEY, type PastedMediaJudge } from '@web/spaces/document/document-external-media';
import { isMediaBlockType } from '@web/spaces/document/document-media-types';
import { readTransfer, type ReadBlock, type Source, type Transfer } from '@web/spaces/document/document-paste-read';
import type { JudgeMedium } from '@web/spaces/document/document-put';

type Editor = DocumentEditorHandle['editor'];

/** What an opened file reads into. */
export interface OpenedRead {
  readonly blocks: readonly ReadBlock[];
  /** Pictures left out reading it: at an address the body cannot bring in. */
  readonly lost: number;
  /** Whether it paints nothing: no words and no picture. */
  readonly blank: boolean;
}

/** How a write went. */
export type OpenWriteResult =
  | { readonly outcome: 'written'; readonly firstBlockId: string }
  | { readonly outcome: 'refused'; readonly refusal: SpaceRefusal }
  | { readonly outcome: 'notWritten' };

/** Table cells, which keep at least one line. */
const CELLS = new Set(['docTableCell', 'docTableHeader']);

/**
 * The pasted-media extension of the body, which judges pictures and tells
 * how many were left out.
 * @param editor - The editor.
 * @returns The extension, or undefined on a body with none.
 */
function pastedMedia(editor: Editor): PastedMediaJudge | undefined {
  return editor.getExtension(PASTED_MEDIA_KEY) as PastedMediaJudge | undefined;
}

/**
 * The blocks a read holds. A slice (an HTML file of a body's own copy) gives
 * the outermost blocks it holds.
 * @param source - The read.
 * @param doc - The body, for the schema the slice is read against.
 * @returns The blocks.
 */
function blocksOf(source: Source, doc: PMNode): ReadBlock[] {
  if (source.kind === 'blocks') return [...source.blocks];
  const blocks: ReadBlock[] = [];
  source.slice.content.descendants((node) => {
    if (node.type.name !== 'blockContainer') return true;
    blocks.push(nodeToBlock(node, doc) as ReadBlock);
    return false;
  });
  return blocks;
}

/**
 * Whether a block paints nothing: an empty line with nothing under it.
 * @param block - The block.
 * @returns Whether it is blank.
 */
function isBlank(block: ReadBlock): boolean {
  const empty = block.content === undefined || (Array.isArray(block.content) && block.content.length === 0);
  return block.type === 'paragraph' && empty && (block.children ?? []).length === 0;
}

/**
 * Blocks with every medium judged: a medium left out gives its place to the
 * blocks under it, and a cell left with nothing gets an empty line.
 * @param blocks - The blocks.
 * @param judge - The judge.
 * @returns The blocks.
 */
function judged(blocks: readonly ReadBlock[], judge: JudgeMedium): ReadBlock[] {
  return blocks.flatMap((block): ReadBlock[] => {
    let children = judged(block.children ?? [], judge);
    if (CELLS.has(block.type) && children.length === 0) children = [{ type: 'paragraph' }];
    if (!isMediaBlockType(block.type)) return [{ ...block, children }];
    const props = judge(block.props ?? {});
    return props === null ? children : [{ ...block, props, children }];
  });
}

/**
 * Reads what an opened file holds into the body's blocks, as a paste is read.
 * @param editor - The body's editor.
 * @param transfer - What the file holds.
 * @returns The blocks, the pictures left out, and whether it paints nothing.
 */
export function readOpened(editor: Editor, transfer: Transfer): OpenedRead {
  const read = readTransfer(editor as never, transfer, pastedMedia(editor)?.lands ?? (() => false));
  const blocks = blocksOf(read.source, editor.prosemirrorState.doc);
  return { blocks, lost: read.lost, blank: blocks.every(isBlank) };
}

/**
 * Tells how many pictures a read left out, through the body's own notice.
 * @param editor - The body's editor.
 * @param read - The read.
 */
export function tellLeftOut(editor: Editor, read: OpenedRead): void {
  pastedMedia(editor)?.leaveOut(read.lost);
}

/** The body's editor and its undo manager. */
interface OpenHandle {
  readonly editor: Editor;
  readonly undoManager: Y.UndoManager;
}

/**
 * Writes a read, at the end or over the whole body.
 * @param handle - The body's editor and its undo manager.
 * @param read - What the file reads into.
 * @param space - The Space document the size state is kept for, or null.
 * @param over - Whether it replaces the whole body.
 * @returns How it went.
 */
function writeOpened(handle: OpenHandle, read: OpenedRead, space: string | null, over: boolean): OpenWriteResult {
  if (space !== null) {
    const check = checkAdd(space);
    if (!check.ok) return { outcome: 'refused', refusal: check };
  }
  const pasted = pastedMedia(handle.editor);
  const kept = pasted === undefined ? read.blocks : judged(read.blocks, pasted.judge);
  const first = writeBlocksIntoBody(handle, kept, over);
  if (first === null) return { outcome: 'notWritten' };
  tellLeftOut(handle.editor, read);
  return { outcome: 'written', firstBlockId: first };
}

/**
 * Writes what an opened file reads into after the last block.
 * @param handle - The body's editor and its undo manager.
 * @param read - What the file reads into.
 * @param space - The Space document the size state is kept for, or null.
 * @returns How it went, and where the first new block is when it went in.
 */
export function writeOpenedAtEnd(handle: OpenHandle, read: OpenedRead, space: string | null): OpenWriteResult {
  return writeOpened(handle, read, space, false);
}

/**
 * Replaces the whole body with what an opened file reads into.
 * @param handle - The body's editor and its undo manager.
 * @param read - What the file reads into.
 * @param space - The Space document the size state is kept for, or null.
 * @returns How it went, and the first new block when it went in.
 */
export function writeOpenedOverBody(handle: OpenHandle, read: OpenedRead, space: string | null): OpenWriteResult {
  return writeOpened(handle, read, space, true);
}
