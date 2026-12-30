// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/** Saving what the panorama viewer shows as pictures on the canvas (inner#1696, design section 7). */

import { t, type CanvasNodeFields } from '@breatic/shared';
import type * as Y from 'yjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ upload: vi.fn(), warning: vi.fn(), success: vi.fn(), error: vi.fn(), built: vi.fn() }));
vi.mock('@web/spaces/canvas/upload-into-node', () => ({ startUploadIntoNode: h.upload }));
vi.mock('@web/lib/toast', () => ({ toast: { warning: h.warning, success: h.success, error: h.error } }));

import { _resetCanvasUndoCacheForTests, addNode, getCanvasUndoManager, removeNode, setNodeLocked } from '@web/data/yjs/canvas-space';
import { _resetForTests, docName, getDoc } from '@web/data/yjs/manager';
import { NODE_STEP } from '@web/spaces/canvas/drop-layout';
import { savePanoramaViews } from '@web/spaces/canvas/panorama/save-panorama-views';

const PID = 'p-vr';
const SID = 's-vr';
const doc = (): Y.Doc => getDoc(docName.canvasSpace(PID, SID));
const picture = (): Promise<Blob> => Promise.resolve(new Blob(['png'], { type: 'image/png' }));
/** Save `count` pictures of the room. */
const save = (count: number, pictures = Array.from({ length: count }, picture), canEdit = (): boolean => true): Promise<void> =>
  savePanoramaViews({ projectId: PID, spaceId: SID, nodeId: 'room', userId: 'u1', canEdit, onBuilt: h.built }, pictures);
/** Every node but the room, its type, name, size and position. */
const made = (): Array<{ id: string; type: unknown; name: unknown; size: unknown[]; position: { x: number; y: number } }> =>
  [...doc().getMap<Y.Map<unknown>>('nodesMap').entries()].filter(([id]) => id !== 'room').map(([id, node]) => {
    const data = node.get('data') as Y.Map<unknown>;
    return { id, type: node.get('type'), name: data.get('name'), size: [data.get('mediaWidth'), data.get('mediaHeight')], position: node.get('position') as { x: number; y: number } };
  });

beforeEach(() => {
  _resetForTests();
  _resetCanvasUndoCacheForTests();
  vi.clearAllMocks();
  addNode(PID, SID, {
    id: 'room', type: 'image', position: { x: 100, y: 200 },
    data: { name: 'Room', createdAt: 1, createdBy: 'u1', locked: false, attachments: [], content: 'https://a.test/room.png' },
  } as unknown as CanvasNodeFields);
});

describe('saving the current view', () => {
  it('puts one picture right of the panorama, wired from it, in no group, and uploads it', async () => {
    await save(1);

    const [node, ...rest] = made();
    expect(rest).toEqual([]);
    expect(node).toMatchObject({ type: 'image', name: 'VIEW-Room', size: [1920, 1080], position: { x: 100 + NODE_STEP.x, y: 200 } });
    expect([...doc().getMap<Y.Map<unknown>>('edgesMap').values()].map((edge) => [edge.get('source'), edge.get('target')])).toEqual([['room', node.id]]);
    expect(h.upload).toHaveBeenCalledExactlyOnceWith({ projectId: PID, spaceId: SID, nodeId: node.id }, expect.any(File), { modality: 'image' });
    const file = h.upload.mock.calls[0][1] as File;
    expect([file.name, file.type]).toEqual(['view-1.png', 'image/png']);
    expect(h.success).toHaveBeenCalledExactlyOnceWith('View added to the canvas');
    expect(h.built).toHaveBeenCalledExactlyOnceWith([{ id: node.id, position: node.position, width: 288, height: 166.375 }], undefined);
  });

  it('puts the next one further right', async () => {
    await save(1);
    await save(1);

    const xs = made().map((node) => node.position.x).sort((a, b) => a - b);
    expect(xs[1]).toBeGreaterThan(xs[0]);
  });
});

describe('saving all around', () => {
  it('puts four pictures in one group, two by two, and takes them back with one undo', async () => {
    await save(4);

    const tiles = made().filter((node) => node.type === 'image');
    expect(tiles.map((node) => node.name)).toEqual([1, 2, 3, 4].map((n) => `VIEW-${n}-Room`));
    expect(new Set(tiles.map((node) => node.position.x)).size).toBe(2);
    expect(new Set(tiles.map((node) => node.position.y)).size).toBe(2);
    expect(made().filter((node) => node.type === 'group').map((node) => node.name)).toEqual(['VIEW-Room']);
    expect(h.upload).toHaveBeenCalledTimes(4);
    expect(h.success).toHaveBeenCalledExactlyOnceWith('4 views added to the canvas');
    const group = made().find((node) => node.type === 'group');
    expect(h.built).toHaveBeenCalledExactlyOnceWith(expect.any(Array), expect.objectContaining({ id: group?.id, position: group?.position }));

    getCanvasUndoManager(doc(), docName.canvasSpace(PID, SID)).undo();
    expect(made()).toEqual([]);
  });

  it('writes nothing when one of the pictures cannot be made, and says so', async () => {
    await save(4, [picture(), picture(), Promise.reject(new Error('no picture')), picture()]);

    expect(made()).toEqual([]);
    expect(h.upload).not.toHaveBeenCalled();
    expect(h.error).toHaveBeenCalledOnce();
  });
});

describe('what stops a save', () => {
  it('says the picture is gone when its node was deleted', async () => {
    removeNode(PID, SID, 'room');
    await save(1);
    expect(made()).toEqual([]);
    expect(h.warning).toHaveBeenCalledOnce();
    expect(h.built).not.toHaveBeenCalled();
  });

  it('writes nothing once the person may no longer edit, and says so', async () => {
    await save(1, [picture()], () => false);
    expect(made()).toEqual([]);
    expect(h.success).not.toHaveBeenCalled();
    expect(h.warning).toHaveBeenCalledExactlyOnceWith(t('project.editRightLost'));
  });

  it('says a locked node is locked', async () => {
    setNodeLocked(PID, SID, 'room', true);
    await save(1);
    expect(made()).toEqual([]);
    expect(h.success).not.toHaveBeenCalled();
    expect(h.warning).toHaveBeenCalledOnce();
  });
});
