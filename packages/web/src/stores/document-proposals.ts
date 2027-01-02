// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Each document proposal card's state (inner#1509, design §5.7).
 *
 * A card's state is written by `start` when the user presses it, `view`
 * when they press "View" on a card that landed, and `report` (or
 * `reportSpace` for every press on one document) when the press ends -- the
 * project page reports a document that is gone or a tab closed before the
 * press was taken up, the document Space reports the landing; `reset` clears
 * them all when the project is left. Cards are kept by proposal id,
 * so several cards can wait on one document at once, and the document takes
 * them up in the order they were pressed. A locate press waits the same way
 * and ends the same way, but never touches the card's state (inner#1646).
 *
 * A card holds only where it stands: working, or landed. A press that did not
 * land is told with a toast, here where it is reported, and the card goes
 * back to how it first was so it can be pressed again (design §5.7).
 *
 * Nothing is stored: a reload shows every card as it first was, and a card
 * that already landed is known from the document itself.
 */

import { create } from 'zustand';
import { t, type DocumentProposal } from '@breatic/shared';

import type { SpaceRefusal } from '@web/data/yjs/space-write';
import { toast } from '@web/lib/toast';

/** What the user pressed: put it on as a comment, or write it into the body. */
export type LandingAction = 'comment' | 'write';

/** Where a card stands. */
export type DocumentProposalCardState = 'working' | 'applied';

/**
 * How a press ended. `gone`: a "View" press found the change no longer in
 * the document. `mediaOnly`: nothing was left to write once the media whose
 * address is not in our storage were left out. `located`: a locate press
 * showed where the proposal points. `left`: the user switched away from, or
 * closed, the document a locate or "View" press was waiting on (inner#1646).
 * `refused`: not written, and the user was already told why: the Space's size
 * left no room (with a refusal, inner#1790), or, with no refusal, collab refused the
 * annotation write and its client said so (inner#2291) or the plan prompt told a full
 * storage (inner#1040).
 * `stylesFailed`: a setting card's film style words could not be read (inner#2322).
 */
export type DocumentProposalOutcome =
  | 'applied'
  | 'located'
  | 'left'
  | 'changed'
  | 'blockGone'
  | 'readOnly'
  | 'spaceGone'
  | 'gone'
  | 'mediaOnly'
  | 'refused'
  | 'stylesFailed'
  | 'failed';

/** The warning a press that was stopped is told with: nothing broke, it was not done. */
const WARNING_KEY: Readonly<Record<'changed' | 'blockGone' | 'readOnly' | 'spaceGone' | 'gone', string>> = {
  changed: 'chat.documentProposal.changed',
  blockGone: 'chat.documentProposal.blockGone',
  readOnly: 'chat.documentProposal.readOnly',
  spaceGone: 'chat.documentProposal.spaceGone',
  gone: 'chat.documentProposal.gone',
};

/** What a press puts in the document: a comment either way, else the rewrite or the insert itself. */
export type PressKind = 'comment' | 'rewrite' | 'insert';

/**
 * What a press puts in the document.
 * @param proposal - The proposal.
 * @param action - What was pressed.
 * @returns The kind of change.
 */
export function pressKind(proposal: DocumentProposal, action: LandingAction): PressKind {
  return action === 'comment' ? 'comment' : proposal.kind === 'insert' || proposal.kind === 'card' ? 'insert' : 'rewrite';
}

/** The error a press whose writing failed is told with, by what was pressed. */
const FAILED_KEY: Readonly<Record<PressKind, string>> = {
  comment: 'chat.documentProposal.failedComment',
  rewrite: 'chat.documentProposal.failedRewrite',
  insert: 'chat.documentProposal.failedInsert',
};

/**
 * Tells the user how a press ended, when it is anything a toast says.
 * @param proposal - The proposal pressed.
 * @param action - What it was pressed to do.
 * @param outcome - How it ended.
 * @param leftOut - How many media were left out of what it wrote.
 * @param refusal - Why the Space had no room, for `refused`; absent when the refusal was already said.
 */
function tell(proposal: DocumentProposal, action: LandingAction, outcome: DocumentProposalOutcome, leftOut: number, refusal: SpaceRefusal | undefined): void {
  if (outcome === 'refused') {
    // A rebuild, or a refusal already announced (the annotation write's, a full storage's), said its own sentence.
    if (refusal !== undefined && refusal.reason !== 'resyncing') toast.warning(t('spaces.sizeCap.proposal'));
  } else if (outcome === 'failed') {
    toast.error(t(FAILED_KEY[pressKind(proposal, action)]));
  } else if (outcome === 'stylesFailed') {
    // The same sentence the extract panel shows: the words stay missing until the page is reloaded.
    toast.error(t('spaces.document.extract.stylesFailed'));
  } else if (outcome === 'applied' || outcome === 'mediaOnly') {
    if (leftOut > 0) toast.warning(t('chat.documentProposal.mediaLeftOut', { count: leftOut }));
  } else if (outcome !== 'located' && outcome !== 'left') {
    toast.warning(t(WARNING_KEY[outcome]));
  }
}

/**
 * Tells the user how a locate press ended: it writes nothing, so only a
 * passage or Document that is gone or changed, or a failure, is said.
 * @param outcome - How it ended.
 */
function tellLocated(outcome: DocumentProposalOutcome): void {
  if (outcome === 'failed') toast.error(t('chat.documentProposal.failedLocate'));
  else if (outcome === 'changed' || outcome === 'blockGone' || outcome === 'spaceGone') toast.warning(t(WARNING_KEY[outcome]));
}

/** A press waiting for its document: landing it, showing where it landed, or showing where it points. */
export interface PendingDocumentProposal {
  proposal: DocumentProposal;
  action: LandingAction | 'view' | 'locate';
  /** When it was pressed, relative to the other presses. */
  order: number;
}

/** Every card's state, and the presses still waiting. */
interface DocumentProposalsState {
  cards: Readonly<Partial<Record<string, { state: DocumentProposalCardState; action: LandingAction }>>>;
  pending: Readonly<Partial<Record<string, PendingDocumentProposal>>>;
  /** How many presses there have been, for their order. */
  pressed: number;
  /** How many times each document has changed since it was opened here, for cards to read it again. */
  docVersion: Readonly<Partial<Record<string, number>>>;
  /** A press: ignored while a press of the same card is waiting. */
  start: (proposal: DocumentProposal, action: LandingAction) => void;
  /** A "View" press on a card that landed the way given; writes nothing. */
  view: (proposal: DocumentProposal, landed: LandingAction) => void;
  /** A locate press: shows where the proposal points, leaving the card as it is (inner#1646). */
  locate: (proposal: DocumentProposal) => void;
  /** One document changed. */
  bump: (spaceId: string) => void;
  /** How a press ended, and how many media it left out: ignored for a card with no press waiting. */
  report: (proposalId: string, outcome: DocumentProposalOutcome, leftOut?: number, refusal?: SpaceRefusal) => void;
  /** The same ending for every press waiting on one document. */
  reportSpace: (spaceId: string, outcome: DocumentProposalOutcome) => void;
  reset: () => void;
}

/**
 * The state with one waiting press ended.
 * @param s - The state.
 * @param proposalId - The card.
 * @param outcome - How it ended.
 * @returns The changes.
 */
function ended(
  s: DocumentProposalsState,
  proposalId: string,
  outcome: DocumentProposalOutcome,
): Pick<DocumentProposalsState, 'cards' | 'pending'> {
  const waiting = s.pending[proposalId];
  if (waiting === undefined) return { cards: s.cards, pending: s.pending };
  const { [proposalId]: _gone, ...pending } = s.pending;
  const { [proposalId]: card, ...others } = s.cards;
  if (card === undefined || outcome !== 'applied') return { cards: others, pending };
  return { cards: { ...others, [proposalId]: { state: 'applied', action: card.action } }, pending };
}

export const useDocumentProposals = create<DocumentProposalsState>()((set, get) => ({
  cards: {},
  pending: {},
  pressed: 0,
  docVersion: {},
  start: (proposal, action) =>
    set((s) => {
      const id = proposal.proposalId;
      if (s.pending[id] !== undefined) return s;
      return {
        cards: { ...s.cards, [id]: { state: 'working', action } },
        pending: { ...s.pending, [id]: { proposal, action, order: s.pressed } },
        pressed: s.pressed + 1,
      };
    }),
  view: (proposal, landed) =>
    set((s) => {
      const id = proposal.proposalId;
      if (s.pending[id] !== undefined) return s;
      return {
        cards: { ...s.cards, [id]: { state: 'applied', action: landed } },
        pending: { ...s.pending, [id]: { proposal, action: 'view', order: s.pressed } },
        pressed: s.pressed + 1,
      };
    }),
  locate: (proposal) =>
    set((s) => {
      const id = proposal.proposalId;
      if (s.pending[id] !== undefined) return s;
      return {
        pending: { ...s.pending, [id]: { proposal, action: 'locate', order: s.pressed } },
        pressed: s.pressed + 1,
      };
    }),
  bump: (spaceId) => set((s) => ({ docVersion: { ...s.docVersion, [spaceId]: (s.docVersion[spaceId] ?? 0) + 1 } })),
  report: (proposalId, outcome, leftOut = 0, refusal) => {
    const { pending, cards } = get();
    const waiting = pending[proposalId];
    const card = cards[proposalId];
    if (waiting === undefined) return;
    // A locate press wrote nothing, and a View press that could not reach its
    // document, or whose document the user left, wrote nothing while the
    // change is still there: the card keeps how it was. When the editor could
    // not be built the document Space shows why; a tab closed or switched away
    // from ends the press with nothing to say.
    if (waiting.action === 'locate' || (waiting.action === 'view' && (outcome === 'failed' || outcome === 'left'))) {
      set((s) => {
        const { [proposalId]: _gone, ...rest } = s.pending;
        return { pending: rest };
      });
      if (waiting.action === 'locate') tellLocated(outcome);
      return;
    }
    set((s) => ended(s, proposalId, outcome));
    if (card !== undefined) tell(waiting.proposal, card.action, outcome, leftOut, refusal);
  },
  reportSpace: (spaceId, outcome) => {
    for (const p of pendingFor(spaceId)) get().report(p.proposal.proposalId, outcome);
  },
  reset: () => set({ cards: {}, pending: {}, pressed: 0, docVersion: {} }),
}));

/**
 * The presses waiting on one document, in the order they were made.
 * @param spaceId - The document.
 * @returns The presses.
 */
export function pendingFor(spaceId: string): PendingDocumentProposal[] {
  return Object.values(useDocumentProposals.getState().pending)
    .filter((p): p is PendingDocumentProposal => p?.proposal.spaceId === spaceId)
    .sort((a, b) => a.order - b.order);
}
