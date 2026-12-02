// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Reading a proposal off a turn, so the card survives a reload (#229).
 *
 * Nothing about a card is stored: it is rebuilt from the tool call every time
 * the message is read, which is what makes it the same card after a refresh
 * and several turns later. A call that was refused carries a reason instead of
 * a group, and a row stored before this tool existed carries the model's own
 * text -- reading either as a proposal would put a card in front of the user
 * that builds nothing, or take the whole conversation down while it is built.
 */

import { describe, it, expect } from 'vitest';
import type { UIMessage } from 'ai';

import { toChatMessage } from '@web/pages/project/chat/to-chat-message';

/**
 * A finished `propose_canvas_action` call, as the protocol carries it.
 * @param output - What the tool answered with.
 * @returns The message it sits on.
 */
function turnWith(output: unknown): UIMessage {
  return {
    id: 'm',
    role: 'assistant',
    parts: [
      {
        type: 'tool-propose_canvas_action',
        toolCallId: 'p1',
        state: 'output-available',
        input: {},
        output,
      },
    ],
  } as unknown as UIMessage;
}

const ACCEPTED = {
  placed: true,
  nodes: [
    { role: 'source', type: 'image', name: 'Your photo' },
    { role: 'generate', type: 'image', name: 'Result', mode: 'i2i', model: 'm' },
  ],
  edges: [{ fromIndex: 0, toIndex: 1 }],
  modelNote: 'Quick and faithful',
  rationale: 'Two nodes',
  groupName: 'On a white ground',
};

describe('a turn that proposed a group', () => {
  it('carries the group and what the card says about it', () => {
    const message = toChatMessage(turnWith(ACCEPTED));

    expect(message.proposals).toHaveLength(1);
    expect(message.proposals?.[0]?.toolCallId).toBe(message.toolCalls?.[0]?.id);
    expect(message.proposals?.[0]?.proposal.nodes).toHaveLength(2);
    expect(message.proposals?.[0]?.proposal.edges).toEqual([{ fromIndex: 0, toIndex: 1 }]);
    expect(message.proposals?.[0]?.proposal.modelNote).toBe('Quick and faithful');
    expect(message.proposals?.[0]?.proposal.rationale).toBe('Two nodes');
  });

  it('carries whether each generation draws a prompt box, which the canvas reads', () => {
    // The canvas reads it off the answer rather than the model catalog, which
    // may not have loaded when the user presses Place or Run.
    const message = toChatMessage(
      turnWith({
        ...ACCEPTED,
        nodes: [
          ACCEPTED.nodes[0]!,
          { ...ACCEPTED.nodes[1]!, takesPrompt: false },
        ],
      }),
    );

    expect(message.proposals?.[0]?.proposal.nodes[1]?.takesPrompt).toBe(false);
  });

  it('carries each generation\u2019s estimate, and one with no price on this deployment as having none', () => {
    // The card says at least once a generation is unpriced, as the model's own total does.
    const message = toChatMessage(
      turnWith({ ...ACCEPTED, prices: [{ index: 1, estimate: { credits: 4.5, bound: 'exact' } }, { index: 0 }] }),
    );

    expect(message.proposals?.[0]?.proposal.prices).toEqual([{ index: 1, estimate: { credits: 4.5, bound: 'exact' } }, { index: 0 }]);
  });

  it('carries the name the group will land under', () => {
    // Rebuilt field by field here, so a field left off this list passes the
    // tool's own check and then goes missing on the way to the canvas -- the
    // group lands under the canvas's fixed default and nothing says why.
    const message = toChatMessage(turnWith(ACCEPTED));

    expect(message.proposals?.[0]?.proposal.groupName).toBe('On a white ground');
  });
});

describe('a turn whose proposal never reached the user', () => {
  it('draws no card for one the tool refused', () => {
    const message = toChatMessage(
      turnWith({ placed: false, reason: '"i2i" needs a node to put it in.' }),
    );

    expect(message.proposals).toBeUndefined();
  });

  it('draws no card for a row stored before the tool answered in groups', () => {
    const message = toChatMessage(turnWith('I have proposed a pair of nodes.'));

    expect(message.proposals).toBeUndefined();
  });
});

describe('a turn whose proposal was stored in a shape this build no longer places', () => {
  // Stored on 2026-10-07, before the `ref` mark was taken out (inner#1499).
  const STALE = {
    ...ACCEPTED,
    nodes: [
      ACCEPTED.nodes[0],
      {
        ...ACCEPTED.nodes[1],
        prompt: [{ text: 'from ' }, { slot: { kind: 'ref', label: 'Your photo', note: 'step one' } }],
      },
    ],
  };

  it('draws no card that could be pressed', () => {
    expect(toChatMessage(turnWith(STALE)).proposals).toBeUndefined();
  });

  it('says a proposal there has expired', () => {
    expect(toChatMessage(turnWith(STALE)).hasExpiredProposal).toBe(true);
  });

  it('says nothing has expired on a turn whose proposal is current', () => {
    expect(toChatMessage(turnWith(ACCEPTED)).hasExpiredProposal).toBeUndefined();
  });

  it('says nothing has expired on a proposal the tool refused', () => {
    expect(toChatMessage(turnWith({ placed: false, reason: 'no' })).hasExpiredProposal).toBeUndefined();
  });
});

describe('a proposal with a ref to an optional input (inner#1811, CAP-9)', () => {
  it('keeps the ref marked optional, which tells the canvas to leave its paragraph out while the node is empty', () => {
    const message = toChatMessage(
      turnWith({
        ...ACCEPTED,
        nodes: [
          ACCEPTED.nodes[0]!,
          { ...ACCEPTED.nodes[1]!, prompt: [{ text: 'Looks like ' }, { ref: 0, optional: true }, { text: '.' }] },
        ],
      }),
    );
    expect(message.proposals?.[0]?.proposal.nodes[1]?.prompt?.[1]).toEqual({ ref: 0, optional: true });
  });
});
