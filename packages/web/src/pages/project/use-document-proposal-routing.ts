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

/** Whether a routed item's document has been in front since it was opened for it. */
type Routed = 'opened' | 'front';

/** Something waiting for a document to open, as the routing reads it. */
export interface WaitingForDocument {
  readonly id: string;
  readonly spaceId: string;
  /** Whether it only shows the user a place, writing nothing. */
  readonly showsOnly: boolean;
}

/** How a waiting item ended without its document taking it up. */
export type RoutingEnd = 'spaceGone' | 'failed' | 'left';

/**
 * Opens the document each waiting item is for and reports the ones that
 * cannot be taken up: the Space is gone or is not a document, or its tab was
 * closed before the document took the item. An item that only shows a place
 * ends quietly once the user leaves its document.
 * @param waiting - The waiting items.
 * @param report - Ends one item.
 * @param spaces - The project's Spaces.
 * @param openIds - The Spaces whose tabs are open.
 * @param activeId - The Space in front, if any.
 * @param open - Opens a Space's tab, or switches to it.
 * @param ready - Whether the project's Spaces have arrived.
 */
export function useDocumentRouting(
  waiting: readonly WaitingForDocument[],
  report: (id: string, end: RoutingEnd) => void,
  spaces: readonly ProjectSpace[],
  openIds: readonly string[],
  activeId: string | null,
  open: (spaceId: string) => void,
  ready: boolean,
): void {
  const routed = React.useRef(new Map<string, Routed>());
  React.useEffect(() => {
    if (!ready) return;
    for (const item of waiting) {
      const { id, spaceId } = item;
      const space = spaces.find((s) => s.id === spaceId);
      const was = routed.current.get(id);
      if (space?.type !== 'document') {
        report(id, 'spaceGone');
      } else if (was === undefined) {
        routed.current.set(id, activeId === spaceId ? 'front' : 'opened');
        if (activeId !== spaceId) open(spaceId);
      } else if (!openIds.includes(spaceId)) {
        report(id, item.showsOnly ? 'left' : 'failed');
      } else if (activeId === spaceId) {
        routed.current.set(id, 'front');
      } else if (was === 'front' && item.showsOnly) {
        report(id, 'left');
      }
    }
    const live = new Set(waiting.map((item) => item.id));
    for (const id of routed.current.keys()) if (!live.has(id)) routed.current.delete(id);
  }, [activeId, open, openIds, waiting, report, ready, spaces]);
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
 * Ends a pressed card or a canvas insert, whichever the id belongs to. A canvas
 * insert writes, so leaving its document ends it as failed.
 * @param id - The card's proposal id or the insert's id.
 * @param end - How it ended.
 */
function endWaiting(id: string, end: RoutingEnd): void {
  const inserts = useDocumentCanvasInserts.getState();
  if (inserts.pending[id] !== undefined) inserts.end(id, end === 'left' ? 'failed' : end);
  else useDocumentProposals.getState().report(id, end);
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
  const waiting = React.useMemo(
    () => [
      ...Object.values(pending).flatMap((card: PendingDocumentProposal | undefined) =>
        card === undefined ? [] : [{ id: card.proposal.proposalId, spaceId: card.proposal.spaceId, showsOnly: showsOnly(card) }],
      ),
      ...Object.values(inserts).flatMap((insert) => (insert === undefined ? [] : [{ id: insert.insertId, spaceId: insert.spaceId, showsOnly: false }])),
    ],
    [pending, inserts],
  );
  useDocumentRouting(waiting, endWaiting, spaces, openIds, activeId, open, ready);
}
