// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * What a local Agent reads and changes in a 3D Space (inner#2488, acceptance
 * 1, 2, 4, 5, 6, 7, 9 and 10), through the tools its program calls.
 */

import { readFileSync } from 'node:fs';

import { QueryClient } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fc from 'fast-check';
import WebGL from 'three/addons/capabilities/WebGL.js';
import * as Y from 'yjs';
import { newId, SCENE_FORMAT_VERSION, SPACE_TASKS_KEY, SPACE_TASKS_VERSION, type SceneObject } from '@breatic/shared';

vi.mock('@web/data/yjs/collab-socket', async (importOriginal) => {
  const actual = (await import('@web/data/yjs/__tests__/helpers/fake-collab')).withFakeCollab(await importOriginal<typeof import('@web/data/yjs/collab-socket')>());
  const { getDoc } = await import('@web/data/yjs/manager');
  return { ...actual, readDocConnection: (name: string) => ({ document: getDoc(name), provider: null, writeAccess: 'granted', hasEverSynced: true }) };
});

// jsdom never decodes the format probe images.
vi.mock('@web/spaces/three-d/model-texture-format', () => ({ detectTextureFormatSupport: async () => ({ webp: true, avif: true }) }));

const { drawScene, runModelScript, prepareSceneModel, runMediaUpload, uploadMedia } = vi.hoisted(() => ({ drawScene: vi.fn(), runModelScript: vi.fn(), prepareSceneModel: vi.fn(), runMediaUpload: vi.fn(), uploadMedia: vi.fn() }));
vi.mock('@web/pages/agent-host/model-script', () => ({ runModelScript }));
vi.mock('@web/spaces/three-d/model-import-preparation', () => ({ prepareSceneModel }));
vi.mock('@web/data/upload/media-upload', async (importOriginal) => ({ ...(await importOriginal<object>()), runMediaUpload, uploadMedia }));
vi.mock('@web/pages/agent-host/scene-view', () => ({ drawScene }));

import { canvasApi } from '@web/data/api/canvas';
import { ApiException } from '@web/data/api/types';
import * as sceneApi from '@web/data/api/scene';
import { fakeCollab } from '@web/data/yjs/__tests__/helpers/fake-collab';
import { docName, getDoc, _resetForTests } from '@web/data/yjs/manager';
import { applySceneCommand, createSceneHistory, readSceneDocument, type SceneCommand } from '@web/data/yjs/scene-document';
import * as spaceWrite from '@web/data/yjs/space-write';
import { assetsApi } from '@web/data/api/assets';
import { UploadFailedError, type MediaUploadDeps } from '@web/data/upload/media-upload';
import type { PageToolDeps } from '@web/pages/agent-host/page-tool';
import { callAgentTool } from '@web/pages/agent-host/page-tools';
import { ToolRefusal, type SpaceHold } from '@web/pages/agent-host/space-hold';
import { IMPORT_LIMITS } from '@web/spaces/three-d/__tests__/scene-import-fixtures';
import { ModelImportError } from '@web/spaces/three-d/model-import-errors';
import * as pictureSizes from '@web/spaces/three-d/look-picture-size';

const PID = 'p1';
const SCENE = '33333333-3333-4333-8333-333333333333';
const CANVAS = '11111111-1111-4111-8111-111111111111';
const NAME = docName.threeDSpace(PID, SCENE);
const PEER = Symbol('peer');
const CHAIR = { url: 'https://cdn.example/chair.glb', mimeType: 'model/gltf-binary' as const, sizeBytes: 2048 };
const CONTROLS = {
  import: { ...IMPORT_LIMITS, maxTextureBytes: 1_000_000, maxPictureHeaderBytes: 1000 },
  director: { maxLights: 2 },
  capture: { longEdgePx: 2048 },
  modelScriptTimeoutMs: 5000,
};

const openScene = vi.fn();
const hold: SpaceHold = {
  open: async (name, writes) => {
    openScene(name, writes);
    return { name, doc: getDoc(name), provider: fakeCollab.providerFor(name) as never };
  },
  saved: async () => undefined,
  release: () => undefined,
};

/** An Agent that has done nothing yet. */
function agent(over: Partial<PageToolDeps> = {}): PageToolDeps {
  return {
    conversationId: newId(), runId: 'r1', userId: 'u-9', projectId: PID, hold, url: 'ws://collab', limits: { spaceReadMaxChars: 100_000, spaceReadTimeoutMs: 1000 },
    queryClient: new QueryClient({ defaultOptions: { queries: { retry: false } } }),
    api: { callTool: vi.fn() }, host: { fillFileInput: vi.fn() }, ...over,
  };
}

/** Call a tool as the program does. */
function call(deps: PageToolDeps, name: string, input: object): ReturnType<typeof callAgentTool> {
  return callAgentTool(deps, name, { space_id: SCENE, ...input }, new AbortController().signal);
}

/** Change the scene. */
function edit(deps: PageToolDeps, ...changes: object[]): ReturnType<typeof callAgentTool> {
  return call(deps, 'edit_scene', { changes });
}

/** Take back the Agent's last step. */
function undo(deps: PageToolDeps): ReturnType<typeof callAgentTool> {
  return callAgentTool(deps, 'undo_last_step', {}, new AbortController().signal);
}

/** The scene's objects by name. */
function byName(): Record<string, SceneObject> {
  return Object.fromEntries(readSceneDocument(getDoc(NAME)).objects.map((one) => [one.name, one]));
}

/** Do something in the scene as another member does. */
function peer(command: SceneCommand): void {
  const done = applySceneCommand(getDoc(NAME), command, PEER, true, NAME, { maxLights: 9 });
  if (!done.ok) throw new Error(done.reason);
}

/** Open the Project with its two Spaces, the scene empty. */
function openProject(): void {
  const spaces = getDoc(docName.projectMeta(PID)).getMap<Y.Map<unknown>>('spaces');
  for (const [id, type, name] of [[SCENE, '3d', 'Cafe'], [CANVAS, 'canvas', 'Board']] as const) spaces.set(id, new Y.Map(Object.entries({ id, type, name })));
  getDoc(NAME).getMap('scene').set('formatVersion', SCENE_FORMAT_VERSION);
}

beforeEach(() => {
  openProject();
  vi.spyOn(sceneApi, 'getSceneControls').mockResolvedValue(CONTROLS as never);
  vi.spyOn(sceneApi, 'listSpaceTasks').mockResolvedValue({ serverNow: '', tasks: [
    { id: 't1', label: 'Chair', status: 'done', kind: 'generation', modelFile: CHAIR },
    { id: 't2', label: 'Lamp', status: 'running', kind: 'import', modelFile: null },
  ] } as never);
  vi.spyOn(canvasApi, 'paste').mockImplementation(async ({ urls }) => ({ map: Object.fromEntries(urls.filter((url) => url.startsWith('https://cdn.example/')).map((url) => [url, url])), media: {} }));
});

afterEach(() => {
  _resetForTests();
  fakeCollab.reset();
  vi.restoreAllMocks();
  openScene.mockReset();
});

describe('edit_scene', () => {
  it('builds a scene in one call, a later change naming what an earlier one added', async () => {
    const answer = await edit(agent(),
      { do: 'add', what: 'box', as: 'table', name: 'Table', position: [0, 0.4, 0], scale: [2, 0.8, 1] },
      { do: 'add', what: 'figure', name: 'Waiter', position: [1, 0, 0], rotation: [0, 90, 0] },
      { do: 'add', what: 'model', model: CHAIR.url, scale: 2 },
      { do: 'duplicate', id: 'table', as: 'second' },
      { do: 'set', id: 'second', name: 'Small table', position: [3, 0.4, 0], scale: 0.5 },
      { do: 'ambient', color: '#FFEEDD', intensity: 1 },
    );
    expect(answer.error).toBeUndefined();
    const made = byName();
    expect(Object.keys(made).sort()).toEqual(['Chair', 'Small table', 'Table', 'Waiter']);
    expect(made.Table).toMatchObject({ model: { kind: 'builtin', id: 'box' }, position: [0, 0.4, 0], scale: [2, 0.8, 1] });
    expect(made.Waiter!.rotation[1]).toBeCloseTo(Math.SQRT1_2);
    expect(made.Chair).toMatchObject({ model: { kind: 'asset', ...CHAIR }, position: [0, 0, 0], scale: [2, 2, 2] });
    expect(made['Small table']).toMatchObject({ position: [3, 0.4, 0], scale: [0.5, 0.5, 0.5] });
    expect(readSceneDocument(getDoc(NAME)).environment).toEqual({ ambientColor: '#ffeedd', ambientIntensity: 1 });
    expect(answer.text).toContain(`"table":"${made.Table!.id}"`);
    expect(answer.text).toContain(made.Waiter!.id);
    expect(answer.shown).toEqual({ landed: { spaceId: SCENE } });
  });

  it('adds each kind of thing as what it was asked for', async () => {
    const kinds = ['box', 'figure', 'camera', 'directional_light', 'point_light', 'spot_light'];
    for (const what of kinds) {
      await edit(agent(), { do: 'add', what, name: 'It' });
      expect((JSON.parse((await call(agent(), 'read_scene', {})).text) as { objects: object[] }).objects).toMatchObject([{ what }]);
      await edit(agent(), { do: 'delete', ids: [byName().It!.id] });
    }
  });

  it('says how bright a light goes', async () => {
    expect(await edit(agent(), { do: 'add', what: 'directional_light', intensity: 21 })).toMatchObject({ error: true, text: expect.stringContaining('goes up to 20') as string });
  });

  it('sets cameras and lights, aiming them at a point', async () => {
    await edit(agent(),
      { do: 'add', what: 'camera', as: 'cam', position: [0, 1, 5], lookAt: [0, 1, 0], focalLength: 50, frame: '9:16' },
      { do: 'add', what: 'spot_light', name: 'Key', position: [0, 4, 0], lookAt: [0, 0, 4], intensity: 80, angle: 40, color: '#ffcc00', castShadow: false },
      { do: 'set', id: 'cam', name: 'Front', position: [5, 1, 0], lookAt: [0, 1, 0] },
    );
    const { Front, Key } = byName();
    expect(Front).toMatchObject({ model: { kind: 'camera' }, number: 1, focalLength: 50, frame: '9:16', position: [5, 1, 0] });
    // A camera faces -Z at rest; looking along -X is a quarter turn about Y.
    expect(Front!.rotation.map((value) => Math.round(value * 1000) / 1000)).toEqual([0, 0.707, 0, 0.707]);
    expect(Key).toMatchObject({ model: { kind: 'light', type: 'spot' }, number: 1, intensity: 80, angle: 40, color: '#ffcc00', castShadow: false });
  });

  it('poses a figure by a preset and single joints in degrees, as it is read back', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(readFileSync('src/spaces/three-d/viewport/assets/figure.glb'))));
    await edit(agent(),
      { do: 'add', what: 'figure', as: 'f', name: 'F' },
      { do: 'pose', id: 'f', preset: 'sit', joints: { 'h:head': [0, 30, 0] } },
    );
    const { id, pose } = byName().F!;
    expect(pose?.['h:leftUpperLeg']).toEqual(expect.any(Array));
    expect(pose?.['h:head']?.[1]).toBeCloseTo(Math.sin(Math.PI / 12));
    const { objects: [read] } = JSON.parse((await call(agent(), 'read_scene', { object_ids: [id] })).text) as { objects: { pose: object; joints: string[]; box: { max: number[] } }[] };
    expect(read!.pose).toMatchObject({ 'h:head': [0, 30, 0] });
    expect(read!.joints).toContain('h:leftHand');
    expect(read!.box.max[1]).toBeLessThan(1.5);
    expect(await edit(agent(), { do: 'pose', id, joints: { tail: [0, 0, 0] } })).toMatchObject({ error: true, text: expect.stringContaining('h:leftHand') as string });
    await edit(agent(), { do: 'pose', id, reset: true });
    expect(byName().F!.pose).toBeUndefined();
  });

  it('changes how a part looks and puts back what the model has', async () => {
    vi.spyOn(pictureSizes, 'pageLookPictureSizes').mockReturnValue({ size: async () => ({ width: 10, height: 10, type: 'png' }) } as never);
    await edit(agent(),
      { do: 'add', what: 'box', as: 'b', name: 'B' },
      { do: 'look', id: 'b', part: '0', color: '#ff0000', roughness: 0.2, map: 'https://cdn.example/wood.png' },
    );
    expect(byName().B!.look).toEqual({ 0: { color: '#ff0000', roughness: 0.2, map: 'https://cdn.example/wood.png' } });
    expect(canvasApi.paste).toHaveBeenCalledWith({ project_id: PID, urls: ['https://cdn.example/wood.png'], pairs: [], history: [] });
    await edit(agent(), { do: 'look', id: byName().B!.id, part: '0', color: null, map: null });
    expect(byName().B!.look).toEqual({ 0: { roughness: 0.2 } });
    await edit(agent(), { do: 'reset_look', id: byName().B!.id });
    expect(byName().B!.look).toBeUndefined();
  });

  it.each([
    ['a part the model does not have', { do: 'look', id: 'b', part: '7', color: '#ff0000' }, 'no part 7'],
    ['a picture that is not in Breatic', { do: 'look', id: 'b', part: '0', map: 'https://elsewhere.example/a.png' }, 'upload_file'],
    ['a pose on something without joints', { do: 'pose', id: 'b', preset: 'sit' }, 'no joints'],
    ['a model that is not among this Space\'s', { do: 'add', what: 'model', model: 'https://cdn.example/other.glb' }, 'import_model'],
    ['an object that is not there', { do: 'delete', ids: ['nobody'] }, 'nobody'],
    ['a value its kind does not have', { do: 'set', id: 'b', focalLength: 50 }, 'camera'],
    ['aiming what has no aim', { do: 'set', id: 'b', lookAt: [0, 0, 0] }, 'lookAt'],
    ['a name given twice', { do: 'add', what: 'box', as: 'b' }, '"b"'],
  ])('changes nothing for %s, and says which change and why', async (_what, change, why) => {
    const before = Y.encodeStateAsUpdate(getDoc(NAME));
    const answer = await edit(agent(), { do: 'add', what: 'box', as: 'b' }, change);
    expect(answer).toEqual({ text: expect.stringContaining('Nothing was changed: change 2') as string, error: true });
    expect(answer.text).toContain(why);
    expect(Y.encodeStateAsUpdate(getDoc(NAME))).toEqual(before);
  });

  it('refuses a picture over the object\'s texture budget', async () => {
    vi.spyOn(pictureSizes, 'pageLookPictureSizes').mockReturnValue({ size: async () => ({ width: 4000, height: 4000, type: 'png' }) } as never);
    const answer = await edit(agent(), { do: 'add', what: 'box', as: 'b' }, { do: 'look', id: 'b', part: '0', map: 'https://cdn.example/huge.png' });
    expect(answer).toMatchObject({ error: true, text: expect.stringContaining('too large') as string });
    expect(byName()).toEqual({});
  });

  it('leaves a locked object alone, and takes no more lights than the scene holds', async () => {
    await edit(agent(), { do: 'add', what: 'box', name: 'B' });
    const { id } = byName().B!;
    peer({ type: 'lock', ids: [id], locked: true });
    expect(await edit(agent(), { do: 'set', id, name: 'C' })).toMatchObject({ error: true, text: expect.stringContaining('locked') as string });
    const light = { do: 'add', what: 'point_light' };
    expect(await edit(agent(), light, light, light)).toMatchObject({ error: true, text: expect.stringContaining('2 lights') as string });
  });

  it('is refused on a Space that is not 3D, naming the ones that are, and where the user may only view', async () => {
    expect(await call(agent(), 'edit_scene', { space_id: CANVAS, changes: [{ do: 'add', what: 'box' }] })).toEqual({ text: expect.stringContaining(SCENE) as string, error: true });
    const viewer = agent({ hold: { ...hold, open: async (name, writes = true) => {
      if (writes) throw new ToolRefusal('The user may only view this Project now, so nothing in it can be changed.');
      return hold.open(name, writes);
    } } });
    expect(await edit(viewer, { do: 'add', what: 'box' })).toEqual({ text: expect.stringContaining('only view') as string, error: true });
    expect((await call(viewer, 'read_scene', {})).error).toBeUndefined();
  });
});

describe('read_scene', () => {
  it('gives every object, the light around them and the models at hand', async () => {
    await edit(agent(),
      { do: 'add', what: 'figure', name: 'Waiter', rotation: [0, 30, 0] },
      { do: 'add', what: 'spot_light', name: 'Key', position: [0, 3, 0], lookAt: [0, 0, 0], angle: 20 },
    );
    const { Waiter } = byName();
    peer({ type: 'lock', ids: [Waiter!.id], locked: true });
    const read = JSON.parse((await call(agent(), 'read_scene', {})).text) as { objects: object[] };
    expect(read).toMatchObject({
      objects: [
        { id: Waiter!.id, name: 'Waiter', what: 'figure', position: [0, 0, 0], rotation: [0, 30, 0], scale: [1, 1, 1], locked: true },
        { name: 'Key', what: 'spot_light', angle: 20, castShadow: true },
      ],
      ambient: { color: '#ffffff', intensity: 2.7 },
      models: [{ name: 'Chair', state: 'done', model: CHAIR.url }, { name: 'Lamp', state: 'running' }],
    });
    expect(read.objects[1]).not.toHaveProperty('scale');
  });

  it('gives the scale and the size of something very small, which a model made in millimetres is', async () => {
    await edit(agent(), { do: 'add', what: 'box', name: 'B', scale: [0.0004, 0.00123456, 1234.5678] });
    const read = JSON.parse((await call(agent(), 'read_scene', { object_ids: [byName().B!.id] })).text) as { objects: object[] };
    expect(read.objects[0]).toMatchObject({ scale: [0.0004, 0.001235, 1235], box: { max: [0.0002, 0.001235, 617.3] } });
  });

  it('gives an object asked for by id its size where it stands and its parts', async () => {
    await edit(agent(), { do: 'add', what: 'box', name: 'B', position: [1, 1, 0], scale: [2, 2, 2] }, { do: 'add', what: 'box', name: 'Other' });
    const { id } = byName().B!;
    const read = JSON.parse((await call(agent(), 'read_scene', { object_ids: [id] })).text) as object;
    expect(read).toMatchObject({ objects: [{ id, box: { min: [0, 1, -1], max: [2, 3, 1] }, parts: [{ part: '0' }], joints: [] }] });
    expect((read as { objects: object[] }).objects).toHaveLength(1);
    expect(await call(agent(), 'read_scene', { object_ids: ['gone'] })).toMatchObject({ error: true, text: expect.stringContaining('gone') as string });
  });

  it('keeps every object of a scene too long to give whole, by name', async () => {
    await edit(agent(), ...Array.from({ length: 20 }, (_, n) => ({ do: 'add', what: 'box', name: `Box ${n}` })));
    const { text } = await call(agent({ limits: { spaceReadMaxChars: 2000, spaceReadTimeoutMs: 1000 } }), 'read_scene', {});
    const read = JSON.parse(text) as { objects: object[]; note: string };
    expect(read.objects).toHaveLength(20);
    expect(read.objects[0]).toEqual({ id: expect.any(String) as string, name: 'Box 0', what: 'box' });
    expect(read.note).toContain('object_ids');
  });
});

describe('view_scene', () => {
  const png = (text: string): Blob => new Blob([text], { type: 'image/png' });

  it('shows the whole scene, saying what could not be drawn', async () => {
    drawScene.mockResolvedValue({ pictures: [png('hi')], missing: ['"A" is not drawn: 404'] });
    await edit(agent(), { do: 'add', what: 'box', name: 'A' });
    openScene.mockReset();
    const answer = await call(agent(), 'view_scene', {});
    expect(answer).toMatchObject({ png: 'aGk=', text: expect.stringContaining('"A" is not drawn: 404') as string });
    expect(answer.error).toBeUndefined();
    expect(drawScene).toHaveBeenCalledWith(expect.objectContaining({ objects: [expect.objectContaining({ name: 'A' })] }), null, [1024], CONTROLS, expect.any(AbortSignal));
    expect(openScene).toHaveBeenCalledWith(NAME, false);
  });

  it('looks through a camera or from a point, and keeps the picture for the canvas when asked', async () => {
    drawScene.mockResolvedValue({ pictures: [png('hi'), png('large')], missing: [] });
    uploadMedia.mockReset().mockResolvedValue({ fileUrl: 'https://cdn.example/shot.png' });
    await edit(agent(), { do: 'add', what: 'camera', name: 'Front' }, { do: 'add', what: 'box', name: 'B' });
    const { Front, B } = byName();
    openScene.mockReset();
    const kept = await call(agent(), 'view_scene', { camera_id: Front!.id, keep: true });
    expect(kept.text).toContain('https://cdn.example/shot.png');
    expect(kept.png).toBe('aGk=');
    expect(drawScene).toHaveBeenLastCalledWith(expect.anything(), { camera: expect.objectContaining({ id: Front!.id }) }, [1024, 2048], CONTROLS, expect.any(AbortSignal));
    expect(uploadMedia).toHaveBeenCalledWith(expect.objectContaining({ type: 'image/png', size: 5 }), { projectId: PID, spaceId: SCENE, derived: true }, undefined, expect.any(AbortSignal));
    expect(openScene).toHaveBeenCalledWith(NAME, true);
    await call(agent(), 'view_scene', { position: [0, 1, 5], target: [0, 1, 0] });
    expect(drawScene).toHaveBeenLastCalledWith(expect.anything(), { view: { position: [0, 1, 5], target: [0, 1, 0] } }, [1024], CONTROLS, expect.any(AbortSignal));
    expect(await call(agent(), 'view_scene', { camera_id: B!.id })).toMatchObject({ error: true, text: expect.stringContaining(Front!.id) as string });
    expect(await call(agent(), 'view_scene', { position: [0, 1, 5] })).toMatchObject({ error: true });
  });

  it('says why a picture to keep was not kept, and stops keeping it when the run is stopped', async () => {
    drawScene.mockResolvedValue({ pictures: [png('hi'), png('large')], missing: [] });
    uploadMedia.mockReset().mockRejectedValueOnce(new UploadFailedError('upload', 'The storage is full.'));
    expect(await call(agent(), 'view_scene', { keep: true })).toEqual({ error: true, text: 'The storage is full.' });
    const stop = new AbortController();
    uploadMedia.mockResolvedValueOnce({ fileUrl: 'https://cdn.example/shot.png' });
    await callAgentTool(agent(), 'view_scene', { space_id: SCENE, keep: true }, stop.signal);
    expect(uploadMedia.mock.lastCall?.[3]).toBe(stop.signal);
  });

  it('tells a computer that cannot draw 3D apart from a failure worth another try', async () => {
    const fault = new Error('Error creating WebGL context.');
    drawScene.mockRejectedValue(fault);
    const able = vi.spyOn(WebGL, 'isWebGL2Available').mockReturnValue(false);
    expect(await call(agent(), 'view_scene', {})).toEqual({ error: true, text: expect.stringContaining('cannot draw 3D') as string });
    able.mockReturnValue(true);
    await expect(call(agent(), 'view_scene', {})).rejects.toBe(fault);
  });
});

describe('import_model', () => {
  /** An Agent whose folder holds one file. */
  const holding = (file: File): PageToolDeps => agent({ host: { fillFileInput: vi.fn(async (_run: string, path: string, field: string) => {
    if (path !== file.name) return false;
    Object.defineProperty(document.getElementById(field), 'files', { value: [file] });
    return true;
  }) } });
  const dispose = vi.fn();

  beforeEach(() => {
    dispose.mockReset();
    prepareSceneModel.mockReset().mockImplementation(async ([{ file }]: { file: File }[]) => ({ file, entry: file.name, bounds: { center: [0, 0.5, 0], min: [-0.25, 0, -0.25] }, warnings: [], dispose }));
    vi.spyOn(assetsApi, 'requestUploadTicket').mockResolvedValue({ taskId: 't1' } as never);
    runMediaUpload.mockReset().mockImplementation(async (_file: File, _where: unknown, sinks: MediaUploadDeps, signal: AbortSignal) => {
      await sinks.requestTicket({} as never, signal);
      // The server finishes the file by itself: the call ends before the row holds the model.
      sinks.onRegistering?.();
    });
    runModelScript.mockReset();
  });

  it('brings a model file in, answering the address edit_scene adds it by and how large it is', async () => {
    const file = new File(['glb'], 'chair.glb');
    const answer = await call(holding(file), 'import_model', { path: 'chair.glb', name: 'Chair' });
    expect(JSON.parse(answer.text)).toEqual({ model: CHAIR.url, name: 'Chair', box: { min: [-0.25, 0, -0.25], max: [0.25, 1, 0.25] } });
    expect(answer.shown).toEqual({ landed: { spaceId: SCENE, file: 'Chair' } });
    expect(runMediaUpload).toHaveBeenCalledWith(file, { projectId: PID, purpose: 'scene_model', spaceId: SCENE, label: 'Chair' }, expect.anything(), expect.any(AbortSignal));
    expect(openScene).toHaveBeenCalledWith(NAME, true);
    expect(dispose).toHaveBeenCalledTimes(1);
    expect(document.querySelector('input')).toBeNull();
  });

  it('tells a computer that cannot draw 3D apart from a failure worth another try', async () => {
    const fault = new Error('Error creating WebGL context.');
    prepareSceneModel.mockRejectedValue(fault);
    const able = vi.spyOn(WebGL, 'isWebGL2Available').mockReturnValue(false);
    const importing = (): ReturnType<typeof callAgentTool> => call(holding(new File(['glb'], 'chair.glb')), 'import_model', { path: 'chair.glb' });
    expect(await importing()).toEqual({ error: true, text: expect.stringContaining('cannot draw 3D') as string });
    able.mockReturnValue(true);
    await expect(importing()).rejects.toBe(fault);
  });

  it('waits until the Space\'s list has the model, or says why it will not', async () => {
    const row = { id: 't1', label: 'Chair', startedByUserId: 'u-9', startedAt: '', deadlineAt: null, assetId: null, modelFile: null };
    for (const [ending, answer] of [
      [{ status: 'done', modelFile: CHAIR }, { text: expect.stringContaining(CHAIR.url) as string }],
      [{ status: 'failed', errorMessage: 'over_cap' }, { error: true, text: expect.stringMatching(/^chair\.glb is not in the Space: ./) as string }],
    ] as const) {
      const list = vi.spyOn(sceneApi, 'listSpaceTasks').mockResolvedValue({ serverNow: '', tasks: [{ ...row, status: 'running' }] });
      const reads = list.mock.calls.length;
      const answered = call(holding(new File(['glb'], 'chair.glb')), 'import_model', { path: 'chair.glb' });
      await vi.waitFor(() => expect(list.mock.calls.length).toBe(reads + 1));
      list.mockResolvedValue({ serverNow: '', tasks: [{ ...row, ...ending }] });
      getDoc(NAME).getMap(SPACE_TASKS_KEY).set(SPACE_TASKS_VERSION, newId());
      expect(await answered).toMatchObject(answer);
    }
  });

  it('stops waiting for the list when the run is stopped', async () => {
    const list = vi.spyOn(sceneApi, 'listSpaceTasks').mockResolvedValue({ serverNow: '', tasks: [{ id: 't1', status: 'running' } as never] });
    const reads = list.mock.calls.length;
    const stop = new AbortController();
    const answered = callAgentTool(holding(new File(['glb'], 'chair.glb')), 'import_model', { space_id: SCENE, path: 'chair.glb' }, stop.signal);
    await vi.waitFor(() => expect(list.mock.calls.length).toBe(reads + 1));
    stop.abort(new Error('stopped'));
    await expect(answered).rejects.toThrow('stopped');
  });

  it('runs a script for the model it makes, named after the script unless told a name', async () => {
    runModelScript.mockResolvedValue(new Uint8Array([1, 2]).buffer);
    const answer = await call(holding(new File(['export default 1'], 'lamp.js')), 'import_model', { path: 'lamp.js' });
    expect(runModelScript).toHaveBeenCalledWith('export default 1', 5000, expect.any(AbortSignal));
    expect(JSON.parse(answer.text)).toMatchObject({ name: 'lamp' });
    expect(runMediaUpload.mock.calls[0]?.[0]).toMatchObject({ name: 'lamp.glb', size: 2 });
  });

  it('says what is wrong with the code, the model or the upload, and brings nothing in', async () => {
    runModelScript.mockRejectedValueOnce(new ToolRefusal('ReferenceError: wood is not defined'));
    expect(await call(holding(new File([''], 'a.js')), 'import_model', { path: 'a.js' })).toEqual({ error: true, text: expect.stringContaining('wood is not defined') as string });
    prepareSceneModel.mockRejectedValueOnce(new ModelImportError('budget', 'Model exceeds its configured file count', { detail: 'x.bin', budget: { limit: 'files', allowed: 3, actual: 9 } }));
    const tooMany = await call(holding(new File([''], 'a.zip')), 'import_model', { path: 'a.zip' });
    expect(tooMany.error).toBe(true);
    for (const word of ['file count', 'x.bin', '3', '9']) expect(tooMany.text).toContain(word);
    expect(await call(holding(new File([''], 'a.fbx')), 'import_model', { path: 'a.fbx' })).toEqual({ error: true, text: expect.stringContaining('.glb') as string });
    expect(await call(holding(new File([''], 'a.glb')), 'import_model', { path: '../b.glb' })).toMatchObject({ error: true });
    expect(runMediaUpload).not.toHaveBeenCalled();
    runMediaUpload.mockImplementationOnce(async (_file: File, _where: unknown, sinks: MediaUploadDeps) => {
      sinks.onFailure({ reason: 'transfer', taskId: 't9' });
    });
    const failed = vi.spyOn(sceneApi, 'reportSpaceTaskFailure').mockResolvedValue(undefined);
    expect(await call(holding(new File([''], 'a.glb')), 'import_model', { path: 'a.glb' })).toMatchObject({ error: true });
    // Its row would wait for its budget otherwise, telling every member it is still coming.
    expect(failed).toHaveBeenCalledWith(PID, SCENE, 't9');
  });

  it('ends its row when the run is stopped while the server is opening the upload', async () => {
    const stop = new AbortController();
    const failed = vi.spyOn(sceneApi, 'reportSpaceTaskFailure').mockResolvedValue(undefined);
    // The server has opened the row by the time its answer is on the way.
    vi.spyOn(assetsApi, 'requestUploadTicket').mockImplementation(async (_params, signal) => {
      stop.abort(new Error('stopped'));
      signal?.throwIfAborted();
      return { taskId: 't7' } as never;
    });
    runMediaUpload.mockImplementationOnce(async (_file: File, _where: unknown, sinks: MediaUploadDeps, signal: AbortSignal) => {
      await sinks.requestTicket({} as never, signal).catch(() => undefined);
      signal.throwIfAborted();
    });
    await expect(callAgentTool(holding(new File(['glb'], 'a.glb')), 'import_model', { space_id: SCENE, path: 'a.glb' }, stop.signal)).rejects.toThrow('stopped');
    expect(failed).toHaveBeenCalledWith(PID, SCENE, 't7');
  });

  it('takes one model of a file that holds several, naming the ones there are', async () => {
    const info = { entries: ['a/chair.gltf', 'b/lamp.glb'], paths: [], missing: [] };
    prepareSceneModel.mockRejectedValueOnce(new ModelImportError('entry', 'Choose a model entry', { detail: '', info }));
    const several = await call(holding(new File([''], 'set.zip')), 'import_model', { path: 'set.zip' });
    expect(several.error).toBe(true);
    for (const word of ['entry', ...info.entries]) expect(several.text).toContain(word);
    const box = { center: [0, 0.0002, 0], min: [-0.00015, 0, -0.00012] };
    prepareSceneModel.mockResolvedValueOnce({ file: new File([''], 'set.zip'), entry: 'b/lamp.glb', entries: info.entries, bounds: box, dispose: vi.fn() });
    const answer = await call(holding(new File([''], 'set.zip')), 'import_model', { path: 'set.zip', entry: 'b/lamp.glb' });
    expect(prepareSceneModel.mock.lastCall?.[1]).toBe('b/lamp.glb');
    expect(JSON.parse(answer.text)).toMatchObject({ name: 'lamp', box: { min: [-0.00015, 0, -0.00012], max: [0.00015, 0.0004, 0.00012] } });
  });

  it('works on no model for a Space that has no room for one', async () => {
    vi.spyOn(spaceWrite, 'checkAdd').mockReturnValue({ ok: false, reason: 'full' } as never);
    expect(await call(holding(new File([''], 'a.js')), 'import_model', { path: 'a.js' })).toEqual({ error: true, text: expect.stringContaining('no room') as string });
    expect(runModelScript).not.toHaveBeenCalled();
    expect(runMediaUpload).not.toHaveBeenCalled();
  });
});

describe('propose_scene_generation', () => {
  const proposal = { placed: true, proposalId: newId(), mode: 't23d', model: 'maker', prompt: 'a lamp', params: { quality: 'low' }, images: [], credits: 12, rationale: 'A lamp.' };

  /** An Agent whose proposal the server passes. */
  const passed = (over: object = {}): PageToolDeps => agent({ api: { callTool: vi.fn().mockResolvedValue({ output: 'It is generating.', proposal: { ...proposal, ...over } }) } });

  it('starts the generation in the Space it names, at the estimate', async () => {
    const submit = vi.spyOn(sceneApi, 'submitSceneGeneration').mockResolvedValue({ task_id: 'k', row_id: 't3', status: 'pending' });
    const answer = await call(passed(), 'propose_scene_generation', { mode: 't23d' });
    expect(submit).toHaveBeenCalledWith(PID, SCENE, { mode: 't23d', model: 'maker', params: { quality: 'low' }, origin: 'agent', prompt: 'a lamp' }, expect.any(String));
    expect(answer).toEqual({ text: 'It is generating.', shown: { landed: { spaceId: SCENE, generating: [{ index: 0, estimate: { credits: 12, bound: 'exact' } }] } } });
    await call(passed({ mode: 'i23d', prompt: null, images: [{ assetId: 'a1', url: 'https://cdn.example/a.png' }] }), 'propose_scene_generation', { mode: 'i23d' });
    expect(submit.mock.lastCall?.[2]).toEqual({ mode: 'i23d', model: 'maker', params: { quality: 'low' }, origin: 'agent', image_asset_ids: ['a1'] });
  });

  it('shows no cost for one on the Studio payer\'s own key', async () => {
    vi.spyOn(sceneApi, 'submitSceneGeneration').mockResolvedValue({ task_id: 'k', row_id: 't3', status: 'pending' });
    expect((await call(passed({ onPayerKey: true }), 'propose_scene_generation', { mode: 't23d' })).shown).toEqual({ landed: { spaceId: SCENE, generating: [] } });
  });

  it('says why it is not generating, and generates in no Space that is not 3D', async () => {
    const submit = vi.spyOn(sceneApi, 'submitSceneGeneration').mockRejectedValue(new ApiException({ status: 402, message: 'No credits left.' }));
    const refused = await call(passed(), 'propose_scene_generation', {});
    expect(refused).toEqual({ error: true, text: expect.stringMatching(/^It is not generating: ./) as string });
    submit.mockClear();
    expect(await call(passed(), 'propose_scene_generation', { space_id: CANVAS })).toMatchObject({ error: true });
    expect(submit).not.toHaveBeenCalled();
  });
});

describe('undo_last_step in a 3D Space', () => {
  it('takes back one call whole, and no other member\'s or Agent\'s change', async () => {
    const [one, other] = [agent(), agent()];
    await edit(one, { do: 'add', what: 'box', as: 'a', name: 'A' }, { do: 'add', what: 'box', name: 'B' }, { do: 'ambient', intensity: 5 });
    await edit(other, { do: 'add', what: 'box', name: 'C' });
    // Where it stands is the other member's to choose, and it goes all the same.
    peer({ type: 'patch', patches: [{ id: byName().A!.id, position: [9, 9, 9], scale: [2, 2, 2] }] });
    expect(await undo(one)).toMatchObject({ shown: { landed: { spaceId: SCENE } } });
    expect(Object.keys(byName())).toEqual(['C']);
    expect(readSceneDocument(getDoc(NAME)).environment.ambientIntensity).toBe(2.7);
  });

  it.each<[string,(id: string) => SceneCommand]>([
    ['renamed', (id) => ({ type: 'patch', patches: [{ id, name: 'Mine' }] })],
    ['posed', (id) => ({ type: 'pose', id, set: { 'h:head': [1, 0, 0, 0] }, replace: false })],
    ['recoloured', (id) => ({ type: 'look', id, part: '0', set: { color: '#112233' } })],
    ['locked', (id) => ({ type: 'lock', ids: [id], locked: true })],
  ])('leaves an object of its own that somebody has %s since, and says which', async (_what, command) => {
    const one = agent();
    await edit(one, { do: 'add', what: 'figure', name: 'A' });
    const { id } = byName().A!;
    peer(command(id));
    expect(await undo(one)).toEqual({ text: expect.stringContaining(id) as string, error: true });
    expect(readSceneDocument(getDoc(NAME)).objects).toHaveLength(1);
  });

  it.each<[string, object,(id: string) => SceneCommand]>([
    ['moved', { do: 'set', position: [1, 0, 0] }, (id) => ({ type: 'patch', patches: [{ id, position: [2, 0, 0] }] })],
    ['recoloured', { do: 'look', part: '0', color: '#ff0000' }, (id) => ({ type: 'look', id, part: '0', set: { color: '#00ff00' } })],
  ])('leaves a change of its own to what somebody has %s since', async (_what, change, command) => {
    const one = agent();
    await edit(agent(), { do: 'add', what: 'box', name: 'A' });
    const { id } = byName().A!;
    await edit(one, { ...change, id });
    peer(command(id));
    const before = readSceneDocument(getDoc(NAME)).objects;
    expect((await undo(one)).error).toBe(true);
    expect(readSceneDocument(getDoc(NAME)).objects).toEqual(before);
  });

  it('moves and recolours nothing somebody has locked since, and says which', async () => {
    for (const change of [{ do: 'set', position: [1, 0, 0] }, { do: 'look', part: '0', color: '#ff0000' }]) {
      const one = agent();
      const name = newId();
      await edit(agent(), { do: 'add', what: 'box', name });
      const { id } = byName()[name]!;
      await edit(one, { ...change, id });
      peer({ type: 'lock', ids: [id], locked: true });
      const before = readSceneDocument(getDoc(NAME)).objects;
      expect(await undo(one)).toEqual({ text: expect.stringContaining(id) as string, error: true });
      expect(readSceneDocument(getDoc(NAME)).objects).toEqual(before);
    }
  });

  it('takes back what somebody locked and unlocked again', async () => {
    const one = agent();
    await edit(one, { do: 'add', what: 'box', name: 'A' });
    const { id } = byName().A!;
    await edit(one, { do: 'set', id, position: [1, 0, 0] });
    const member = memberPage();
    for (const locked of [true, false]) member.write({ type: 'lock', ids: [id], locked });
    expect((await undo(one)).error).toBeUndefined();
    expect(byName().A).toMatchObject({ position: [0, 0, 0] });
    expect((await undo(one)).error).toBeUndefined();
    expect(byName()).toEqual({});
  });

  /** The scene as another member's page has it, with an undo history of its own. */
  function memberPage(): { write: (command: SceneCommand) => void; undo: () => void } {
    const [here, there] = [getDoc(NAME), new Y.Doc()];
    Y.applyUpdate(there, Y.encodeStateAsUpdate(here));
    there.on('update', (update: Uint8Array, origin: unknown) => { if (origin !== here) Y.applyUpdate(here, update, there); });
    here.on('update', (update: Uint8Array, origin: unknown) => { if (origin !== there) Y.applyUpdate(there, update, here); });
    const history = createSceneHistory(there, PEER);
    return {
      write: (command) => { expect(applySceneCommand(there, command, PEER, true, NAME, { maxLights: 9 }).ok).toBe(true); history.stopCapturing(); },
      undo: () => { history.undo(); },
    };
  }

  it.each<[string, object[]]>([
    ['added', [{ do: 'add', what: 'box', name: 'A' }, { do: 'add', what: 'box', name: 'B' }]],
    ['moved', [{ do: 'set', position: [5, 0, 0] }, { do: 'set', position: [5, 0, 0] }]],
  ])('takes back no part of what it %s once somebody removed one and brought it back, which undoing cannot reach', async (_what, changes) => {
    const one = agent();
    if ('position' in changes[0]!) {
      await edit(agent(), { do: 'add', what: 'box', name: 'A' }, { do: 'add', what: 'box', name: 'B' });
      const { A, B } = byName();
      await edit(one, { ...changes[0], id: A!.id }, { ...changes[1], id: B!.id });
    } else await edit(one, ...changes);
    const { id } = byName().A!;
    const member = memberPage();
    member.write({ type: 'delete', ids: [id] });
    member.undo();
    const before = byName();
    expect(Object.keys(before).sort()).toEqual(['A', 'B']);
    expect(await undo(one)).toEqual({ text: expect.stringContaining(id) as string, error: true });
    expect(byName()).toEqual(before);
  });

  it('keeps a step that a lock stands in the way of, for once it is unlocked', async () => {
    const one = agent();
    await edit(one, { do: 'add', what: 'box', name: 'A' }, { do: 'add', what: 'box', name: 'B' });
    const { id } = byName().A!;
    await edit(one, { do: 'set', id, position: [5, 0, 0] });
    peer({ type: 'lock', ids: [id], locked: true });
    expect(await undo(one)).toEqual({ text: expect.stringMatching(/locked/u) as string, error: true });
    peer({ type: 'lock', ids: [id], locked: false });
    expect((await undo(one)).error).toBeUndefined();
    expect(byName()).toMatchObject({ A: { position: [0, 0, 0] }, B: {} });
  });

  it('takes back none of a look where somebody set one and cleared it since, which undoing cannot reach', async () => {
    const one = agent();
    await edit(agent(), { do: 'add', what: 'box', name: 'A' }, { do: 'add', what: 'box', name: 'B' });
    const both = [byName().A!.id, byName().B!.id];
    await edit(agent(), ...both.map((id) => ({ do: 'look', id, part: '0', color: '#123456' })));
    await edit(one, ...both.map((id) => ({ do: 'look', id, part: '0', color: null })));
    const member = memberPage();
    for (const color of ['#ff0000', null]) member.write({ type: 'look', id: both[0]!, part: '0', set: { color } });
    const before = byName();
    expect(await undo(one)).toEqual({ text: expect.stringContaining(both[0]!) as string, error: true });
    expect(byName()).toEqual(before);
  });

  it('leaves a step that took a colour away and set it again, once somebody cleared it', async () => {
    const one = agent();
    await edit(agent(), { do: 'add', what: 'box', name: 'A' });
    const { id } = byName().A!;
    await edit(agent(), { do: 'look', id, part: '0', color: '#ff0000', roughness: 0.2 });
    await edit(one, { do: 'reset_look', id }, { do: 'look', id, part: '0', color: '#ff0000' });
    memberPage().write({ type: 'look', id, part: '0', set: { color: null, metalness: 0.5 } });
    const left = byName();
    expect(await undo(one)).toEqual({ text: expect.stringContaining(id) as string, error: true });
    expect(byName()).toEqual(left);
  });

  it('takes away whole what it made, whatever was written in it and back', async () => {
    const one = agent();
    await edit(one, { do: 'add', what: 'box', name: 'A' });
    const { id } = byName().A!;
    for (const name of ['B', 'A']) peer({ type: 'patch', patches: [{ id, name }] });
    expect((await undo(one)).error).toBeUndefined();
    expect(byName()).toEqual({});
  });

  it('takes a step back whole or changes nothing, whatever members did since', async () => {
    const at = fc.integer({ min: 0, max: 2 });
    const colour = fc.constantFrom('#ff0000', '#00ff00', null);
    const x = fc.integer({ min: 0, max: 2 });
    const agents = fc.oneof(
      fc.record({ do: fc.constant('set'), at, position: fc.tuple(x, fc.constant(0), fc.constant(0)) }),
      fc.record({ do: fc.constant('look'), at, part: fc.constant('0'), color: colour }),
      fc.record({ do: fc.constant('delete'), at }),
    );
    const members = fc.oneof(
      fc.record({ type: fc.constant('move' as const), at, x }),
      fc.record({ type: fc.constant('colour' as const), at, colour }),
      fc.record({ type: fc.constantFrom('lock' as const, 'unlock' as const, 'delete' as const, 'undo' as const), at }),
    );
    await fc.assert(fc.asyncProperty(fc.array(agents, { minLength: 1, maxLength: 4 }), fc.array(members, { maxLength: 6 }), async (changes, since) => {
      const all = (): Record<string, SceneObject> => Object.fromEntries(readSceneDocument(getDoc(NAME)).objects.map((object) => [object.id, object]));
      _resetForTests();
      openProject();
      await edit(agent(), ...[1, 2, 3].map(() => ({ do: 'add', what: 'box' })));
      const ids = Object.keys(all());
      const before = all();
      const one = agent();
      const member = memberPage();
      if ((await edit(one, ...changes.map(({ at: which, ...change }) => ({ ...change, ...(change.do === 'delete' ? { ids: [ids[which]] } : { id: ids[which] }) })))).error) return;
      const left = all();
      if (JSON.stringify(left) === JSON.stringify(before)) return;
      for (const did of since) {
        const id = ids[did.at]!;
        const there = all()[id];
        if (did.type === 'undo') member.undo();
        else if (there === undefined || (there.locked && did.type !== 'unlock')) continue;
        else if (did.type === 'move') member.write({ type: 'patch', patches: [{ id, position: [did.x, 0, 0] }] });
        else if (did.type === 'colour') member.write({ type: 'look', id, part: '0', set: { color: did.colour } });
        else if (did.type === 'delete') member.write({ type: 'delete', ids: [id] });
        else member.write({ type: 'lock', ids: [id], locked: did.type === 'lock' });
      }
      const now = all();
      const answer = await undo(one);
      const after = all();
      if (answer.error) {
        expect(after).toEqual(now);
        return;
      }
      for (const id of ids) {
        const [was, as, is] = [before[id]!, left[id], now[id]];
        // What a member removed stays so; what the Agent removed is back; of the rest each of the two fields goes back where the Agent had changed it, and stays the member's where not.
        if (as !== undefined && is === undefined) expect(after[id]).toBeUndefined();
        else if (as === undefined) expect(after[id]).toEqual(was);
        else {
          for (const field of ['position', 'look'] as const) {
            const changed = JSON.stringify(as[field]) !== JSON.stringify(was[field]);
            expect(after[id]![field]).toEqual(changed ? was[field] : is![field]);
          }
          if (is!.locked) expect(after[id]).toEqual(is);
        }
      }
    }), { numRuns: 100 });
  });

  it('takes back a change to what it removed itself and brought back', async () => {
    const one = agent();
    await edit(agent(), { do: 'add', what: 'box', name: 'A' }, { do: 'look', id: 'change 1', part: '0', color: '#123456' });
    const { id } = byName().A!;
    const before = byName().A;
    await edit(one, { do: 'set', id, position: [1, 0, 0] }, { do: 'look', id, part: '0', color: null, opacity: 0.5 });
    await edit(one, { do: 'set', id, position: [2, 0, 0] });
    await edit(one, { do: 'delete', ids: [id] });
    for (let step = 0; step < 3; step++) expect((await undo(one)).error).toBeUndefined();
    expect(byName().A).toEqual(before);
  });

  it('brings any scene back to how it was before the call', async () => {
    const change = fc.oneof(
      fc.record({ do: fc.constant('add'), what: fc.constantFrom('box', 'figure', 'camera'), position: fc.tuple(fc.integer({ min: -9, max: 9 }), fc.constant(0), fc.constant(1)) }),
      fc.record({ do: fc.constant('set'), id: fc.constant('seed'), position: fc.tuple(fc.constant(1), fc.integer({ min: -9, max: 9 }), fc.constant(1)), rotation: fc.tuple(fc.integer({ min: -180, max: 180 }), fc.constant(0), fc.constant(0)) }),
      fc.record({ do: fc.constant('look'), id: fc.constant('seed'), part: fc.constant('0'), color: fc.constantFrom('#ff0000', null), opacity: fc.constantFrom(0.5, null) }),
      fc.record({ do: fc.constant('duplicate'), id: fc.constant('seed') }),
      fc.record({ do: fc.constant('ambient'), intensity: fc.integer({ min: 0, max: 10 }) }),
    );
    await fc.assert(fc.asyncProperty(fc.array(change, { minLength: 1, maxLength: 8 }), fc.boolean(), async (changes, drop) => {
      await edit(agent(), { do: 'add', what: 'box', as: 's', name: newId() }, { do: 'look', id: 's', part: '0', color: '#123456' });
      const seed = readSceneDocument(getDoc(NAME)).objects.at(-1)!;
      const before = readSceneDocument(getDoc(NAME));
      const one = agent();
      const answer = await edit(one, ...changes.map((one) => ('id' in one ? { ...one, id: seed.id } : one)), ...(drop ? [{ do: 'delete', ids: [seed.id] }] : []));
      expect(answer.error).toBeUndefined();
      const after = readSceneDocument(getDoc(NAME));
      const same = (a: unknown): string => JSON.stringify(a);
      if (same(after) !== same(before)) expect((await undo(one)).error).toBeUndefined();
      const sorted = (objects: readonly SceneObject[]): SceneObject[] => [...objects].sort((a, b) => a.id.localeCompare(b.id));
      expect(sorted(readSceneDocument(getDoc(NAME)).objects)).toEqual(sorted(before.objects));
      expect(readSceneDocument(getDoc(NAME)).environment).toEqual(before.environment);
    }), { numRuns: 40 });
  });
});
