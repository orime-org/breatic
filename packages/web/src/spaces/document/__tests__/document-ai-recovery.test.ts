// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { describe, expect, it } from 'vitest';
import { reduceAiSession, aiDialogButtons, type AiSessionEvent } from '../document-ai-session';

describe('restoring a durable text result', () => {
  it.each([
    ['completed', 'done', 'Saved answer'],
    ['aborted', 'stopped', 'Saved partial'],
    ['failed', 'failed', ''],
  ])('restores %s without generating or charging again', (terminal, state, result) => {
    const step = reduceAiSession(null, { type: 'restoreResult', runId: 'run-one', command: { id: 'refine' }, terminal, result } as unknown as AiSessionEvent);
    expect(step?.session).toMatchObject({ state, result, runId: 'run-one', seq: 1 });
    expect(step?.effects).toEqual([]);
  });

  it('aborts an old stream while restoring without opening a replacement request', () => {
    const before = reduceAiSession(null, { type: 'open', command: { id: 'expand' } }).session;
    const step = reduceAiSession(before, { type: 'restoreResult', runId: 'run-one', command: { id: 'refine' }, terminal: 'completed', result: 'Saved' } as unknown as AiSessionEvent);
    expect(step?.session).toMatchObject({ state: 'done', result: 'Saved', seq: 2 });
    expect(step?.effects).toEqual([{ kind: 'abort', seq: 1 }]);
  });

  it('does not let retry use a recovered result as new generation context', () => {
    const restored = reduceAiSession(null, { type: 'restoreResult', runId: 'run-one', command: { id: 'custom' }, terminal: 'completed', result: 'Saved' } as unknown as AiSessionEvent);
    expect(restored?.session).toMatchObject({ state: 'done' });
    if (!restored?.session) return;
    expect(reduceAiSession(restored.session, { type: 'retry' })).toEqual({ session: restored.session, effects: [] });
  });

  it('rejects late frames from the superseded request', () => {
    const before = reduceAiSession(null, { type: 'open', command: { id: 'expand' } }).session;
    const restored = reduceAiSession(before, { type: 'restoreResult', runId: 'run-one', command: { id: 'refine' }, terminal: 'completed', result: 'Saved' } as unknown as AiSessionEvent);
    expect(restored?.session).toMatchObject({ result: 'Saved' });
    if (!restored?.session) return;
    expect(reduceAiSession(restored.session, { type: 'delta', seq: 1, text: 'Late' }).session?.result).toBe('Saved');
  });

  it('hides regeneration for a recovered result', () => {
    expect(aiDialogButtons({ state: 'done', resultEmpty: false, revealed: true, replaceable: true, insertBlockPresent: true, recovery: true } as Parameters<typeof aiDialogButtons>[0]).retry).toBe(false);
  });
});
