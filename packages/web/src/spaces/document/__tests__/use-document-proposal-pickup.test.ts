// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The document Space taking up the cards pressed for it (inner#1509, design
 * §5.4 step 3 · §5.7): each landed in the order it was pressed and its ending
 * reported, none taken while the connection's access is unsettled, and every
 * one failed when the editor cannot be built.
 */

import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HocuspocusProvider, HocuspocusProviderWebsocket } from '@hocuspocus/provider';
import * as Y from 'yjs';
import type { ProposalAdmission } from '@web/spaces/document/document-proposal-landing';
import type { CardStyleState } from '@web/spaces/document/use-document-styles';
import type { DocumentProposal } from '@breatic/shared';

import { useDocumentProposals } from '@web/stores/document-proposals';
import { AnnotationWriteRefused } from '@web/data/yjs/annotation-rpc-client';
import { SpaceFullError } from '@web/spaces/document/document-comment-thread-store';

const toast = vi.hoisted(() => ({ warning: vi.fn(), error: vi.fn() }));
vi.mock('@web/lib/toast', () => ({ toast }));

const landProposal = vi.hoisted(() => vi.fn());
const landedAt = vi.hoisted(() => vi.fn());
const sourceAt = vi.hoisted(() => vi.fn());
vi.mock('@web/spaces/document/document-proposal-landing', () => ({ landProposal, landedAt, sourceAt }));

const bindings = vi.hoisted(() => ({ read: vi.fn(), peek: vi.fn(), locate: vi.fn() }));
vi.mock('@web/data/yjs/collab-socket', async (readActual) => ({
  ...await readActual<typeof import('@web/data/yjs/collab-socket')>(),
  readDocConnection: bindings.read,
}));
vi.mock('@web/spaces/document/document-editor-cache', async (readActual) => ({
  ...await readActual<typeof import('@web/spaces/document/document-editor-cache')>(),
  peekDocumentEditor: bindings.peek,
}));
vi.mock('@web/spaces/document/document-comment-selection', async (readActual) => ({
  ...await readActual<typeof import('@web/spaces/document/document-comment-selection')>(),
  requestCommentLocation: bindings.locate,
}));

const setTableFullscreen = vi.hoisted(() => vi.fn());
vi.mock('@web/spaces/document/document-table-fullscreen', async (readActual) => ({
  ...(await readActual<Record<string, unknown>>()),
  setTableFullscreen,
}));

const { useDocumentProposalPickup } = await import('@web/spaces/document/use-document-proposal-pickup');

const onChange = vi.hoisted(() => vi.fn());
const HANDLE = { editor: { onChange, isEditable: true }, undoManager: {} } as never;
const NAME = 'project-p/document-d1';
let provider: HocuspocusProvider;
let doc: Y.Doc;
let transport: HocuspocusProviderWebsocket;

/**
 * A proposal for a document.
 * @param proposalId - Its id.
 * @param spaceId - Its document.
 * @returns The proposal.
 */
function proposal(proposalId: string, spaceId = 'd1'): DocumentProposal {
  return { proposalId, spaceId, spaceName: 'S', kind: 'insert', blockId: null, body: 'x', title: 't', heading: '', original: '', blockType: null, lossy: false };
}

const cards = (): ReturnType<typeof useDocumentProposals.getState>['cards'] => useDocumentProposals.getState().cards;

beforeEach(() => {
  doc = new Y.Doc();
  transport = new HocuspocusProviderWebsocket({ url: 'ws://localhost', autoConnect: false });
  provider = new HocuspocusProvider({ name: NAME, document: doc, websocketProvider: transport });
  provider.isAuthenticated = true;
  provider.authorizedScope = 'read-write';
  useDocumentProposals.getState().reset();
  landProposal.mockReset();
  landedAt.mockReset();
  sourceAt.mockReset();
  toast.warning.mockReset();
  toast.error.mockReset();
  onChange.mockReset();
  onChange.mockReturnValue(() => undefined);
  bindings.read.mockReset();
  bindings.read.mockReturnValue({
    provider,
    document: doc,
    hasEverSynced: true,
    authFailure: null,
    writeAccess: 'granted',
  });
  bindings.peek.mockReset();
  bindings.peek.mockReturnValue(HANDLE);
  bindings.locate.mockReset();
  landedAt.mockReturnValue(null);
});

afterEach(() => {
  provider.destroy();
  transport.destroy();
  doc.destroy();
});

describe('taking up the cards pressed for this document', () => {
  it('lands each in the order pressed, reports how it ended, and leaves other documents alone', async () => {
    const admissions: ProposalAdmission[] = [];
    landProposal.mockImplementation((_h: unknown, p: DocumentProposal, _action: unknown, readAdmission: () => ProposalAdmission) => {
      admissions.push(readAdmission());
      return Promise.resolve(p.proposalId === 'p1' ? { outcome: 'changed' } : { outcome: 'applied', how: 'write', blockId: 'b9' });
    });
    landedAt.mockReturnValue({ how: 'write', blockId: 'b9' });
    useDocumentProposals.getState().start(proposal('p2'), 'write');
    useDocumentProposals.getState().start(proposal('p1'), 'comment');
    useDocumentProposals.getState().start(proposal('p3', 'd2'), 'write');

    const { result } = renderHook(() => useDocumentProposalPickup('d1', HANDLE, 'granted', false, NAME, { name: '', text: '' }));

    await waitFor(() => {
      expect(cards().p1).toBeUndefined();
      expect(toast.warning).toHaveBeenCalledWith('This passage has changed since the proposal.');
    });
    expect(landProposal.mock.calls.map(([, p, action]) => [(p as DocumentProposal).proposalId, action])).toEqual([
      ['p2', 'write'],
      ['p1', 'comment'],
    ]);
    expect(admissions).toEqual([
      { available: true, writeAccess: 'granted' },
      { available: true, writeAccess: 'granted' },
    ]);
    expect(cards().p2?.state).toBe('applied');
    expect(cards().p3?.state).toBe('working');
    expect(result.current).toMatchObject({ how: 'write', blockId: 'b9' });
  });

  it('ends a table full screen before taking up a card, so the body it acts on is on screen (#1427)', async () => {
    const order: string[] = [];
    setTableFullscreen.mockImplementation(() => order.push('exit'));
    landProposal.mockImplementation(() => {
      order.push('land');
      return Promise.resolve({ outcome: 'applied', how: 'write', blockId: 'b9' });
    });
    useDocumentProposals.getState().start(proposal('p1'), 'write');

    renderHook(() => useDocumentProposalPickup('d1', HANDLE, 'granted', false, NAME, { name: '', text: '' }));

    await waitFor(() => expect(order).toContain('land'));
    expect(order[0]).toBe('exit');
    expect(setTableFullscreen).toHaveBeenCalledWith((HANDLE as { editor: unknown }).editor, null);
  });

  it('takes up a card pressed after the document is already open', async () => {
    landProposal.mockResolvedValue({ outcome: 'applied', how: 'write', blockId: 'b1' });
    landedAt.mockReturnValue({ how: 'write', blockId: 'b1' });
    renderHook(() => useDocumentProposalPickup('d1', HANDLE, 'granted', false, NAME, { name: '', text: '' }));

    act(() => {
      useDocumentProposals.getState().start(proposal('p1'), 'write');
    });

    await waitFor(() => {
      expect(cards().p1?.state).toBe('applied');
    });
  });

  it('lands on a read-only connection as not writable', async () => {
    let admission: ProposalAdmission | undefined;
    landProposal.mockImplementation((_handle: unknown, _proposal: unknown, _action: unknown, readAdmission: () => ProposalAdmission) => {
      admission = readAdmission();
      return Promise.resolve({ outcome: 'readOnly' });
    });
    provider.authorizedScope = 'readonly';
    bindings.read.mockReturnValue({
      provider, document: doc, hasEverSynced: true, authFailure: null, writeAccess: 'denied',
    });
    useDocumentProposals.getState().start(proposal('p1'), 'write');

    renderHook(() => useDocumentProposalPickup('d1', HANDLE, 'denied', false, NAME, { name: '', text: '' }));

    await waitFor(() => {
      expect(cards().p1).toBeUndefined();
      expect(toast.warning).toHaveBeenCalledWith('You can only view this Document right now.');
    });
    expect(admission).toEqual({ available: true, writeAccess: 'denied' });
  });

  it('waits while the connection has not said whether it may write, or there is no editor yet', async () => {
    useDocumentProposals.getState().start(proposal('p1'), 'write');

    renderHook(() => useDocumentProposalPickup('d1', HANDLE, 'unknown', false, NAME, { name: '', text: '' }));
    renderHook(() => useDocumentProposalPickup('d1', null, 'granted', false, NAME, { name: '', text: '' }));
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(landProposal).not.toHaveBeenCalled();
    expect(cards().p1?.state).toBe('working');
  });

  it('fails every card waiting on a document whose editor cannot be built', async () => {
    useDocumentProposals.getState().start(proposal('p1'), 'write');
    useDocumentProposals.getState().start(proposal('p2'), 'comment');

    renderHook(() => useDocumentProposalPickup('d1', null, 'granted', true, NAME, { name: '', text: '' }));

    await waitFor(() => {
      expect([cards().p1, cards().p2]).toEqual([undefined, undefined]);
      expect(toast.error).toHaveBeenCalledTimes(2);
    });
    expect(landProposal).not.toHaveBeenCalled();
  });

  it('reports a landing that threw as failed', async () => {
    landProposal.mockRejectedValue(new Error('boom'));
    useDocumentProposals.getState().start(proposal('p1'), 'write');

    renderHook(() => useDocumentProposalPickup('d1', HANDLE, 'granted', false, NAME, { name: '', text: '' }));

    await waitFor(() => {
      expect(cards().p1).toBeUndefined();
      expect(toast.error).toHaveBeenCalledWith('Could not insert. Try again.');
    });
  });
});

describe('a comment press collab refused (inner#2291)', () => {
  // The annotation client has already shown its own toast for these, so the
  // card says nothing more: one refusal, one toast.
  it.each([
    ['INTERNAL', new AnnotationWriteRefused('INTERNAL', 'internal')],
    ['NOT_FOUND', new AnnotationWriteRefused('NOT_FOUND', 'not found')],
    ['CONFLICT', new AnnotationWriteRefused('CONFLICT', 'conflict')],
    ['the Space being full', new SpaceFullError()],
  ])('ends the card without a second toast when the write was refused for %s', async (_label, err) => {
    landProposal.mockRejectedValue(err);
    useDocumentProposals.getState().start(proposal('p1'), 'comment');

    renderHook(() => useDocumentProposalPickup('d1', HANDLE, 'granted', false, NAME, { name: '', text: '' }));

    await waitFor(() => expect(useDocumentProposals.getState().pending.p1).toBeUndefined());
    expect(cards().p1).toBeUndefined();
    expect(toast.error).not.toHaveBeenCalled();
    expect(toast.warning).not.toHaveBeenCalled();
  });

  it('still says the comment failed when the rejection was announced by no one', async () => {
    landProposal.mockRejectedValue(new Error('socket closed'));
    useDocumentProposals.getState().start(proposal('p1'), 'comment');

    renderHook(() => useDocumentProposalPickup('d1', HANDLE, 'granted', false, NAME, { name: '', text: '' }));

    await waitFor(() => expect(useDocumentProposals.getState().pending.p1).toBeUndefined());
    expect(cards().p1).toBeUndefined();
    expect(toast.error.mock.calls).toEqual([['Could not add the comment. Try again.']]);
    expect(toast.warning).not.toHaveBeenCalled();
  });
});

describe('a card shown again (inner#1509 review round 1)', () => {
  it('shows a landed proposal and writes nothing', async () => {
    landedAt.mockReturnValue({ how: 'write', blockId: 'b-shown' });
    useDocumentProposals.getState().view(proposal('p1'), 'write');

    const { result } = renderHook(() => useDocumentProposalPickup('d1', HANDLE, 'granted', false, NAME, { name: '', text: '' }));

    await waitFor(() => {
      expect(cards().p1).toEqual({ state: 'applied', action: 'write' });
    });
    expect(landProposal).not.toHaveBeenCalled();
    expect(result.current).toMatchObject({ how: 'write', blockId: 'b-shown' });
  });

  it('hands the body the thread a comment card is shown at, for the panel to open on it', async () => {
    landedAt.mockReturnValue({ how: 'comment', blockId: 'b-shown', threadId: 't-shown' });
    useDocumentProposals.getState().view(proposal('p1'), 'comment');

    const { result } = renderHook(() => useDocumentProposalPickup('d1', HANDLE, 'granted', false, NAME, { name: '', text: '' }));

    await waitFor(() => {
      expect(result.current).toMatchObject({ how: 'comment', blockId: 'b-shown', threadId: 't-shown' });
    });
  });

  it('hands the body the thread a comment just landed as, without how it was reported', async () => {
    landProposal.mockResolvedValue({ outcome: 'applied', how: 'comment', blockId: 'b1', threadId: 't1', leftOut: 0 });
    landedAt.mockReturnValue({ how: 'comment', blockId: 'b1', threadId: 't1' });
    useDocumentProposals.getState().start(proposal('p1'), 'comment');

    const { result } = renderHook(() => useDocumentProposalPickup('d1', HANDLE, 'granted', false, NAME, { name: '', text: '' }));

    await waitFor(() => {
      expect(result.current).toMatchObject({ how: 'comment', blockId: 'b1', threadId: 't1' });
    });
  });

  it('says the change is gone when it was taken back, and writes nothing', async () => {
    landedAt.mockReturnValue(null);
    useDocumentProposals.getState().view(proposal('p1'), 'write');

    renderHook(() => useDocumentProposalPickup('d1', HANDLE, 'granted', false, NAME, { name: '', text: '' }));

    await waitFor(() => {
      expect(cards().p1).toBeUndefined();
      expect(toast.warning).toHaveBeenCalledWith('This change is no longer in the Document.');
    });
    expect(landProposal).not.toHaveBeenCalled();
  });
});

describe('a card located in its document (inner#1646)', () => {
  const pending = (): ReturnType<typeof useDocumentProposals.getState>['pending'] => useDocumentProposals.getState().pending;

  it('hands the body where the proposal points, writing nothing and leaving the card as it was', async () => {
    sourceAt.mockReturnValue({ outcome: 'located', target: { how: 'source', blockId: 'b3', quote: 'the gate' } });
    useDocumentProposals.getState().locate(proposal('p1'));

    const { result } = renderHook(() => useDocumentProposalPickup('d1', HANDLE, 'granted', false, NAME, { name: '', text: '' }));

    await waitFor(() => {
      expect(pending().p1).toBeUndefined();
    });
    expect(result.current).toMatchObject({ how: 'source', blockId: 'b3', quote: 'the gate', documentName: NAME, handle: HANDLE });
    expect(landProposal).not.toHaveBeenCalled();
    expect(bindings.locate).not.toHaveBeenCalled();
    expect(cards().p1).toBeUndefined();
    expect(toast.warning).not.toHaveBeenCalled();
    expect(toast.error).not.toHaveBeenCalled();
  });

  it('locates on a read-only connection too', async () => {
    sourceAt.mockReturnValue({ outcome: 'located', target: { how: 'source', blockId: 'b3' } });
    bindings.read.mockReturnValue({ provider, document: doc, hasEverSynced: true, authFailure: null, writeAccess: 'denied' });
    useDocumentProposals.getState().locate(proposal('p1'));

    const { result } = renderHook(() => useDocumentProposalPickup('d1', HANDLE, 'denied', false, NAME, { name: '', text: '' }));

    await waitFor(() => {
      expect(result.current).toMatchObject({ how: 'source', blockId: 'b3' });
    });
    expect(toast.warning).not.toHaveBeenCalled();
  });

  it('still shows the passage, with a warning, when it changed since the proposal', async () => {
    sourceAt.mockReturnValue({ outcome: 'changed', target: { how: 'source', blockId: 'b3' } });
    useDocumentProposals.getState().locate(proposal('p1'));

    const { result } = renderHook(() => useDocumentProposalPickup('d1', HANDLE, 'granted', false, NAME, { name: '', text: '' }));

    await waitFor(() => {
      expect(toast.warning).toHaveBeenCalledWith('This passage has changed since the proposal.');
    });
    expect(result.current).toMatchObject({ how: 'source', blockId: 'b3' });
  });

  it('shows nothing and says so when the passage was deleted', async () => {
    sourceAt.mockReturnValue({ outcome: 'blockGone' });
    useDocumentProposals.getState().locate(proposal('p1'));

    const { result } = renderHook(() => useDocumentProposalPickup('d1', HANDLE, 'granted', false, NAME, { name: '', text: '' }));

    await waitFor(() => {
      expect(toast.warning).toHaveBeenCalledWith('This passage has been deleted.');
    });
    expect(result.current).toBeNull();
    expect(pending().p1).toBeUndefined();
  });

  it('hands the body a new location each time the same card is located again', async () => {
    sourceAt.mockReturnValue({ outcome: 'located', target: { how: 'source', blockId: 'b3' } });
    const { result } = renderHook(() => useDocumentProposalPickup('d1', HANDLE, 'granted', false, NAME, { name: '', text: '' }));

    act(() => {
      useDocumentProposals.getState().locate(proposal('p1'));
    });
    await waitFor(() => {
      expect(result.current).not.toBeNull();
    });
    const first = result.current;
    act(() => {
      useDocumentProposals.getState().locate(proposal('p1'));
    });

    await waitFor(() => {
      expect(result.current).not.toBe(first);
    });
    expect(result.current).toMatchObject({ how: 'source', blockId: 'b3' });
  });

  it.each([
    ['write', { how: 'write', blockId: 'w1' }],
    ['comment', { how: 'comment', blockId: 'b2', threadId: 't1' }],
  ] as const)('shows where a proposal already landed as a %s, without saying its passage is gone (implementation review round 1)', async (how, at) => {
    landedAt.mockReturnValue(at);
    sourceAt.mockReturnValue({ outcome: 'blockGone' });
    useDocumentProposals.getState().locate(proposal('p1'));

    const { result } = renderHook(() => useDocumentProposalPickup('d1', HANDLE, 'granted', false, NAME, { name: '', text: '' }));

    await waitFor(() => {
      expect(pending().p1).toBeUndefined();
    });
    expect(result.current).toMatchObject(at);
    expect(sourceAt).not.toHaveBeenCalled();
    expect(bindings.locate).toHaveBeenCalledTimes(how === 'comment' ? 1 : 0);
    expect(cards().p1).toBeUndefined();
    expect(toast.warning).not.toHaveBeenCalled();
    expect(toast.error).not.toHaveBeenCalled();
  });

  it('says it could not locate when the editor cannot be built', async () => {
    useDocumentProposals.getState().locate(proposal('p1'));

    renderHook(() => useDocumentProposalPickup('d1', null, 'granted', true, NAME, { name: '', text: '' }));

    await waitFor(() => {
      expect(toast.error).toHaveBeenCalledWith('Could not locate. Try again.');
    });
    expect(sourceAt).not.toHaveBeenCalled();
  });
});

describe('the document changing', () => {
  it('is counted once the editor is there and on each change', () => {
    renderHook(() => useDocumentProposalPickup('d1', HANDLE, 'granted', false, NAME, { name: '', text: '' }));
    expect(useDocumentProposals.getState().docVersion.d1).toBe(1);

    (onChange.mock.calls[0]?.[0] as () => void)();

    expect(useDocumentProposals.getState().docVersion.d1).toBe(2);
  });
});

describe('media left out of a landing (review round 6)', () => {
  it('are counted in a toast once the press lands', async () => {
    landProposal.mockResolvedValue({ outcome: 'applied', how: 'write', blockId: 'b', leftOut: 2 });
    landedAt.mockReturnValue({ how: 'write', blockId: 'b' });
    useDocumentProposals.getState().start(proposal('p1'), 'write');

    renderHook(() => useDocumentProposalPickup('d1', HANDLE, 'granted', false, NAME, { name: '', text: '' }));

    await waitFor(() => {
      expect(toast.warning).toHaveBeenCalledWith('2 images, videos or audio are outside links and will not be added.');
    });
  });
});

describe('a setting card the Agent proposed, written with the default style (inner#2322)', () => {
  /**
   * A setting card proposal for this document.
   * @param proposalId - Its id.
   * @returns The proposal.
   */
  function cardProposal(proposalId: string): DocumentProposal {
    return {
      ...proposal(proposalId),
      kind: 'card',
      card: { kind: 'character', item: { name: 'Forrest', scenes: '', fields: {}, suggestions: [] }, sourceSpaceId: 'd1' },
    } as unknown as DocumentProposal;
  }

  it('waits while the style words load, then lands with them', async () => {
    landProposal.mockResolvedValue({ outcome: 'applied', how: 'write', blockId: 'b1' });
    landedAt.mockReturnValue({ how: 'write', blockId: 'b1' });
    useDocumentProposals.getState().start(cardProposal('c1'), 'write');
    const { rerender } = renderHook(
      ({ style }: { style: CardStyleState }) => useDocumentProposalPickup('d1', HANDLE, 'granted', false, NAME, style),
      { initialProps: { style: 'loading' as CardStyleState } },
    );

    await act(async () => {
      await Promise.resolve();
    });
    expect(landProposal).not.toHaveBeenCalled();
    expect(cards().c1?.state).toBe('working');

    rerender({ style: { name: 'Noir', text: 'high contrast' } });

    await waitFor(() => expect(cards().c1?.state).toBe('applied'));
    expect(landProposal.mock.calls[0]?.[4]).toEqual({ name: 'Noir', text: 'high contrast' });
  });

  it('says the styles could not load and to refresh, writes nothing, and leaves the card to press again', async () => {
    useDocumentProposals.getState().start(cardProposal('c1'), 'write');

    renderHook(() => useDocumentProposalPickup('d1', HANDLE, 'granted', false, NAME, 'failed'));

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('The styles could not load. Refresh the page.'));
    expect(toast.error).toHaveBeenCalledTimes(1);
    expect(useDocumentProposals.getState().pending.c1).toBeUndefined();
    expect(cards().c1).toBeUndefined();
    expect(landProposal).not.toHaveBeenCalled();
  });
});
