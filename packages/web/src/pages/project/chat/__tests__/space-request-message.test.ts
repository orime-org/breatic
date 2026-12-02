// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * A read of Spaces, as the panel reads it off a message (inner#1552,
 * inner#2258).
 *
 * The page reads by itself, so there is no card: the call is drawn as a step,
 * and the server's mark names it as what the turn waits at, the way a
 * questionnaire is: the two tools share the one mark, and a step keeps only
 * its first.
 */
import { describe, it, expect } from 'vitest';
import type { UIMessage } from 'ai';
import { FAILURE_LINES } from '@breatic/shared';
import { toChatMessage } from '@web/pages/project/chat/to-chat-message';
import { LOCALE_CATALOGS, readPath } from '@web/test-utils/locale-catalogs';

const INPUT = {
  reason: 'You asked about the second half of the script and three characters.',
  spaces: [{ id: 'd1', blocks: { from: 41 } }, { id: 'c1', node_ids: ['n1', 'n2', 'n3'] }, { id: 't1' }],
};
const QUESTIONS = [
  { header: 'Ratio', question: 'Which ratio?', multiSelect: false, options: [{ label: '16:9' }, { label: '9:16' }] },
];

/**
 * A reply whose parts are these.
 * @param parts - The parts.
 * @returns The message.
 */
function reply(parts: unknown[]): UIMessage {
  return { id: 'm1', role: 'assistant', parts } as unknown as UIMessage;
}

/**
 * A `request_space_content` part.
 * @param toolCallId - The call.
 * @param state - Where it stands.
 * @param extra - Its output, or a different input.
 * @returns The part.
 */
function request(toolCallId: string, state: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return { type: 'tool-request_space_content', toolCallId, state, input: INPUT, ...extra };
}

/**
 * An `ask_user` part.
 * @param toolCallId - The call.
 * @returns The part, waiting.
 */
function ask(toolCallId: string): Record<string, unknown> {
  return { type: 'tool-ask_user', toolCallId, state: 'input-available', input: { questions: QUESTIONS } };
}

/**
 * The mark naming the card the user is shown.
 * @param toolCallId - The call.
 * @returns The part.
 */
function awaiting(toolCallId: string): Record<string, unknown> {
  return { type: 'data-ask-awaiting', data: { toolCallId } };
}

describe('a read of Spaces a message draws (inner#2258)', () => {
  it('waits for the page when the server named it, drawn as the step it is', () => {
    const view = toChatMessage(reply([{ type: 'text', text: 'Let me look first.' }, request('req-1', 'input-available'), awaiting('req-1')]));

    expect(view.toolCalls?.[0]).toMatchObject({ status: 'pending', runningLine: 'chat.tool.step.requestSpace' });
    expect(view.toolCalls?.[0]).not.toHaveProperty('failureKind');
  });

  it('reads a call answered before, declined or replied to in a row stored before, as done', () => {
    for (const output of [{ spaces: [{ id: 'd1', state: 'read' }] }, { declined: true }, { repliedInChat: true }]) {
      const view = toChatMessage(reply([request('req-1', 'output-available', { output })]));

      expect(view.toolCalls?.[0]).toMatchObject({ status: 'success' });
      expect(view.failureLines).toBeUndefined();
    }
  });

  it('turns away a read after a questionnaire in the same step', () => {
    const view = toChatMessage(reply([ask('ask-1'), request('req-1', 'input-available'), awaiting('ask-1')]));

    expect(view.questionnaires?.map((q) => q.toolCallId)).toEqual(['ask-1']);
    expect(view.toolCalls?.find((c) => c.id === 'req-1')).toMatchObject({ status: 'error', failureKind: 'turned_away' });
  });

  it('turns away a questionnaire after a read in the same step', () => {
    const view = toChatMessage(reply([request('req-1', 'input-available'), ask('ask-1'), awaiting('req-1')]));

    expect(view.questionnaires).toBeUndefined();
    expect(view.toolCalls?.find((c) => c.id === 'ask-1')).toMatchObject({ status: 'error', failureKind: 'turned_away' });
  });

  it('turns away a second read in the step', () => {
    const view = toChatMessage(reply([request('req-1', 'input-available'), request('req-2', 'input-available'), awaiting('req-1')]));

    expect(view.toolCalls?.find((c) => c.id === 'req-1')).toMatchObject({ status: 'pending' });
    expect(view.toolCalls?.find((c) => c.id === 'req-2')).toMatchObject({ status: 'error', failureKind: 'turned_away' });
  });
});

describe('a request the model sent wrong', () => {
  it('names its step on the failure line', () => {
    const view = toChatMessage(
      reply([
        {
          type: 'tool-request_space_content',
          toolCallId: 'req-1',
          state: 'output-error',
          input: { reason: 'r', spaces: [{ id: 'not-listed' }] },
          errorText: 'Invalid input for tool request_space_content',
        },
      ]),
    );

    expect(view.failureLines).toEqual([{ step: { key: 'chat.tool.step.requestSpace' }, reason: FAILURE_LINES.ourFault, count: 1 }]);
  });
});

describe('the words its step uses', () => {
  const KEYS = ['chat.tool.step.requestSpace'];

  it.each(LOCALE_CATALOGS.map(([tag, catalog]) => [tag, catalog] as const))('are all in %s', (_tag, catalog) => {
    const missing = KEYS.filter((key) => typeof readPath(catalog, key) !== 'string' || readPath(catalog, key) === '');

    expect(missing).toEqual([]);
  });

  it.each(LOCALE_CATALOGS.map(([tag, catalog]) => [tag, catalog] as const))(
    'say a reply in the chat with the questionnaire\'s own words in %s',
    (_tag, catalog) => {
      expect(readPath(catalog, 'chat.questionnaire.replied')).toEqual(expect.any(String));
      expect(readPath(catalog, 'chat.spaceRequest.replied')).toBeUndefined();
    },
  );
});
