// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * What a message tells the Agent about the user's Spaces once it carries no
 * Space content (inner#2258): the project's Spaces with the current one
 * first, the current Space by id, and on a canvas the selected nodes by id,
 * name and type, a selected group with its members.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { chatMessageSchema, newId, SCENE_FORMAT_VERSION } from '@breatic/shared';

import type { ProjectSpace } from '@web/data/yjs/project-meta';
import type { SpaceContextLimits } from '@web/pages/project/chat/space-context';

const synced = vi.hoisted(() => new Set<string>());

vi.mock('@web/data/yjs/collab-socket', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  readDocFacts: (name: string) => ({ hasEverSynced: synced.has(name), authFailure: null }),
}));

const { applySceneCommand } = await import('@web/data/yjs/scene-document');
const { getSceneSession } = await import('@web/data/yjs/scene-session');
const { addNode } = await import('@web/data/yjs/canvas-space');
const { canvasGraphs } = await import('@web/stores/canvas-graph');
const { _resetForTests, docName, getDoc } = await import('@web/data/yjs/manager');
const { clipSpaceContext, readSpaceContext } = await import('@web/pages/project/chat/space-context');

const PID = 'p1';
const canvas: ProjectSpace = { id: 'c1', name: 'Cast', type: 'canvas', createdAt: 1 };
const doc: ProjectSpace = { id: 'd1', name: 'Storyboard', type: 'document', createdAt: 2 };
const timeline: ProjectSpace = { id: 't1', name: 'Edit', type: 'timeline', createdAt: 3 };
const scene: ProjectSpace = { id: 's1', name: 'Cafe', type: '3d', createdAt: 0 };
const spaces = [canvas, doc, timeline];

/** The limits a message is cut to, wide enough for every case here. */
const LIMITS: SpaceContextLimits = { spaceListMaxItems: 200, selectedNodesMaxItems: 100 };

/**
 * What one message carries about the Spaces, read with the current Space and cut to the limits.
 * @param activeSpace - The Space whose tab is active.
 * @param limits - What this case changes about the limits.
 * @returns The Space fields of the message.
 */
function sent(activeSpace: ProjectSpace | undefined, limits: Partial<SpaceContextLimits> = {}): Record<string, unknown> {
  const read = readSpaceContext({ projectId: PID, activeSpace, spaces });
  return clipSpaceContext(read, { ...LIMITS, ...limits });
}

/** Mark the canvas open and synced in this tab. */
function openCanvas(): void {
  const name = docName.canvasSpace(PID, canvas.id);
  getDoc(name);
  synced.add(name);
}

/**
 * Put a node on the open canvas.
 * @param id - Its id.
 * @param type - Its type.
 * @param name - Its name.
 * @param parentId - Its group, if any.
 */
function put(id: string, type: string, name: string, parentId?: string): void {
  addNode(PID, canvas.id, {
    id,
    type,
    position: { x: 0, y: 0 },
    ...(parentId ? { parentId } : {}),
    data: { name, createdAt: 1, createdBy: 'u1', locked: false, attachments: [], prompt: 'a long prompt the message must not carry' },
  } as never);
}

/**
 * Mark nodes selected on the canvas, as the canvas does when the user selects them.
 * @param ids - The selected nodes.
 */
function select(ids: readonly string[]): void {
  canvasGraphs.of(canvas.id).getState().setFlowNodes(() =>
    ids.map((id) => ({ id, position: { x: 0, y: 0 }, data: {}, selected: true })),
  );
}

beforeEach(() => {
  _resetForTests();
  synced.clear();
  canvasGraphs.of(canvas.id).getState().setFlowNodes(() => []);
});

describe('what is selected in a 3D Space (inner#2488)', () => {
  it('goes with the message by id and name, cut to the limit, and nothing goes while none is', () => {
    const name = docName.threeDSpace(PID, scene.id);
    const content = getDoc(name);
    content.getMap('scene').set('formatVersion', SCENE_FORMAT_VERSION);
    expect(sent(scene)).not.toHaveProperty('selected_objects');
    const ids = [newId(), newId()];
    for (const [index, id] of ids.entries()) {
      const added = applySceneCommand(content, { type: 'create', objects: [{ id, name: `Chair ${index}`, position: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1], model: { kind: 'builtin', id: 'box' }, locked: false }] }, Symbol('test'), true, name, { maxLights: 1 });
      if (!added.ok) throw new Error(added.reason);
    }
    const session = getSceneSession(content, name);
    expect(sent(scene)).not.toHaveProperty('selected_objects');
    for (const id of ids) session.select(id, true);
    expect(sent(scene)).toMatchObject({ current_space_id: 's1', selected_objects: ids.map((id, index) => ({ id, name: `Chair ${index}` })), selected_objects_total: 2 });
    expect(sent(scene, { selectedNodesMaxItems: 1 })).toMatchObject({ selected_objects: [{ id: ids[0] }], selected_objects_total: 2 });
    expect(chatMessageSchema.safeParse({ id: newId(), conversation_id: newId(), project_id: newId(), message: 'red', ...sent(scene) }).success).toBe(true);
  });
});

describe('the Space list a message carries', () => {
  it('puts the current Space first and the others newest first, and names it by id with no content', () => {
    const got = sent(canvas);

    expect(got.spaces).toEqual([
      { id: 'c1', name: 'Cast', kind: 'canvas' },
      { id: 't1', name: 'Edit', kind: 'timeline' },
      { id: 'd1', name: 'Storyboard', kind: 'document' },
    ]);
    expect(got.spaces_total).toBe(3);
    expect(got.current_space_id).toBe('c1');
    expect(got).not.toHaveProperty('current_space');
  });

  it('keeps the current Space on the list when the list is cut, however old it is', () => {
    const got = sent(canvas, { spaceListMaxItems: 2 });

    expect(got.spaces).toEqual([
      { id: 'c1', name: 'Cast', kind: 'canvas' },
      { id: 't1', name: 'Edit', kind: 'timeline' },
    ]);
    expect(got.spaces_total).toBe(3);
  });

  it('names a current Space whose content cannot be read, the same way', () => {
    const got = sent(timeline);

    expect(got.current_space_id).toBe('t1');
    expect(got).not.toHaveProperty('current_space');
  });
});

describe('the nodes selected on the current canvas', () => {
  it('go by id, name and type only', () => {
    openCanvas();
    put('n1', 'text', 'Hero');
    put('n2', 'image', 'Gate');
    put('n3', 'text', 'Unselected');
    select(['n1', 'n2']);

    const got = sent(canvas);

    expect(got.selected_nodes).toEqual(
      expect.arrayContaining([
        { id: 'n1', name: 'Hero', type: 'text' },
        { id: 'n2', name: 'Gate', type: 'image' },
      ]),
    );
    expect(got.selected_nodes).toHaveLength(2);
    expect(JSON.stringify(got)).not.toContain('a long prompt');
  });

  it('bring a selected group with its members', () => {
    openCanvas();
    put('g', 'group', 'Group');
    put('a', 'text', 'Inside', 'g');
    put('b', 'text', 'Outside');
    select(['g']);

    const ids = ((sent(canvas).selected_nodes ?? []) as Array<{ id: string }>).map((n) => n.id).sort();

    expect(ids).toEqual(['a', 'g']);
  });

  it('are cut to the configured number', () => {
    openCanvas();
    put('n1', 'text', 'One');
    put('n2', 'text', 'Two');
    put('n3', 'text', 'Three');
    select(['n1', 'n2', 'n3']);

    expect(sent(canvas, { selectedNodesMaxItems: 2 }).selected_nodes).toHaveLength(2);
  });

  it('are not sent when the current Space is a document, and the message is one the server takes', () => {
    openCanvas();
    put('n1', 'text', 'Hero');
    select(['n1']);

    const got = sent(doc);

    expect(got.current_space_id).toBe('d1');
    expect(got).not.toHaveProperty('selected_nodes');
    expect(
      chatMessageSchema.safeParse({
        id: '33333333-3333-4333-8333-333333333333',
        message: 'hi',
        project_id: '11111111-1111-4111-8111-111111111111',
        conversation_id: '22222222-2222-4222-8222-222222222222',
        ...got,
      }).success,
    ).toBe(true);
  });
});
