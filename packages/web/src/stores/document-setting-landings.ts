// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Setting cards waiting to be written into another document (inner#2142
 * design 6.5, 13.4), the way an Agent proposal for another document waits
 * (`document-proposals.ts`): the extract panel puts them here and closes, the
 * project page opens the target document, and the target's editor writes them
 * once it is ready and its connection has said whether it may write. Every
 * way an entry ends is reported here, once, and says so to the user.
 */

import * as React from 'react';
import { create } from 'zustand';
import { t, type ExtractItem, type SettingKind } from '@breatic/shared';

import { withNames } from '@web/lib/slotted-text';
import { toast } from '@web/lib/toast';

/** Cards waiting for their document. */
export interface SettingLandingRequest {
  readonly id: string;
  /** The document the cards go into. */
  readonly spaceId: string;
  readonly kind: SettingKind;
  readonly items: readonly ExtractItem[];
  readonly style: { readonly name: string; readonly text: string };
  /** The Space the items were extracted from. */
  readonly sourceSpaceId: string;
  /** The heading and source note the cards go under, worded when the user pressed insert. */
  readonly heading: string;
  readonly note: string;
}

/** How a waiting entry ended. */
export type SettingLandingEnd =
  | { readonly outcome: 'written'; readonly count: number; readonly document: string }
  | { readonly outcome: 'spaceGone' | 'failed' | 'readOnly' | 'left' }
  | { readonly outcome: 'refused'; readonly message: string | null };

interface SettingLandingsState {
  readonly pending: Readonly<Record<string, SettingLandingRequest>>;
  /** Puts cards in the queue. */
  readonly add: (request: SettingLandingRequest) => void;
  /** Ends one entry, telling the user how. */
  readonly report: (id: string, end: SettingLandingEnd) => void;
  /** Ends every entry waiting for one document, telling the user how. */
  readonly reportSpace: (spaceId: string, end: SettingLandingEnd) => void;
  /** Forgets every entry without a word, on leaving the Project. */
  readonly reset: () => void;
}

/**
 * Tells the user how an entry ended.
 * @param end - How.
 */
function tell(end: SettingLandingEnd): void {
  switch (end.outcome) {
    case 'written':
      toast.success(withNames(t, 'spaces.document.extract.insertedOther', { count: end.count, document: end.document }));
      return;
    case 'spaceGone':
      toast.warning(t('spaces.document.extract.otherGone'));
      return;
    case 'readOnly':
      toast.warning(t('chat.documentProposal.readOnly'));
      return;
    case 'refused':
      if (end.message !== null) toast.warning(end.message);
      return;
    case 'failed':
      toast.error(t('spaces.document.extract.insertFailed'));
      return;
    case 'left':
      return;
  }
}

export const useDocumentSettingLandings = create<SettingLandingsState>()((set, get) => ({
  pending: {},
  add: (request) => set((state) => ({ pending: { ...state.pending, [request.id]: request } })),
  report: (id, end) => {
    if (get().pending[id] === undefined) return;
    set((state) => {
      const { [id]: _ended, ...rest } = state.pending;
      return { pending: rest };
    });
    tell(end);
  },
  reportSpace: (spaceId, end) => {
    const { pending, report } = get();
    for (const landing of Object.values(pending)) if (landing.spaceId === spaceId) report(landing.id, end);
  },
  reset: () => set({ pending: {} }),
}));

/**
 * Ends the entries waiting for a document whose editor cannot be built (a
 * schema too new, a refused connection), as an Agent proposal for it ends
 * (`use-document-proposal-pickup.ts`).
 * @param spaceId - The document.
 * @param unbuildable - Whether its editor cannot be built.
 */
export function useEndSettingLandingsWhen(spaceId: string, unbuildable: boolean): void {
  const waiting = useDocumentSettingLandings((state) => Object.values(state.pending).some((landing) => landing.spaceId === spaceId));
  React.useEffect(() => {
    if (waiting && unbuildable) useDocumentSettingLandings.getState().reportSpace(spaceId, { outcome: 'failed' });
  }, [waiting, unbuildable, spaceId]);
}
