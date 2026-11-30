// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The project page sending each pressed document card to its document
 * (inner#1509, design §5.4 step 2 · §5.7), and each canvas selection the
 * selection toolbar inserts into one (inner#2226), the same way.
 *
 * The project page holds the tab strip, so it is the one that opens or
 * switches to the card's document, and the one that knows when that document
 * is gone or its tab was closed before the document took the card up -- both
 * are reported here. Judged only once the project's Spaces have arrived: an
 * unsynced project reads as one with no Spaces, and every card would look
 * like it was for a document that is gone.
 *
 * A locate or "View" press only shows the user a place, so once the user
 * leaves its document -- switches to another Space after the document came to
 * the front, or closes its tab -- it ends quietly (inner#1646). A hidden
 * document Space runs no effects, so nothing else would end it.
 */

import * as React from 'react';

import type { ProjectSpace } from '@web/data/yjs/project-meta';
import { useDocumentCanvasInserts } from '@web/stores/document-canvas-inserts';
import { useDocumentProposals, type PendingDocumentProposal } from '@web/stores/document-proposals';

/** Whether a routed write's document has been in front since it was opened for it. */
type Routed = 'opened' | 'front';

/** How a routed write can end here. */
type RoutedEnd = 'spaceGone' | 'failed' | 'left';

/** A write waiting on a document: a pressed card, or a canvas insert (inner#2226). */
interface Waiting {
  id: string;
  spaceId: string;
  /** Whether it only shows the user a place, writing nothing. */
  showsOnly: boolean;
  /** Ends it, telling the user how. */
  end: (outcome: RoutedEnd) => void;
}

/**
 * Whether a press only shows the user a place, writing nothing.
 * @param waiting - The press.
 * @returns True for a locate or "View" press.
 */
function showsOnly(waiting: PendingDocumentProposal): boolean {
  return waiting.action === 'locate' || waiting.action === 'view';
}

/**
 * Sends pressed document cards, and canvas selections inserted into a
 * Document, to their documents.
 * @param spaces - The project's Spaces.
 * @param openIds - The Spaces whose tabs are open.
 * @param activeId - The Space in front, if any.
 * @param open - Opens a Space's tab, or switches to it.
 * @param ready - Whether the project's Spaces have arrived.
 */
export function useDocumentProposalRouting(
  spaces: readonly ProjectSpace[],
  openIds: readonly string[],
  activeId: string | null,
  open: (spaceId: string) => void,
  ready: boolean,
): void {
  const pending = useDocumentProposals((s) => s.pending);
  const inserts = useDocumentCanvasInserts((s) => s.pending);
  // Writes whose document has been opened for them: from here on, their tab
  // going away is a write the document will never take up.
  const routed = React.useRef(new Map<string, Routed>());

  React.useEffect(() => {
    if (!ready) return;
    const waiting: Waiting[] = [];
    const { report } = useDocumentProposals.getState();
    for (const card of Object.values(pending)) {
      if (card === undefined) continue;
      const { proposalId } = card.proposal;
      waiting.push({ id: proposalId, spaceId: card.proposal.spaceId, showsOnly: showsOnly(card), end: (outcome) => report(proposalId, outcome) });
    }
    const { end } = useDocumentCanvasInserts.getState();
    for (const insert of Object.values(inserts)) {
      if (insert === undefined) continue;
      waiting.push({ id: insert.insertId, spaceId: insert.spaceId, showsOnly: false, end: (outcome) => end(insert.insertId, outcome === 'left' ? 'failed' : outcome) });
    }
    for (const write of waiting) {
      const { id, spaceId } = write;
      const space = spaces.find((s) => s.id === spaceId);
      const was = routed.current.get(id);
      if (space?.type !== 'document') {
        write.end('spaceGone');
      } else if (was === undefined) {
        routed.current.set(id, activeId === spaceId ? 'front' : 'opened');
        if (activeId !== spaceId) open(spaceId);
      } else if (!openIds.includes(spaceId)) {
        write.end(write.showsOnly ? 'left' : 'failed');
      } else if (activeId === spaceId) {
        routed.current.set(id, 'front');
      } else if (was === 'front' && write.showsOnly) {
        write.end('left');
      }
    }
    for (const id of routed.current.keys()) {
      if (pending[id] === undefined && inserts[id] === undefined) routed.current.delete(id);
    }
  }, [activeId, inserts, open, openIds, pending, ready, spaces]);
}
