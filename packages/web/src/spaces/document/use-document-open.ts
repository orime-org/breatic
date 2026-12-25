// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Opening a file into the body (inner#2351 design §3): the rail's button
 * opens the file picker, the picked file is read in the browser while the
 * button waits, and a file that reads into blocks waits for the user's choice
 * of where it goes; one that reads into nothing is told at once. Whether the body may be written is checked when it is written, as
 * the extract's insert checks it; once written, the caret is back in the body
 * so Cmd/Ctrl+Z takes the write away, as a snapshot restore leaves it.
 */

import * as React from 'react';
import { getLocale } from '@breatic/shared';

import type { WriteAccess } from '@web/data/yjs/collab-socket';
import { docNameOf } from '@web/data/yjs/manager';
import { useTranslation } from '@web/i18n/use-translation';
import { withNames } from '@web/lib/slotted-text';
import { toast } from '@web/lib/toast';
import type { DocumentEditorHandle } from '@web/spaces/document/document-editor-cache';
import { viewOf } from '@web/spaces/document/document-editor-view';
import { readOpenFile } from '@web/spaces/document/document-open-read';
import { readOpened, tellLeftOut, writeOpenedAtEnd, writeOpenedOverBody, type OpenedRead, type OpenWriteResult } from '@web/spaces/document/document-open-write';

/** The longest file name a notice shows whole, in characters. */
const NOTICE_NAME_MAX = 40;

/**
 * A file name short enough for a notice: a long one keeps its start and its
 * end (where the extension and version usually are) around an ellipsis.
 * @param name - The file name.
 * @returns The name to show.
 */
function noticeName(name: string): string {
  const chars = [...name];
  if (chars.length <= NOTICE_NAME_MAX) return name;
  const tail = 15;
  return `${chars.slice(0, NOTICE_NAME_MAX - tail - 1).join('')}\u2026${chars.slice(-tail).join('')}`;
}

/** A read file waiting for the user's choice. */
interface Waiting {
  readonly name: string;
  readonly read: OpenedRead;
}

/** What the rail, the file picker and the dialog are given. */
export interface DocumentOpen {
  /** The file picker the button opens. */
  readonly inputRef: React.RefObject<HTMLInputElement | null>;
  /** Whether a picked file is being read. */
  readonly opening: boolean;
  /** The read file's name, or null while none waits. */
  readonly waitingName: string | null;
  /** Opens the file picker. */
  readonly pick: () => void;
  /** Reads the picked file. */
  readonly onPicked: (event: React.ChangeEvent<HTMLInputElement>) => void;
  /** Drops the read file. */
  readonly cancel: () => void;
  /** Writes the read file at the end of the body. */
  readonly insert: () => void;
  /** Writes the read file over the whole body. */
  readonly replace: () => void;
}

/**
 * The open flow of one body.
 * @param options - The body and what follows a write.
 * @param options.handle - The body's editor and its undo manager.
 * @param options.writeAccess - Whether the connection may write.
 * @param options.onLanded - Shows a block that was just written.
 * @returns What the rail, the file picker and the dialog are given.
 */
export function useDocumentOpen({
  handle,
  writeAccess,
  onLanded,
}: {
  handle: Pick<DocumentEditorHandle, 'editor' | 'undoManager'>;
  writeAccess: WriteAccess;
  onLanded: (blockId: string) => void;
}): DocumentOpen {
  const t = useTranslation();
  const inputRef = React.useRef<HTMLInputElement | null>(null);
  const [opening, setOpening] = React.useState(false);
  const [waiting, setWaiting] = React.useState<Waiting | null>(null);

  const pick = React.useCallback((): void => inputRef.current?.click(), []);

  const onPicked = React.useCallback(
    (event: React.ChangeEvent<HTMLInputElement>): void => {
      const file = event.target.files?.[0];
      // Picking the same file again must fire a change.
      event.target.value = '';
      if (file === undefined) return;
      setOpening(true);
      void readOpenFile(file, getLocale()).then((opened) => {
        setOpening(false);
        if (!opened.ok) {
          toast.error(opened.reason === 'unsupported' ? t('spaces.document.open.unsupported') : withNames(t, 'spaces.document.open.unreadable', { file: noticeName(file.name) }));
          return;
        }
        const read = readOpened(handle.editor, opened.transfer);
        if (!read.blank) {
          setWaiting({ name: file.name, read });
          return;
        }
        tellLeftOut(handle.editor, read);
        toast.error(withNames(t, 'spaces.document.open.empty', { file: noticeName(file.name) }));
      });
    },
    [handle, t],
  );

  const cancel = React.useCallback((): void => setWaiting(null), []);

  /**
   * Writes the waiting file, once the body may be written.
   * @param write - How it is written.
   * @returns How it went, or null when the body may not be written.
   */
  const write = React.useCallback(
    (write: typeof writeOpenedAtEnd): OpenWriteResult | null => {
      if (waiting === null) return null;
      setWaiting(null);
      if (writeAccess === 'unknown') {
        toast.warning(t('project.space.error.notSynced'));
        return null;
      }
      if (writeAccess === 'denied' || !handle.editor.isEditable) {
        toast.warning(t('chat.documentProposal.readOnly'));
        return null;
      }
      const result = write(handle, waiting.read, docNameOf(handle.undoManager.doc));
      if (result.outcome === 'written') requestAnimationFrame(() => viewOf(handle.editor)?.focus());
      return result;
    },
    [waiting, writeAccess, handle, t],
  );

  const insert = React.useCallback((): void => {
    const result = write(writeOpenedAtEnd);
    if (result?.outcome === 'written') onLanded(result.firstBlockId);
  }, [write, onLanded]);

  const replace = React.useCallback((): void => {
    const name = waiting?.name ?? '';
    const result = write(writeOpenedOverBody);
    if (result?.outcome !== 'written') return;
    onLanded(result.firstBlockId);
    toast.success(withNames(t, 'spaces.document.open.replaced', { file: noticeName(name) }));
  }, [write, waiting, onLanded, t]);

  return { inputRef, opening, waitingName: waiting?.name ?? null, pick, onPicked, cancel, insert, replace };
}
