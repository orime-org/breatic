// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The proposal card names the canvas a proposal goes to (inner#2193): only that canvas takes it, and a proposal
 * waiting for the canvas the card asked to be made is handed to it once it exists. Every placement is answered once:
 * placed, failed, or replaced by a later press, which answers it as failed.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { CanvasProposal } from '@breatic/shared';

import { useCanvasStore, type ProposalPlacement } from '@web/stores/canvas';

const PROPOSAL: CanvasProposal = {
  nodes: [{ role: 'generate', type: 'image', name: 'Result', mode: 't2i', model: 'some-model', params: {}, prompt: [{ text: 'x' }] }],
  edges: [],
  modelNote: '',
  rationale: '',
};

/**
 * A placement one press posts.
 * @param spaceId - The canvas it names, or null while that canvas is being made.
 * @returns The placement, with its own answer.
 */
function placement(spaceId: string | null): ProposalPlacement {
  return { spaceId, proposal: PROPOSAL, card: 'call-1', kind: 'place', settle: vi.fn() };
}

beforeEach(() => {
  useCanvasStore.setState({ pendingProposalPlacement: null });
});

describe('a proposal placed on a named canvas', () => {
  it('is taken only by that canvas, once', () => {
    const one = placement('c1');
    useCanvasStore.getState().requestProposalPlacement(one);
    expect(useCanvasStore.getState().takeProposalPlacement('c2')).toBeNull();
    expect(useCanvasStore.getState().takeProposalPlacement('c1')).toEqual(one);
    expect(useCanvasStore.getState().takeProposalPlacement('c1')).toBeNull();
  });

  it('is not taken by any canvas while it waits for the canvas being made', () => {
    useCanvasStore.getState().requestProposalPlacement(placement(null));
    expect(useCanvasStore.getState().takeProposalPlacement('c1')).toBeNull();
  });

  it('goes to the canvas that was made for it', () => {
    const one = placement(null);
    useCanvasStore.getState().requestProposalPlacement(one);
    useCanvasStore.getState().bindProposalPlacement(one, 'new-canvas');
    expect(useCanvasStore.getState().takeProposalPlacement('new-canvas')).toEqual({ ...one, spaceId: 'new-canvas' });
  });

  it('leaves a proposal for a named canvas where it is when another canvas is made', () => {
    const one = placement('c1');
    useCanvasStore.getState().requestProposalPlacement(one);
    useCanvasStore.getState().bindProposalPlacement(one, 'new-canvas');
    expect(useCanvasStore.getState().takeProposalPlacement('new-canvas')).toBeNull();
    expect(useCanvasStore.getState().takeProposalPlacement('c1')?.spaceId).toBe('c1');
  });

  it('tells the card it failed when the canvas it waited for could not be made', () => {
    const one = placement(null);
    useCanvasStore.getState().requestProposalPlacement(one);
    useCanvasStore.getState().dropProposalPlacement(one);
    expect(one.settle).toHaveBeenCalledWith('failed');
    expect(useCanvasStore.getState().pendingProposalPlacement).toBeNull();
  });
});

describe('two presses, one after the other', () => {
  it('answers the first as failed when the second replaces it, so its card is free again', () => {
    const first = placement(null);
    const second = placement('c1');
    useCanvasStore.getState().requestProposalPlacement(first);
    useCanvasStore.getState().requestProposalPlacement(second);
    expect(first.settle).toHaveBeenCalledWith('failed');
    expect(second.settle).not.toHaveBeenCalled();
    expect(useCanvasStore.getState().takeProposalPlacement('c1')).toEqual(second);
  });

  it('binds and drops only the placement it names, never one a later press posted', () => {
    const first = placement(null);
    const second = placement(null);
    useCanvasStore.getState().requestProposalPlacement(first);
    useCanvasStore.getState().requestProposalPlacement(second);
    useCanvasStore.getState().bindProposalPlacement(first, 'made-for-first');
    useCanvasStore.getState().dropProposalPlacement(first);
    expect(second.settle).not.toHaveBeenCalled();
    expect(useCanvasStore.getState().pendingProposalPlacement?.spaceId).toBeNull();
  });
});

describe('leaving the Project', () => {
  it('answers a placement still waiting as failed, so its card is free again', () => {
    const one = placement('c1');
    useCanvasStore.getState().requestProposalPlacement(one);
    useCanvasStore.getState().reset();
    expect(one.settle).toHaveBeenCalledWith('failed');
    expect(useCanvasStore.getState().pendingProposalPlacement).toBeNull();
  });
});
