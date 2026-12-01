// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The proposal card names the canvas a proposal goes to (inner#2193): only that canvas takes it, and a proposal
 * waiting for the canvas the card asked to be made is handed to it once it exists.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { CanvasProposal } from '@breatic/shared';

import { useCanvasStore } from '@web/stores/canvas';

const PROPOSAL: CanvasProposal = {
  nodes: [{ role: 'generate', type: 'image', name: 'Result', mode: 't2i', model: 'some-model', params: {}, prompt: [{ text: 'x' }] }],
  edges: [],
  modelNote: '',
  rationale: '',
};

beforeEach(() => {
  useCanvasStore.setState({ pendingProposalPlacement: null });
});

describe('a proposal placed on a named canvas', () => {
  it('is taken only by that canvas, once', () => {
    const settle = vi.fn();
    useCanvasStore.getState().requestProposalPlacement({ spaceId: 'c1', proposal: PROPOSAL, settle });
    expect(useCanvasStore.getState().takeProposalPlacement('c2')).toBeNull();
    expect(useCanvasStore.getState().takeProposalPlacement('c1')).toEqual({ spaceId: 'c1', proposal: PROPOSAL, settle });
    expect(useCanvasStore.getState().takeProposalPlacement('c1')).toBeNull();
  });

  it('is not taken by any canvas while it waits for the canvas being made', () => {
    useCanvasStore.getState().requestProposalPlacement({ spaceId: null, proposal: PROPOSAL, settle: vi.fn() });
    expect(useCanvasStore.getState().takeProposalPlacement('c1')).toBeNull();
  });

  it('goes to the canvas that was made for it', () => {
    const settle = vi.fn();
    useCanvasStore.getState().requestProposalPlacement({ spaceId: null, proposal: PROPOSAL, settle });
    useCanvasStore.getState().bindProposalPlacement('new-canvas');
    expect(useCanvasStore.getState().takeProposalPlacement('new-canvas')).toEqual({ spaceId: 'new-canvas', proposal: PROPOSAL, settle });
  });

  it('leaves a proposal for a named canvas where it is when another canvas is made', () => {
    useCanvasStore.getState().requestProposalPlacement({ spaceId: 'c1', proposal: PROPOSAL, settle: vi.fn() });
    useCanvasStore.getState().bindProposalPlacement('new-canvas');
    expect(useCanvasStore.getState().takeProposalPlacement('new-canvas')).toBeNull();
    expect(useCanvasStore.getState().takeProposalPlacement('c1')?.spaceId).toBe('c1');
  });

  it('tells the card it failed when the canvas it waited for could not be made', () => {
    const settle = vi.fn();
    useCanvasStore.getState().requestProposalPlacement({ spaceId: null, proposal: PROPOSAL, settle });
    useCanvasStore.getState().dropProposalPlacement();
    expect(settle).toHaveBeenCalledWith('failed');
    expect(useCanvasStore.getState().pendingProposalPlacement).toBeNull();
  });
});
