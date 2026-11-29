// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Canvas selections waiting to be inserted at the end of a Document
 * (inner#2226). The canvas toolbar `queue`s one; the project page opens its
 * document and ends it when the document is gone or its tab closes first;
 * the document Space lands it and ends it. Every ending but a landing and a
 * refusal (which the size check tells itself) is told here with a toast, in
 * the sentences a document card uses for the same endings.
 */

import { newId, t } from '@breatic/shared';
import { create } from 'zustand';

import { toast } from '@web/lib/toast';

/** One selection waiting on its document. */
export interface PendingCanvasInsert {
  insertId: string;
  spaceId: string;
  /** The selection as canvas clipboard text (`serializeClipboard`), the form a canvas paste reads. */
  clipboard: string;
}

/** How a waiting insert ended. */
export type CanvasInsertOutcome = 'inserted' | 'spaceGone' | 'readOnly' | 'failed' | 'refused';

interface DocumentCanvasInsertsState {
  pending: Readonly<Partial<Record<string, PendingCanvasInsert>>>;
  /**
   * Wait on a document with a captured selection.
   * @param spaceId - The document Space.
   * @param clipboard - The selection as canvas clipboard text.
   * @returns The insert's id.
   */
  queue: (spaceId: string, clipboard: string) => string;
  /**
   * End a waiting insert, telling the user how it ended.
   * @param insertId - The insert.
   * @param outcome - How it ended; `refused` was told by the size check itself.
   */
  end: (insertId: string, outcome: CanvasInsertOutcome) => void;
  /** Drop every waiting insert, telling nobody. */
  reset: () => void;
}

/**
 * Tell the user how an insert ended.
 * @param outcome - How it ended.
 */
function tell(outcome: CanvasInsertOutcome): void {
  if (outcome === 'spaceGone') toast.warning(t('chat.documentProposal.spaceGone'));
  else if (outcome === 'readOnly') toast.warning(t('chat.documentProposal.readOnly'));
  else if (outcome === 'failed') toast.error(t('chat.documentProposal.failedInsert'));
}

export const useDocumentCanvasInserts = create<DocumentCanvasInsertsState>()((set, get) => ({
  pending: {},
  queue: (spaceId, clipboard) => {
    const insertId = newId();
    set((s) => ({ pending: { ...s.pending, [insertId]: { insertId, spaceId, clipboard } } }));
    return insertId;
  },
  end: (insertId, outcome) => {
    if (get().pending[insertId] === undefined) return;
    set((s) => {
      const { [insertId]: _ended, ...pending } = s.pending;
      return { pending };
    });
    tell(outcome);
  },
  reset: () => set({ pending: {} }),
}));
