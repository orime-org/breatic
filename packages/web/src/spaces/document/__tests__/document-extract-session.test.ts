// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The extract panel's session (inner#2142 design 13.2), one case per cell of
 * its table that the reducer decides. E11 to E14 (the document changing,
 * switching tabs, the editor going away, the snapshot panel or table
 * fullscreen hiding the panel) leave the session as it is: no event reaches
 * here.
 */

import { describe, expect, it } from 'vitest';
import type { ExtractItem } from '@breatic/shared';
import {
  reduceExtractSession,
  type ExtractSession,
  type ExtractSessionEvent,
  type ExtractStep,
} from '@web/spaces/document/document-extract-session';

/**
 * A character item.
 * @param name - Its name.
 * @returns The item.
 */
function item(name: string): ExtractItem {
  return {
    name,
    scenes: '1, 2',
    fields: { age: '', gender: '', identity: '', look: '', outfit: '', personality: '' },
    suggestions: [],
  };
}

/**
 * Run events from a session and return the last step.
 * @param start - The session before.
 * @param events - The events in order.
 * @returns The last step.
 */
function run(start: ExtractSession | null, ...events: ExtractSessionEvent[]): ExtractStep {
  let step: ExtractStep = { session: start, effects: [] };
  for (const event of events) step = reduceExtractSession(step.session, event);
  return step;
}

const OPEN: ExtractSessionEvent = { type: 'open', kind: 'character', styleId: 's-1' };

/**
 * A session streaming its first request with two items in, the second
 * unchecked by the user.
 * @returns The session.
 */
function streamingWithTwo(): ExtractSession {
  return run(
    null,
    OPEN,
    { type: 'item', seq: 1, section: 0, item: item('Lin Xia') },
    { type: 'item', seq: 1, section: 0, item: item('Old Zhou') },
    { type: 'toggle', index: 1 },
  ).session!;
}

describe('E1 open', () => {
  it('from none: streams and sends the request', () => {
    const step = run(null, OPEN);
    expect(step.session).toEqual({ state: 'streaming', kind: 'character', seq: 1, entries: [], styleId: 's-1' });
    expect(step.effects).toEqual([{ kind: 'request', seq: 1, extract: 'character' }]);
  });

  it('while streaming the same kind: nothing changes', () => {
    const before = streamingWithTwo();
    expect(run(before, OPEN)).toEqual({ session: before, effects: [] });
  });

  it('while streaming another kind: aborts the old request and streams a new seq', () => {
    const step = run(streamingWithTwo(), { type: 'open', kind: 'scene', styleId: 's-1' });
    expect(step.session).toMatchObject({ state: 'streaming', kind: 'scene', seq: 2, entries: [] });
    expect(step.effects).toEqual([{ kind: 'abort', seq: 1 }, { kind: 'request', seq: 2, extract: 'scene' }]);
  });

  it('when finished on the same kind: nothing changes', () => {
    const done = run(streamingWithTwo(), { type: 'done', seq: 1 }).session!;
    expect(run(done, OPEN)).toEqual({ session: done, effects: [] });
  });

  it('when finished on another kind: streams a new seq without aborting', () => {
    const done = run(streamingWithTwo(), { type: 'done', seq: 1 }).session!;
    const step = run(done, { type: 'open', kind: 'prop', styleId: null });
    expect(step.session).toMatchObject({ state: 'streaming', kind: 'prop', seq: 2, entries: [] });
    expect(step.effects).toEqual([{ kind: 'request', seq: 2, extract: 'prop' }]);
  });

  it('when failed: streams a new seq', () => {
    const failed = run(streamingWithTwo(), { type: 'error', seq: 1 }).session!;
    const step = run(failed, OPEN);
    expect(step.session).toMatchObject({ state: 'streaming', seq: 2 });
    expect(step.effects).toEqual([{ kind: 'request', seq: 2, extract: 'character' }]);
  });
});

describe('E2 item', () => {
  it('with no session: dropped', () => {
    expect(run(null, { type: 'item', seq: 1, section: 0, item: item('A') })).toEqual({ session: null, effects: [] });
  });

  it('while streaming with the same seq: appended and checked, each a new card', () => {
    const session = run(null, OPEN, { type: 'item', seq: 1, section: 0, item: item('A') }, { type: 'item', seq: 1, section: 0, item: item('B') }).session!;
    expect(session.entries).toStrictEqual([
      { item: item('A'), checked: true, sections: [0] },
      { item: item('B'), checked: true, sections: [0] },
    ]);
  });

  it('checks every item that arrives, whatever else it carries (inner#2142 design 17.1)', () => {
    // The extract tool no longer leaves items out; a stale "skipped" key from an
    // older server reply must not uncheck one.
    const stale = { ...item('A'), skipped: true, skipReason: 'only in scene 4' } as never;
    const session = run(null, OPEN, { type: 'item', seq: 1, section: 0, item: stale }).session!;
    expect(session.entries[0]!.checked).toBe(true);
  });

  it('while streaming with another seq: dropped', () => {
    const before = streamingWithTwo();
    expect(run(before, { type: 'item', seq: 0, section: 0, item: item('X') })).toEqual({ session: before, effects: [] });
  });

  it('when finished or failed: dropped', () => {
    const done = run(streamingWithTwo(), { type: 'done', seq: 1 }).session!;
    expect(run(done, { type: 'item', seq: 1, section: 0, item: item('X') }).session).toBe(done);
    const failed = run(streamingWithTwo(), { type: 'error', seq: 1 }).session!;
    expect(run(failed, { type: 'item', seq: 1, section: 0, item: item('X') }).session).toBe(failed);
  });
});

describe('E2 item across the sections of a long document (inner#2142 design 17.6)', () => {
  /**
   * A character item with scenes and fields of its own.
   * @param name - Its name.
   * @param scenes - Its scenes.
   * @param fields - The fields it fills.
   * @returns The item.
   */
  function filled(name: string, scenes: string, fields: Record<string, string>): ExtractItem {
    return { ...item(name), scenes, fields: { ...item(name).fields, ...fields } } as ExtractItem;
  }

  it('merges an item of the same name from a later section into its entry, keeping the check', () => {
    const session = run(
      null,
      OPEN,
      { type: 'item', seq: 1, section: 0, item: filled('Lin Xia', '1, 3', { age: '17' }) },
      { type: 'toggle', index: 0 },
      { type: 'item', seq: 1, section: 1, item: filled('Lin Xia', '3, 8', { age: '18', outfit: 'coat' }) },
    ).session!;
    expect(session.entries).toHaveLength(1);
    expect(session.entries[0]!.checked).toBe(false);
    expect(session.entries[0]!.sections).toEqual([0, 1]);
    expect(session.entries[0]!.item.scenes).toBe('1, 3, 8');
    expect(session.entries[0]!.item.fields).toMatchObject({ age: '17', outfit: 'coat' });
  });

  it('keeps two items of the same name from one section apart', () => {
    const session = run(
      null,
      OPEN,
      { type: 'item', seq: 1, section: 0, item: item('Police officer') },
      { type: 'item', seq: 1, section: 0, item: item('Police officer') },
    ).session!;
    expect(session.entries).toHaveLength(2);
  });

  it('appends every shot, whatever its name', () => {
    const shot = { name: 'Shot 1', scenes: '1', fields: {}, suggestions: [] } as unknown as ExtractItem;
    const session = run(
      null,
      { type: 'open', kind: 'shot', styleId: null },
      { type: 'item', seq: 1, section: 0, item: shot },
      { type: 'item', seq: 1, section: 1, item: shot },
    ).session!;
    expect(session.entries).toHaveLength(2);
  });
});

describe('E3 done and E4 error', () => {
  it('done with the same seq finishes; another seq is dropped', () => {
    expect(run(streamingWithTwo(), { type: 'done', seq: 1 }).session!.state).toBe('done');
    const before = streamingWithTwo();
    expect(run(before, { type: 'done', seq: 9 }).session).toBe(before);
  });

  it('error with the same seq fails, clears the entries and toasts, once', () => {
    const step = run(streamingWithTwo(), { type: 'error', seq: 1 });
    expect(step.session).toMatchObject({ state: 'failed', entries: [] });
    expect(step.effects).toEqual([{ kind: 'toastFailure' }]);
  });

  it('error with another seq, or after the end, does nothing', () => {
    const before = streamingWithTwo();
    expect(run(before, { type: 'error', seq: 9 })).toEqual({ session: before, effects: [] });
    const done = run(streamingWithTwo(), { type: 'done', seq: 1 }).session!;
    expect(run(done, { type: 'error', seq: 1 })).toEqual({ session: done, effects: [] });
  });
});

describe('E5 stop, E6 retry, E7 close', () => {
  it('stop while streaming keeps the items and aborts', () => {
    const step = run(streamingWithTwo(), { type: 'stop' });
    expect(step.session).toMatchObject({ state: 'stopped' });
    expect(step.session!.entries).toHaveLength(2);
    expect(step.effects).toEqual([{ kind: 'abort', seq: 1 }]);
  });

  it('retry when stopped, done or failed streams a new seq with no items', () => {
    for (const end of [{ type: 'stop' }, { type: 'done', seq: 1 }, { type: 'error', seq: 1 }] as ExtractSessionEvent[]) {
      const step = run(streamingWithTwo(), end, { type: 'retry' });
      expect(step.session).toMatchObject({ state: 'streaming', seq: 2, entries: [] });
      expect(step.effects).toEqual([{ kind: 'request', seq: 2, extract: 'character' }]);
    }
  });

  it('retry while streaming does nothing', () => {
    const before = streamingWithTwo();
    expect(run(before, { type: 'retry' })).toEqual({ session: before, effects: [] });
  });

  it('close while streaming ends the session and aborts; otherwise just ends it', () => {
    expect(run(streamingWithTwo(), { type: 'close' })).toEqual({ session: null, effects: [{ kind: 'abort', seq: 1 }] });
    const done = run(streamingWithTwo(), { type: 'done', seq: 1 }).session!;
    expect(run(done, { type: 'close' })).toEqual({ session: null, effects: [] });
  });
});

describe('E8 toggle, E9 style', () => {
  it('toggles one entry while streaming or finished', () => {
    const session = run(streamingWithTwo(), { type: 'toggle', index: 1 }).session!;
    expect(session.entries.map((e) => e.checked)).toEqual([true, true]);
    const done = run(session, { type: 'done', seq: 1 }, { type: 'toggle', index: 0 }).session!;
    expect(done.entries.map((e) => e.checked)).toEqual([false, true]);
  });

  it('records the chosen style in every state with a panel', () => {
    expect(run(streamingWithTwo(), { type: 'style', styleId: null }).session!.styleId).toBeNull();
    const failed = run(streamingWithTwo(), { type: 'error', seq: 1 }).session!;
    expect(run(failed, { type: 'style', styleId: 's-2' }).session!.styleId).toBe('s-2');
  });
});

describe('E10 insert', () => {
  it('writes only the checked entries, with the chosen style, and ends the session', () => {
    const done = run(streamingWithTwo(), { type: 'done', seq: 1 }).session!;
    const step = run(done, { type: 'insert', target: { kind: 'here' }, refusal: null });
    expect(step.session).toBeNull();
    expect(step.effects).toEqual([
      { kind: 'write', target: { kind: 'here' }, extract: 'character', items: [item('Lin Xia')], styleId: 's-1' },
    ]);
  });

  it('queues the checked entries for another document', () => {
    const stopped = run(streamingWithTwo(), { type: 'stop' }).session!;
    const step = run(stopped, { type: 'insert', target: { kind: 'other', spaceId: 'sp-2' }, refusal: null });
    expect(step.effects).toEqual([
      { kind: 'write', target: { kind: 'other', spaceId: 'sp-2' }, extract: 'character', items: [item('Lin Xia')], styleId: 's-1' },
    ]);
  });

  it('when refused: says why and keeps the panel', () => {
    const done = run(streamingWithTwo(), { type: 'done', seq: 1 }).session!;
    const step = run(done, { type: 'insert', target: { kind: 'here' }, refusal: 'full' });
    expect(step).toEqual({ session: done, effects: [{ kind: 'toastRefused', refusal: 'full' }] });
  });

  it('with nothing checked, or while streaming: does nothing', () => {
    const done = run(streamingWithTwo(), { type: 'done', seq: 1 }, { type: 'toggle', index: 0 }).session!;
    expect(run(done, { type: 'insert', target: { kind: 'here' }, refusal: null })).toEqual({ session: done, effects: [] });
    const streaming = streamingWithTwo();
    expect(run(streaming, { type: 'insert', target: { kind: 'here' }, refusal: null })).toEqual({ session: streaming, effects: [] });
  });
});

describe('invariants', () => {
  it('a failure toast comes from the error branch alone', () => {
    const events: ExtractSessionEvent[] = [
      OPEN,
      { type: 'item', seq: 1, section: 0, item: item('A') },
      { type: 'stop' },
      { type: 'retry' },
      { type: 'done', seq: 2 },
      { type: 'toggle', index: 0 },
      { type: 'close' },
    ];
    let session: ExtractSession | null = null;
    for (const event of events) {
      const step = reduceExtractSession(session, event);
      expect(step.effects.some((e) => e.kind === 'toastFailure')).toBe(false);
      session = step.session;
    }
  });

  it('while streaming exactly one request is in flight, at the session seq', () => {
    let session: ExtractSession | null = null;
    let inFlight: number[] = [];
    const events: ExtractSessionEvent[] = [OPEN, { type: 'open', kind: 'scene', styleId: null }, { type: 'stop' }, { type: 'retry' }];
    for (const event of events) {
      const step = reduceExtractSession(session, event);
      for (const effect of step.effects) {
        if (effect.kind === 'request') inFlight.push(effect.seq);
        if (effect.kind === 'abort') inFlight = inFlight.filter((seq) => seq !== effect.seq);
      }
      session = step.session;
      if (session?.state === 'streaming') expect(inFlight).toEqual([session.seq]);
    }
  });
});
