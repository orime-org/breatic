// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/** What a local Agent's reply reads as on the panel (inner#2487, design 5 and 6.1). */

import { describe, expect, it } from 'vitest';
import type { UIMessage } from 'ai';

import { toChatMessage } from '@web/pages/project/chat/to-chat-message';
import type { ChatMessage } from '@web/pages/project/chat/types';

const view = (parts: unknown[], streaming = false): ChatMessage =>
  toChatMessage({ id: 'm1', role: 'assistant', parts } as unknown as UIMessage, { local: true, streaming });

let calls = 0;
const done = (name: string, input: unknown, output: unknown = {}): unknown => ({ type: `tool-${name}`, toolCallId: `c${++calls}`, state: 'output-available', input, output });
const failed = (name: string, input: unknown): unknown => ({ type: `tool-${name}`, toolCallId: `c${++calls}`, state: 'output-error', input, errorText: 'no' });

describe('what a local Agent did', () => {
  it('is one line each, in the order it was done, between its words', () => {
    const message = view([
      { type: 'text', text: 'First.' },
      done('local_command', { detail: 'npm run draft' }),
      done('local_read', { detail: 'script.md' }),
      { type: 'text', text: 'Then.' },
      done('propose_canvas_action', {}, { landed: { spaceId: 's1', nodeIds: ['a', 'b'], generating: [] } }),
    ]);
    expect(message.stepLines).toEqual([
      { mark: 'run', key: 'chat.local.step.command', params: { detail: 'npm run draft' } },
      { mark: 'read', key: 'chat.local.step.read', params: { detail: 'script.md' } },
      { mark: 'canvas', key: 'chat.local.step.placed', params: { count: 2, generating: 'yes' }, landed: { spaceId: 's1', nodeIds: ['a', 'b'], generating: [] } },
    ]);
    expect(message.content.indexOf('First.')).toBeLessThan(message.content.indexOf('Then.'));
  });

  it('says it edited the canvas when what it changed was already there', () => {
    const lines = view([
      done('propose_canvas_action', {}, { landed: { spaceId: 's1', nodeIds: ['a'], placed: 0, generating: [] } }),
      done('propose_canvas_action', {}, { landed: { spaceId: 's1', nodeIds: ['a', 'b'], placed: 1 } }),
    ]).stepLines;
    expect(lines).toMatchObject([
      { mark: 'canvas', key: 'chat.local.step.edited', params: { generating: 'yes' } },
      { mark: 'canvas', key: 'chat.local.step.placed', params: { count: 1, generating: 'no' } },
    ]);
  });

  it('keeps the same step done twice as two lines', () => {
    expect(view([done('local_command', { detail: 'ls' }), done('local_command', { detail: 'ls' })]).stepLines).toHaveLength(2);
  });

  it('says a file outside the folder was refused, and how to give it', () => {
    for (const detail of ['~/Desktop/a.png', '/etc/hosts', '../other/b.md', 'C:\\Users\\a.png', '\\\\nas\\c.png']) {
      expect(view([failed('local_read', { detail })]).stepLines).toEqual([{ mark: 'no', key: 'chat.local.step.outside', params: { detail } }]);
    }
    expect(view([failed('local_read', { detail: 'missing.md' })]).stepLines).toEqual([{ mark: 'no', key: 'chat.local.step.failed', params: { detail: 'missing.md' } }]);
  });

  it('does not blame the folder for a command that failed', () => {
    expect(view([failed('local_command', { detail: '/bin/false' })]).stepLines).toEqual([{ mark: 'no', key: 'chat.local.step.failed', params: { detail: '/bin/false' } }]);
  });

  it('draws nothing for what only its program reads', () => {
    const message = view([done('list_models', {}, 'models'), failed('propose_canvas_action', {}), done('local_other', {})]);
    expect(message.stepLines).toBeUndefined();
    expect(message.proposals).toBeUndefined();
  });

  it('offers no card for what it has already done', () => {
    expect(view([
      done('edit_scene', {}, { landed: { spaceId: 's3' } }),
      done('import_model', {}, { landed: { spaceId: 's3', file: 'Chair' } }),
      done('propose_scene_generation', {}, { landed: { spaceId: 's3', generating: [] } }),
      done('view_scene', {}, { landed: { spaceId: 's3' } }),
    ]).stepLines).toMatchObject([
      { mark: 'edit', key: 'chat.local.step.edited', landed: { spaceId: 's3' } },
      { mark: 'edit', key: 'chat.local.step.imported', params: { detail: 'Chair' } },
      { mark: 'generate', key: 'chat.local.step.generatingModel' },
      { mark: 'read', key: 'chat.local.step.viewed' },
    ]);
    const message = view([done('propose_document_edit', {}, { landed: { spaceId: 's2' } })]);
    expect(message.documentProposals).toBeUndefined();
    expect(message.stepLines).toMatchObject([{ key: 'chat.local.step.edited', landed: { spaceId: 's2' } }]);
  });

  it('keeps what watching something cost', () => {
    expect(view([done('understand_media', {}, { text: 'A cat.', credits: 2 }), done('understand_media', {}, 'A dog.')]).stepLines).toEqual([
      { mark: 'read', key: 'chat.local.step.watched', credits: 2 },
      { mark: 'read', key: 'chat.local.step.watched' },
    ]);
  });

  it('says that watching something failed when it cost credits all the same', () => {
    expect(view([done('understand_media', {}, { text: 'No answer came.', credits: 2, failed: true }), failed('understand_media', {})]).stepLines).toEqual([
      { mark: 'no', key: 'chat.local.step.watchFailed', credits: 2 },
    ]);
  });

  it('names the Spaces it read and the file it uploaded', () => {
    expect(view([done('request_space_content', {}, { spaces: [{ name: 'Board' }, { name: 'Script' }] }), done('upload_file', {}, { file: 'a.png' })]).stepLines).toEqual([
      { mark: 'read', key: 'chat.local.step.read', params: { detail: 'Board, Script' } },
      { mark: 'edit', key: 'chat.local.step.uploaded', params: { detail: 'a.png' } },
    ]);
  });
});

describe('what its program asks', () => {
  const ask = { type: 'data-local-ask', id: 'k1', data: { title: '~/Desktop/a.png', options: ['once', 'deny'] } };
  const answer = { type: 'data-local-answer', id: 'k1', data: { askId: 'k1', option: 'once' } };

  it('waits while the run goes on', () => {
    expect(view([ask], true).localAsks).toEqual([{ id: 'k1', title: '~/Desktop/a.png', options: ['once', 'deny'] }]);
  });

  it('is gone once the run is over', () => {
    expect(view([ask]).localAsks).toBeUndefined();
  });

  it('becomes a line once answered', () => {
    const message = view([ask, answer], true);
    expect(message.localAsks).toBeUndefined();
    expect(message.stepLines).toEqual([{ mark: 'read', key: 'chat.local.answered.once', params: { detail: '~/Desktop/a.png' } }]);
  });

  it('is still a line when the reply is read back, which keeps the answer alone', () => {
    const kept = { type: 'data-local-answer', data: { askId: 'k1', option: 'deny', title: '~/Desktop/a.png' } };
    expect(view([kept]).stepLines).toEqual([{ mark: 'refused', key: 'chat.local.answered.deny', params: { detail: '~/Desktop/a.png' } }]);
  });
});

describe('why it stopped', () => {
  it('keeps the reason the client gave and the program\'s words', () => {
    expect(view([{ type: 'data-failed', data: { reason: 'local_quota', said: 'limit reached', program: 'Codex' } }]).localEnding).toEqual({ reason: 'local_quota', said: 'limit reached', program: 'Codex' });
  });

  it('tells a client that went away from a user who pressed stop', () => {
    expect(view([{ type: 'data-interrupted', data: { reason: 'client_gone' } }]).localEnding).toEqual({ reason: 'client_gone' });
    expect(view([{ type: 'data-interrupted', data: {} }]).localEnding).toBeUndefined();
  });
});
