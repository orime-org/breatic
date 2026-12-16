// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Which assignments a conversation has finished (inner#2413 design 3.4 steps 1 to 3, section 4 "finished" table).
 *
 * After a sync of a conversation the page reads its stored history and asks, for every user message that carries an
 * assigned `annotation` attachment (an opening message, or one a reply took in mid-turn as `data-user-message`),
 * whether the turn it is in ended normally:
 *
 * - the turn is settled: the sync said neither running nor awaiting a card, or a turn with a higher `turnIndex` is
 *   already stored (the next turn runs or waits, and this turn's reply was stored before it opened);
 * - the turn has a stored reply, and its last reply carries none of `data-failed`, `data-interrupted`,
 *   `data-truncated`, `data-ask-awaiting`, `data-blocked`;
 * - no questionnaire or Space read in the turn ended `repliedInChat` (a new message closed the card).
 *
 * Exported names assumed (the design does not name them): `finishedAssignments(messages, sync)` in
 * `@web/features/annotation-assign/finished-assignments`, pure, taking the stored history (oldest first) and
 * `{ running, awaiting }` from the sync answer, and returning `{ messageId, chip }` for each finished assignment, in
 * the order they appear, each once.
 */
import { describe, expect, it } from 'vitest';

import type { ChatAttachedChip } from '@breatic/shared';
import type { StoredUiMessage } from '@web/data/api/chat';
import { finishedAssignments } from '@web/features/annotation-assign/finished-assignments';

/** An annotation attachment as an assignment sends it. */
function assigned(nodeId = 'n1', flag: boolean | 'absent' = true): ChatAttachedChip {
  return {
    id: `annotation-${nodeId}`,
    type: 'annotation',
    name: 'make it warmer',
    data_snapshot: {
      spaceId: 's1',
      spaceName: 'Board',
      target: { surface: 'canvas-sticky', nodeId },
      ...(flag === 'absent' ? {} : { assigned: flag }),
      comments: [{ author: 'Ann', text: 'make it warmer', at: '2026-12-14T08:00:00.000Z' }],
    },
  } as unknown as ChatAttachedChip;
}

const OTHER_CHIP = { id: 'f', type: 'image', name: 'a.png', data_snapshot: { url: 'https://a/i.png' } } as ChatAttachedChip;

/**
 * A stored user message.
 * @param id - The id the page sent it with.
 * @param turnIndex - Its turn.
 * @param chips - What it carried.
 * @returns The message.
 */
function user(id: string, turnIndex: number, chips: ChatAttachedChip[] = []): StoredUiMessage {
  return {
    id,
    role: 'user',
    parts: [...chips.map((chip) => ({ type: 'data-attachment', data: chip })), { type: 'text', text: 'Please handle this annotation.' }],
    metadata: { turnIndex, ts: '2026-12-14T08:00:00.000Z' },
  } as unknown as StoredUiMessage;
}

/**
 * A stored reply.
 * @param id - Its id.
 * @param turnIndex - Its turn.
 * @param parts - Its parts.
 * @returns The message.
 */
function reply(id: string, turnIndex: number, parts: unknown[] = [{ type: 'text', text: 'Done: the sky is warmer.' }]): StoredUiMessage {
  return { id, role: 'assistant', parts, metadata: { turnIndex, ts: '2026-12-14T08:01:00.000Z' } } as unknown as StoredUiMessage;
}

/** A message the user sent while the reply ran, taken in mid-turn. */
function takenIn(id: string, chips: ChatAttachedChip[]): unknown {
  return { type: 'data-user-message', data: { id, words: 'Please handle this annotation.', chips, sentAt: '2026-12-14T08:00:30.000Z' } };
}

/** A questionnaire call as stored once it ended. */
function ask(output: unknown, tool = 'ask_user'): unknown {
  return { type: `tool-${tool}`, toolCallId: `call-${tool}`, state: 'output-available', input: { questions: [] }, output };
}

const IDLE = { running: false, awaiting: false };
const RUNNING = { running: true, awaiting: false };
const AWAITING = { running: false, awaiting: true };

/**
 * The message ids of what was found finished.
 * @param messages - The history.
 * @param sync - The sync answer.
 * @returns The ids.
 */
function ids(messages: StoredUiMessage[], sync: { running: boolean; awaiting: boolean }): string[] {
  return finishedAssignments(messages, sync).map((found) => found.messageId);
}

describe('finishedAssignments — a turn that ended normally', () => {
  it('finds the assignment its opening message carried, with the attachment', () => {
    const chip = assigned();
    expect(finishedAssignments([user('m1', 1, [chip]), reply('r1', 1)], IDLE)).toEqual([{ messageId: 'm1', chip }]);
  });

  it('ignores an annotation attachment that did not come from an assignment, and other attachments', () => {
    expect(ids([user('m1', 1, [assigned('n1', 'absent'), OTHER_CHIP]), reply('r1', 1)], IDLE)).toEqual([]);
    expect(ids([user('m1', 1, [assigned('n1', false)]), reply('r1', 1)], IDLE)).toEqual([]);
  });

  it('finds each assignment of a turn once, and those of earlier turns too', () => {
    const history = [
      user('m1', 1, [assigned('n1')]),
      reply('r1', 1),
      user('m2', 2, [assigned('n2')]),
      reply('r2', 2, [takenIn('m3', [assigned('n3')]), { type: 'text', text: 'both done' }]),
    ];
    expect(ids(history, IDLE)).toEqual(['m1', 'm2', 'm3']);
  });

  it('finds an assignment once when the same stored message appears twice in what was read', () => {
    const opening = user('m1', 1, [assigned()]);
    expect(ids([opening, opening, reply('r1', 1)], IDLE)).toEqual(['m1']);
  });

  it('finds every annotation one message carried, as when two assignments were taken back and sent again together', () => {
    const [one, two] = [assigned(), { ...assigned(), id: 'annotation-other' }];
    expect(finishedAssignments([user('m1', 1, [one, two]), reply('r1', 1)], IDLE)).toEqual([{ messageId: 'm1', chip: one }, { messageId: 'm1', chip: two }]);
  });

  it('finds nothing while the turn has no stored reply', () => {
    expect(ids([user('m1', 1, [assigned()])], IDLE)).toEqual([]);
  });

  it('finds the assignment taken in mid-turn, its message id being the one the page sent it with', () => {
    const chip = assigned('n7');
    const history = [user('m0', 1), reply('r1', 1, [{ type: 'text', text: 'working' }, takenIn('m7', [chip]), { type: 'text', text: 'and that too' }])];
    expect(finishedAssignments(history, IDLE)).toEqual([{ messageId: 'm7', chip }]);
  });

  it('counts an assignment withdrawn from the queue and sent again: the message sent again is the assignment', () => {
    // The withdrawn message never reached the history; the one sent again carries the same assigned attachment.
    const chip = assigned();
    expect(finishedAssignments([user('m9', 1, [chip]), reply('r1', 1)], IDLE)).toEqual([{ messageId: 'm9', chip }]);
  });
});

describe('finishedAssignments — a turn that did not end normally', () => {
  for (const mark of ['data-failed', 'data-interrupted', 'data-truncated', 'data-ask-awaiting', 'data-blocked']) {
    it(`finds nothing when the last reply carries ${mark}`, () => {
      const history = [user('m1', 1, [assigned()]), reply('r1', 1, [{ type: 'text', text: 'partly' }, { type: mark, data: {} }])];
      expect(ids(history, IDLE)).toEqual([]);
    });
  }

  it('judges the turn by its last reply, not an earlier one', () => {
    const history = [user('m1', 1, [assigned()]), reply('r1', 1, [ask({ answers: [] })]), reply('r2', 1, [{ type: 'data-failed', data: {} }])];
    expect(ids(history, IDLE)).toEqual([]);
  });

  it('finds nothing when a new message closed the card the turn waited on', () => {
    const history = [user('m1', 1, [assigned()]), reply('r1', 1, [{ type: 'text', text: 'one question' }, ask({ repliedInChat: true })]), user('m2', 2), reply('r2', 2)];
    expect(ids(history, IDLE)).toEqual([]);
  });

  it('finds nothing when a new message closed a Space read the turn waited on', () => {
    const history = [user('m1', 1, [assigned()]), reply('r1', 1, [ask({ repliedInChat: true }, 'request_space_content')]), user('m2', 2), reply('r2', 2)];
    expect(ids(history, IDLE)).toEqual([]);
  });
});

describe('finishedAssignments — only a settled turn is judged', () => {
  it('finds nothing while the sync says the conversation runs and no later turn is stored', () => {
    expect(ids([user('m1', 1, [assigned()]), reply('r1', 1)], RUNNING)).toEqual([]);
  });

  it('finds nothing while the sync says a card waits and no later turn is stored', () => {
    expect(ids([user('m1', 1, [assigned()]), reply('r1', 1)], AWAITING)).toEqual([]);
  });

  it('waits for the part resumed after a card: the answered card is stored, the rest not yet, the sync says running', () => {
    const history = [user('m1', 1, [assigned()]), reply('r1', 1, [{ type: 'text', text: 'a question' }, ask({ answers: [{ id: 'q', value: 'warm' }] })])];
    expect(ids(history, RUNNING)).toEqual([]);
    // Once the resumed part is stored and the run is over, the turn ended normally.
    expect(ids([...history, reply('r2', 1, [{ type: 'text', text: 'done' }])], IDLE)).toEqual(['m1']);
  });

  it('settles a turn by a later stored turn while the next turn runs', () => {
    const history = [user('m1', 1, [assigned()]), reply('r1', 1), user('m2', 2, [assigned('n2')])];
    expect(ids(history, RUNNING)).toEqual(['m1']);
  });

  it('settles a turn by a later stored turn while the next turn waits on a card', () => {
    const history = [user('m1', 1, [assigned()]), reply('r1', 1), user('m2', 2), reply('r2', 2, [{ type: 'tool-ask_user', toolCallId: 'c2', state: 'input-available', input: { questions: [] } }, { type: 'data-ask-awaiting', data: {} }])];
    expect(ids(history, AWAITING)).toEqual(['m1']);
  });

  it('never judges the newest turn by itself while the sync says it runs', () => {
    const history = [user('m1', 1, [assigned()]), reply('r1', 1), user('m2', 2, [assigned('n2')]), reply('r2', 2)];
    expect(ids(history, RUNNING)).toEqual(['m1']);
  });
});
