// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Several scene commands made as one (inner#2488, acceptance 2 and 9): each
 * sees what the ones before it did, all of them are one undo step, and one
 * that does not hold leaves the document untouched.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import fc from 'fast-check';
import * as Y from 'yjs';
import { SCENE_FORMAT_VERSION, type SceneObject } from '@breatic/shared';

import * as docSize from '@web/data/yjs/doc-size';
import { applySceneCommands, createSceneHistory, readSceneDocument, type SceneCommand } from '@web/data/yjs/scene-document';
import { toast } from '@web/lib/toast';

const NAME = 'project-p1/3d-s1';
const ORIGIN = Symbol('test');
const LIMITS = { maxLights: 2 };
const docs: Y.Doc[] = [];

/** An id by its number. */
function id(n: number): string {
  return `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
}

/** A box. */
function box(n: number, over: Partial<SceneObject> = {}): SceneObject {
  return { id: id(n), name: `Box ${n}`, model: { kind: 'builtin', id: 'box' }, position: [0, 0.5, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1], locked: false, ...over };
}

/** A scene with nothing in it. */
function scene(): Y.Doc {
  const doc = new Y.Doc();
  docs.push(doc);
  doc.getMap('scene').set('formatVersion', SCENE_FORMAT_VERSION);
  doc.getMap('objects');
  return doc;
}

/** Make the commands as one. */
function make(doc: Y.Doc, ...commands: SceneCommand[]): ReturnType<typeof applySceneCommands> {
  return applySceneCommands(doc, commands.map((command) => () => [command]), ORIGIN, NAME, LIMITS);
}

afterEach(() => {
  for (const doc of docs.splice(0)) doc.destroy();
  vi.restoreAllMocks();
});

describe('applySceneCommands', () => {
  it('lets a command work on what one before it made, and hands each the scene as it then is', () => {
    const doc = scene();
    const seen: number[] = [];
    const made = applySceneCommands(doc, [
      (now) => { seen.push(now.objects.length); return [{ type: 'create', objects: [box(1)] }]; },
      (now) => { seen.push(now.objects.length); return [{ type: 'duplicate', copies: [{ sourceId: id(1), id: id(2) }] }, { type: 'patch', patches: [{ id: id(2), name: 'Other' }] }]; },
      (now) => { seen.push(now.objects.length); return [{ type: 'delete', ids: [id(1)] }]; },
    ], ORIGIN, NAME, LIMITS);
    expect(made).toEqual({ ok: true });
    expect(seen).toEqual([0, 1, 2]);
    expect(readSceneDocument(doc).objects.map((one) => one.name)).toEqual(['Other']);
  });

  it('is one step, which one undo takes back whole', () => {
    const doc = scene();
    const history = createSceneHistory(doc, ORIGIN);
    make(doc, { type: 'create', objects: [box(1), box(2)] }, { type: 'patch', patches: [{ id: id(1), name: 'Table' }] }, { type: 'environment', set: { ambientIntensity: 1 } });
    expect(history.undoStack).toHaveLength(1);
    history.undo();
    expect(readSceneDocument(doc)).toMatchObject({ objects: [], environment: { ambientIntensity: 2.7 } });
  });

  it.each([
    ['one that is locked', { type: 'patch', patches: [{ id: id(1), name: 'x' }] }, 'locked'],
    ['one that is not there', { type: 'delete', ids: [id(9)] }, 'missing'],
    ['a value that does not fit', { type: 'patch', patches: [{ id: id(3), scale: [0, 1, 1] }] }, 'invalid'],
    ['a light past the limit', { type: 'create', objects: [1, 2, 3].map((n) => box(10 + n, { model: { kind: 'light', type: 'point' }, number: n })) }, 'lightLimit'],
  ] as const)('writes nothing when one of them is about %s, and says which', (_what, command, reason) => {
    const doc = scene();
    make(doc, { type: 'create', objects: [box(1), box(3)] });
    make(doc, { type: 'lock', ids: [id(1)], locked: true });
    const before = Y.encodeStateAsUpdate(doc);
    expect(make(doc, { type: 'create', objects: [box(5)] }, command as unknown as SceneCommand)).toEqual({ ok: false, at: 1, reason });
    expect(Y.encodeStateAsUpdate(doc)).toEqual(before);
  });

  it('writes nothing in a Space with no room, and shows no toast, since its caller says so', () => {
    vi.spyOn(docSize, 'readDocSize').mockReturnValue({ phase: 'full', overCeiling: false } as ReturnType<typeof docSize.readDocSize>);
    const warn = vi.spyOn(toast, 'warning');
    const doc = scene();
    expect(make(doc, { type: 'create', objects: [box(1)] })).toEqual({ ok: false, reason: 'full' });
    expect(readSceneDocument(doc).objects).toEqual([]);
    expect(warn).not.toHaveBeenCalled();
  });

  it('comes to what the same commands made one by one come to, and undoes to where it began', () => {
    const command = fc.oneof(
      fc.record({ type: fc.constant('create' as const), objects: fc.integer({ min: 1, max: 6 }).map((n) => [box(n)]) }),
      fc.record({ type: fc.constant('delete' as const), ids: fc.integer({ min: 1, max: 6 }).map((n) => [id(n)]) }),
      fc.record({ type: fc.constant('patch' as const), patches: fc.tuple(fc.integer({ min: 1, max: 6 }), fc.integer({ min: -5, max: 5 })).map(([n, x]) => [{ id: id(n), position: [x, 0, 0] as [number, number, number] }]) }),
      fc.record({ type: fc.constant('look' as const), id: fc.integer({ min: 1, max: 6 }).map(id), part: fc.constant('0'), set: fc.constantFrom({ color: '#ff0000' }, { color: null }, { opacity: 0.5 }) }),
      fc.record({ type: fc.constant('environment' as const), set: fc.constantFrom({ ambientIntensity: 1 }, { ambientColor: '#112233' }) }),
    );
    fc.assert(fc.property(fc.array(command, { maxLength: 12 }), fc.array(command, { minLength: 1, maxLength: 12 }), (first, commands) => {
      const [together, apart] = [scene(), scene()];
      for (const one of first) for (const doc of [together, apart]) make(doc, one as SceneCommand);
      const before = readSceneDocument(together);
      const history = createSceneHistory(together, ORIGIN);
      const made = make(together, ...commands as SceneCommand[]);
      const failed = commands.findIndex((one) => !make(apart, one as SceneCommand).ok);
      expect(made.ok).toBe(failed === -1);
      if (made.ok) {
        const byId = (doc: Y.Doc): unknown => [...readSceneDocument(doc).objects].sort((a, b) => a.id.localeCompare(b.id));
        expect(byId(together)).toEqual(byId(apart));
        expect(readSceneDocument(together).environment).toEqual(readSceneDocument(apart).environment);
        while (history.undoStack.length > 0) history.undo();
      } else expect((made as { at: number }).at).toBe(failed);
      const sorted = (objects: readonly SceneObject[]): SceneObject[] => [...objects].sort((a, b) => a.id.localeCompare(b.id));
      expect(sorted(readSceneDocument(together).objects)).toEqual(sorted(before.objects));
      expect(readSceneDocument(together).environment).toEqual(before.environment);
    }), { numRuns: 200 });
  });
});
