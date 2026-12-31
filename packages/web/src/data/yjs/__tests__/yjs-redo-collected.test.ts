// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Undo and redo over content a peer deleted and the document then garbage-collected (inner#2321, yjs/yjs#809).
 *
 * yjs 13.6.33's `redoItem` follows the parent's `redone` ids into copies that may since have been collected: the top of a
 * deleted subtree stays an `Item` with `ContentDeleted`, its children become `GC` structs, and the code after reads
 * fields neither has. `patches/yjs@13.6.33.patch` applies the two checks of yjs/yjs#818 to the parent chain, so the item
 * is skipped the way a remote conflict already is. Each case below threw before the patch, at the place its title names.
 *
 * The patch also keeps a peer's value a conflict once an undo brought it back (inner#2487): yjs passes over it for having
 * been restored, and the undo after that writes an older value over it. And an undo of words that came back joined with a
 * peer's words behind them no longer takes those along. Words that came back in more than one piece are taken back
 * whole, and whole they come back with what they lay in, where they were. And a value of one's own that was taken back
 * is no conflict for the value before it.
 */

import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';

/**
 * Two replicas whose first one tracks its own edits; one random run of nested-list edits, undos, redos and peer deletes.
 *
 * The generator is the one that found these crashes, kept as it was so each seed replays the same run.
 * @param seed - The run's seed.
 * @throws {Error} Whatever an undo or redo throws.
 */
function replayNestedListRun(seed: number): void {
  let state = seed;
  const random = (): number => { state = (state * 1103515245 + 12345) & 0x7fffffff; return state / 0x7fffffff; };
  const pick = (n: number): number => Math.floor(random() * n);
  const a = new Y.Doc();
  const b = new Y.Doc();
  const sync = (): void => {
    Y.applyUpdate(b, Y.encodeStateAsUpdate(a, Y.encodeStateVector(b)), 'remote');
    Y.applyUpdate(a, Y.encodeStateAsUpdate(b, Y.encodeStateVector(a)), 'remote');
  };
  const undoManager = new Y.UndoManager([a.getArray('arr'), a.getMap('m')], { trackedOrigins: new Set(['local']), captureTimeout: 0 });
  for (let step = 0; step < 40; step += 1) {
    const op = pick(11);
    const map = a.getMap<unknown>('m');
    const key = `k${pick(2)}`;
    const list = map.get(key);
    const entry = (): Y.Map<number> => { const node = new Y.Map<number>(); node.set('v', step); return node; };
    if (op === 0) a.transact(() => { const fresh = new Y.Array<Y.Map<number>>(); fresh.insert(0, [entry()]); map.set(key, fresh); }, 'local');
    else if (op <= 2 && list instanceof Y.Array) a.transact(() => { list.insert(pick(list.length + 1), [entry()]); }, 'local');
    else if (op === 3 && list instanceof Y.Array && list.length > 0) a.transact(() => { list.delete(pick(list.length), 1); }, 'local');
    else if (op === 4 && list instanceof Y.Array && list.length > 0) {
      const node: unknown = list.get(pick(list.length));
      if (node instanceof Y.Map) a.transact(() => { node.set('v', step); }, 'local');
    } else if (op === 5) a.transact(() => { map.delete(key); }, 'local');
    else if (op === 6 || op === 7) undoManager.undo();
    else if (op === 8) undoManager.redo();
    else if (op === 9) {
      sync();
      const peerMap = b.getMap<unknown>('m');
      const peerList = peerMap.get(key);
      if (random() < 0.5 && peerList instanceof Y.Array && peerList.length > 0) peerList.delete(pick(peerList.length), 1);
      else peerMap.delete(key);
      sync();
    } else sync();
  }
  sync();
}

describe('undo over collected redone copies (inner#2321)', () => {
  it.each([
    [925, 'the parent chain reached a collected struct'],
    [6570, 'the restored item was given a collected parent'],
    [4982, 'a list neighbour was traced inside a collected parent'],
    [1584, 'a map key was traced inside a collected parent'],
  ])('replays run %i without throwing; before the patch %s', (seed) => {
    expect(() => { replayNestedListRun(seed); }).not.toThrow();
  });

  it('skips a restored map a peer deleted and collected, and undoes the rest (yjs/yjs#818)', () => {
    const doc = new Y.Doc();
    doc.clientID = 1;
    const nodes = doc.getMap<Y.Map<string>>('nodes');
    doc.transact(() => {
      for (const id of ['n1', 'n2']) {
        const node = new Y.Map<string>();
        node.set('name', 'a');
        nodes.set(id, node);
      }
    });
    const undoManager = new Y.UndoManager([nodes], { trackedOrigins: new Set(['local']), captureTimeout: 0 });
    doc.transact(() => nodes.get('n1')?.set('name', 'b'), 'local');
    doc.transact(() => nodes.delete('n1'), 'local');
    undoManager.undo();
    doc.transact(() => nodes.get('n1')?.set('name', 'c'), 'local');
    undoManager.undo();
    doc.transact(() => nodes.get('n2')?.set('name', 'x'), 'local');
    const peer = new Y.Doc();
    peer.clientID = 2;
    Y.applyUpdate(peer, Y.encodeStateAsUpdate(doc));
    peer.getMap('nodes').delete('n1');
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(peer, Y.encodeStateVector(doc)), 'remote');

    expect(undoManager.undo()).not.toBeNull();
    expect(undoManager.undo()).toBeNull();
    expect(nodes.toJSON()).toEqual({ n2: { name: 'a' } });
  });
});

describe('undo of words with a peer\'s behind them (inner#2487)', () => {
  it('leaves the peer\'s where both came back together from an earlier undo', () => {
    const doc = new Y.Doc();
    const body = doc.getArray<Y.Text>('body');
    const manager = new Y.UndoManager(body, { trackedOrigins: new Set(['local']), captureTimeout: 0 });
    body.insert(0, [new Y.Text()]);
    doc.transact(() => { body.get(0).insert(0, 'mine'); }, 'local');
    const peer = new Y.Doc();
    Y.applyUpdate(peer, Y.encodeStateAsUpdate(doc));
    peer.getArray<Y.Text>('body').get(0).insert(4, ' theirs');
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(peer), 'remote');
    doc.transact(() => { body.delete(0); }, 'local');
    manager.undo();
    expect(body.get(0).toString()).toBe('mine theirs');
    manager.undo();
    expect(body.get(0).toString()).toBe(' theirs');
  });
});

describe('undo of words that came back once already (inner#2487)', () => {
  /**
   * A body of one text, whose changes are a step each.
   * @returns The body, its undo history, and what makes a step.
   */
  const written = (): { body: Y.Array<Y.Text>; manager: Y.UndoManager; step: (write: () => void) => void } => {
    const doc = new Y.Doc();
    const body = doc.getArray<Y.Text>('body');
    body.insert(0, [new Y.Text()]);
    return { body, manager: new Y.UndoManager(body, { trackedOrigins: new Set(['local']), captureTimeout: 0 }), step: (write) => { doc.transact(write, 'local'); } };
  };

  /**
   * A body as a page that opens the document reads it.
   * @param body - The body.
   * @returns Its texts.
   */
  const reloaded = (body: Y.Array<Y.Text>): string => {
    const doc = new Y.Doc();
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(body.doc!));
    return doc.getArray<Y.Text>('body').toArray().map((text) => text.toString()).join('/');
  };

  it('takes all of them back where something was written between them since', () => {
    const { body, manager, step } = written();
    step(() => { body.get(0).insert(0, 'quick fox'); });
    step(() => { body.get(0).delete(0, 9); });
    manager.undo();
    step(() => { body.get(0).insert(6, 'red '); });
    manager.undo();
    expect(body.get(0).toString()).toBe('quick fox');
    manager.undo();
    expect(body.get(0).toString()).toBe('');
  });

  it('brings all of them back with the text they lay in', () => {
    const { body, manager, step } = written();
    step(() => { body.get(0).insert(0, 'quick fox'); });
    step(() => { body.get(0).insert(0, 'The '); });
    step(() => { body.get(0).delete(4, 6); });
    manager.undo();
    step(() => { body.delete(0); });
    manager.undo();
    expect(body.get(0).toString()).toBe('The quick fox');
  });

  it('brings back whole what was typed ahead of words that came back', () => {
    const { body, manager, step } = written();
    step(() => { body.get(0).insert(0, 'fox'); });
    step(() => { body.get(0).insert(0, 'The '); });
    step(() => { body.get(0).delete(4, 3); });
    manager.undo();
    step(() => { body.delete(0); });
    manager.undo();
    expect(body.get(0).toString()).toBe('The fox');
  });

  it('puts them where they were, for a peer and after a reload too', () => {
    const { body, manager, step } = written();
    step(() => { body.get(0).insert(0, 'quick fox'); });
    step(() => { body.get(0).delete(5, 4); });
    manager.undo();
    step(() => { body.get(0).insert(6, 'red '); });
    step(() => { body.delete(0); });
    manager.undo();
    expect(body.get(0).toString()).toBe('quick red fox');
    expect(reloaded(body)).toBe('quick red fox');
  });

  it.each([
    ['took the end of the words before them', 18, ''],
    ['put another word in place of the one before them', 16, 'cat'],
  ])('puts them where they go had their block never gone, once a peer %s', (_, from, instead) => {
    const after = (times: number): string => {
      const doc = new Y.Doc();
      const blocks = doc.getArray<Y.Text>('blocks');
      const manager = new Y.UndoManager(blocks, { trackedOrigins: new Set(['local']), captureTimeout: 0 });
      blocks.push([new Y.Text('The quick brown fox jumps')]);
      doc.transact(() => { blocks.get(0).delete(19, 6); }, 'local');
      const goAndComeBack = (): void => {
        doc.transact(() => { blocks.delete(0); }, 'local');
        manager.undo();
      };
      if (times > 0) goAndComeBack();
      doc.transact(() => {
        blocks.get(0).delete(from, 19 - from);
        blocks.get(0).insert(from, instead);
      }, 'peer');
      if (times > 1) goAndComeBack();
      manager.undo();
      return blocks.get(0).toString();
    };
    expect(after(0)).toMatch(/^The quick brown .*jumps/);
    expect([after(1), after(2)]).toEqual([after(0), after(0)]);
  });

  it.each([1, 2])('takes only its own words back, where a peer put another in place of one, once their block went and came back %i times', (times) => {
    const { body, manager, step } = written();
    step(() => { body.get(0).insert(0, 'The '); });
    step(() => { body.get(0).insert(4, 'quick brown'); });
    for (let time = 0; time < times; time += 1) {
      step(() => { body.delete(0); });
      manager.undo();
      if (time > 0) continue;
      body.doc!.transact(() => {
        body.get(0).delete(10, 5);
        body.get(0).insert(10, 'elephant');
      }, 'peer');
    }
    expect(body.get(0).toString()).toBe('The quick elephant');
    manager.undo();
    expect(body.get(0).toString()).toBe('The elephant');
  });

  it('goes through every state one user left, both ways, whatever they did', () => {
    const at = fc.nat(30);
    const op = fc.oneof(
      fc.record({ op: fc.constant('insert' as const), at, length: fc.integer({ min: 1, max: 8 }) }),
      fc.record({ op: fc.constant('delete' as const), at, length: fc.integer({ min: 1, max: 8 }) }),
      fc.record({ op: fc.constantFrom('undo' as const, 'undo' as const, 'redo' as const, 'drop' as const), at, length: at }),
    );
    fc.assert(fc.property(fc.array(op, { maxLength: 20 }), (ops) => {
      const { body, manager, step } = written();
      const now = (): string => body.toArray().map((text) => text.toString()).join('/');
      let states = [now()];
      let reached = 0;
      for (const { op: kind, at: where, length } of ops) {
        const text = body.length > 0 ? body.get(0) : undefined;
        if (kind === 'undo' || kind === 'redo') {
          const to = reached + (kind === 'undo' ? -1 : 1);
          if (states[to] === undefined) continue;
          manager[kind]();
          reached = to;
          expect(now()).toBe(states[to]);
          expect(reloaded(body)).toBe(states[to]);
          continue;
        }
        if (!text || (kind === 'delete' && text.length === 0)) continue;
        const from = where % (kind === 'delete' ? text.length : text.length + 1);
        step(() => { if (kind === 'insert') text.insert(from, 'abcdefgh'.slice(0, length)); else if (kind === 'delete') text.delete(from, Math.min(length, text.length - from)); else body.delete(0); });
        states = [...states.slice(0, reached += 1), now()];
      }
    }), { numRuns: 3000 });
  });
});

describe('undo over values of one\'s own (inner#2487)', () => {
  /**
   * A field in an entry, whose changes are a step each.
   * @returns The entries, their undo history, and what makes a step.
   */
  const kept = (): { entries: Y.Map<Y.Map<number>>; manager: Y.UndoManager; step: (write: () => void) => void } => {
    const doc = new Y.Doc();
    const entries = doc.getMap<Y.Map<number>>('entries');
    entries.set('a', new Y.Map<number>());
    return { entries, manager: new Y.UndoManager(entries, { trackedOrigins: new Set(['local']), captureTimeout: 0 }), step: (write) => { doc.transact(write, 'local'); } };
  };

  it('brings a value back past those that were set and taken back after it', () => {
    const { entries, manager, step } = kept();
    const field = entries.get('a')!;
    entries.doc!.transact(() => { field.set('x', 1); });
    step(() => { field.delete('x'); });
    for (const value of [2, 3]) {
      step(() => { field.set('x', value); });
      manager.undo();
    }
    manager.undo();
    expect(field.get('x')).toBe(1);
  });

  it('goes through every state one user left, both ways, whatever they did', () => {
    fc.assert(fc.property(fc.array(fc.constantFrom('set', 'set', 'unset', 'drop', 'make', 'undo', 'undo', 'undo', 'redo', 'redo'), { maxLength: 20 }), (ops) => {
      const { entries, manager, step } = kept();
      const now = (): string => JSON.stringify(entries.toJSON());
      let states = [now()];
      let reached = 0;
      ops.forEach((op, at) => {
        if (op === 'undo' || op === 'redo') {
          const to = reached + (op === 'undo' ? -1 : 1);
          if (states[to] === undefined) return;
          manager[op]();
          reached = to;
          expect(now()).toBe(states[to]);
          return;
        }
        const entry = entries.get('a');
        if (op === 'make' ? entry !== undefined : entry === undefined || (op === 'unset' && !entry.has('x'))) return;
        step(() => {
          if (op === 'set') entry!.set('x', at);
          else if (op === 'unset') entry!.delete('x');
          else if (op === 'drop') entries.delete('a');
          else entries.set('a', new Y.Map<number>([['x', at]]));
        });
        states = [...states.slice(0, reached += 1), now()];
      });
    }), { numRuns: 3000 });
  });
});

describe('undo over a peer\'s value (inner#2487)', () => {
  it('never changes a field that holds one, however it came back', () => {
    fc.assert(fc.property(fc.array(fc.constantFrom('own', 'own', 'unset', 'peer', 'undo', 'undo', 'redo'), { maxLength: 16 }), (steps) => {
      const doc = new Y.Doc();
      const map = doc.getMap<string>('m');
      map.set('name', 'first');
      const peer = new Y.Doc();
      const sync = (): void => {
        Y.applyUpdate(peer, Y.encodeStateAsUpdate(doc, Y.encodeStateVector(peer)), 'remote');
        Y.applyUpdate(doc, Y.encodeStateAsUpdate(peer, Y.encodeStateVector(doc)), 'remote');
      };
      sync();
      const manager = new Y.UndoManager(map, { trackedOrigins: new Set(['local']), captureTimeout: 0 });
      steps.forEach((step, at) => {
        const before = map.get('name');
        if (step === 'own') doc.transact(() => { map.set('name', `own ${at}`); }, 'local');
        else if (step === 'unset') doc.transact(() => { map.delete('name'); }, 'local');
        else if (step === 'peer') peer.getMap('m').set('name', `peer ${at}`);
        else manager[step]();
        sync();
        if (step === 'undo' && before?.startsWith('peer')) expect(map.get('name')).toBe(before);
        expect(peer.getMap('m').get('name')).toBe(map.get('name'));
      });
    }), { numRuns: 2000 });
  });

  it('never changes a field of a thing that went and came back since', () => {
    fc.assert(fc.property(fc.array(fc.constantFrom('own', 'unset', 'peer', 'gone', 'undo', 'undo', 'redo'), { maxLength: 16 }), (steps) => {
      const doc = new Y.Doc();
      const nodes = doc.getMap<Y.Map<string>>('nodes');
      nodes.set('n', new Y.Map<string>([['group', 'first']]));
      const peer = new Y.Doc();
      const sync = (): void => {
        Y.applyUpdate(peer, Y.encodeStateAsUpdate(doc, Y.encodeStateVector(peer)), 'remote');
        Y.applyUpdate(doc, Y.encodeStateAsUpdate(peer, Y.encodeStateVector(doc)), 'remote');
      };
      sync();
      const manager = new Y.UndoManager(nodes, { trackedOrigins: new Set(['local']), captureTimeout: 0 });
      const group = (): string | undefined => nodes.get('n')?.get('group');
      steps.forEach((step, at) => {
        const before = group();
        const was = nodes.has('n');
        if (step === 'undo' || step === 'redo') manager[step]();
        else if (step === 'peer') peer.getMap<Y.Map<string>>('nodes').get('n')?.set('group', `peer ${at}`);
        else doc.transact(() => {
          if (step === 'gone') nodes.delete('n');
          else if (step === 'unset') nodes.get('n')?.delete('group');
          else nodes.get('n')?.set('group', `own ${at}`);
        }, 'local');
        sync();
        if (step === 'undo' && was && nodes.has('n') && before?.startsWith('peer')) expect(group()).toBe(before);
      });
    }), { numRuns: 2000 });
  });
});
