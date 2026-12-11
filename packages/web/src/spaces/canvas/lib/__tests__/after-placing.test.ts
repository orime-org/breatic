// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Where the user's attention goes once a flow is placed (#263): what is
 * selected and whether a panel opens -- and the answer turns on how many
 * things in the flow are waiting to be generated.
 */

import { describe, it, expect } from 'vitest';
import type { CanvasProposal, ProposalNode } from '@breatic/shared';

import { whatToFocus } from '@web/spaces/canvas/lib/after-placing';

/** A node waiting for the user to press Generate. */
const generates = (name: string): ProposalNode => ({
  role: 'generate',
  type: 'image',
  name,
  mode: 't2i',
  model: 'a-model',
  prompt: [{ text: 'white ground' }],
});

/** A node carrying words already written. */
const written = (name: string): ProposalNode => ({
  role: 'written',
  type: 'text',
  name,
  prompt: [{ text: 'a pour-over kettle' }],
});

/** A proposal out of nodes. */
const flow = (nodes: ProposalNode[]): CanvasProposal => ({
  nodes,
  edges: [],
  rationale: '',
});

describe('what the canvas puts the user on', () => {
  it('opens the one panel there is, so they read the prompt just written', () => {
    const proposal = flow([written('Copy'), generates('Result')]);

    const focus = whatToFocus(proposal, { nodeIds: ['n-copy', 'n-result'], groupId: 'g-1' });

    expect(focus).toEqual({
      select: ['n-result'],
      panel: { nodeId: 'n-result', type: 'image' },
    });
  });

  it('selects the one generation and opens no panel after Run, which the server generates', () => {
    const proposal = flow([written('Copy'), generates('Result')]);

    const focus = whatToFocus(proposal, { nodeIds: ['n-copy', 'n-result'], groupId: 'g-1' }, true);

    expect(focus).toEqual({ select: ['n-result'] });
  });

  it('selects the group and opens nothing when several things generate', () => {
    // A panel is up to 600px wide and hangs under its own node, so opening
    // one covers the others -- the same thing as moving the camera on them.
    const proposal = flow([generates('One'), generates('Two'), generates('Three')]);

    const focus = whatToFocus(proposal, {
      nodeIds: ['n-1', 'n-2', 'n-3'],
      groupId: 'g-1',
    });

    expect(focus).toEqual({ select: ['g-1'] });
  });

  it('opens the panel of the one node that runs, past the nodes already on the canvas it draws on or deletes', () => {
    const onCanvas = (name: string, fields: Partial<ProposalNode> = {}): ProposalNode => ({ role: 'generate', type: 'image', name, existing: name, ...fields });
    const proposal = flow([onCanvas('photo'), generates('Watercolour'), onCanvas('draft', { remove: true })]);

    expect(whatToFocus(proposal, { nodeIds: ['photo', 'n-new', 'draft'] })).toEqual({ select: ['n-new'], panel: { nodeId: 'n-new', type: 'image' } });
    expect(whatToFocus(flow([onCanvas('photo'), onCanvas('hero', { prompt: [{ text: 'night' }] })]), { nodeIds: ['photo', 'hero'] })).toEqual({ select: ['hero'], panel: { nodeId: 'hero', type: 'image' } });
    expect(whatToFocus(flow([onCanvas('draft', { remove: true })]), { nodeIds: ['draft'] })).toEqual({ select: [] });
  });

  it('points at nothing when nothing in the flow generates', () => {
    // The check turns this shape away before a card is drawn, so reaching
    // here means a payload came in some other way. Leaving the user's
    // selection alone beats pointing them at a guess.
    const proposal = flow([written('Copy')]);

    const focus = whatToFocus(proposal, { nodeIds: ['n-copy'] });

    expect(focus).toEqual({ select: [] });
  });
});
