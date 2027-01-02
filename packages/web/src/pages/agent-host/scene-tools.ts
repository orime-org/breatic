// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/** The tools a local Agent builds 3D scenes with (inner#2488). */

import { encodeBase64Bytes, isSceneCamera, isSceneModelFile, newId, SCENE_OBJECT_NAME_MAX, SCENE_POSE_HIPS_KEY, SceneVectorSchema, SPACE_TASKS_KEY, t, type SceneGenerationBody, type SceneGenerationProposal, type SceneImportLimits, type SceneModelFile, type SceneObject } from '@breatic/shared';
import { z } from 'zod';

import { assetsApi } from '@web/data/api/assets';
import { canvasApi } from '@web/data/api/canvas';
import { getSceneControls, listSpaceTasks, reportSpaceTaskFailure, submitSceneGeneration, type SpaceTask } from '@web/data/api/scene';
import { sendFileAndFinish } from '@web/data/upload/finish-upload';
import { hashFile } from '@web/data/upload/hash';
import { runMediaUpload, type UploadFailure } from '@web/data/upload/media-upload';
import { docName } from '@web/data/yjs/manager';
import { applySceneCommands, readSceneDocument, type SceneDocumentSnapshot } from '@web/data/yjs/scene-document';
import { checkAdd } from '@web/data/yjs/space-write';
import { AGENT_SCENE_ORIGIN, asAgentStep } from '@web/pages/agent-host/agent-steps';
import { assertSpace, changed, folderFile, pageTool, storeFile, uploadRefusal, type PageTool, type PageToolDeps } from '@web/pages/agent-host/page-tool';
import { planSceneChanges, SCENE_CHANGES_DESCRIPTION, sceneChangesSchema, sceneRefusal, thingOf, type PlaceableModel, type SceneChange } from '@web/pages/agent-host/scene-edit';
import { ToolRefusal, type HeldDoc } from '@web/pages/agent-host/space-hold';
import type { SceneLookout } from '@web/pages/agent-host/scene-view';
import type { LandedStep } from '@web/pages/project/chat/local-steps';
import { executeFailureMessage } from '@web/spaces/canvas/generate/execute-error-message';
import { failureSentence } from '@web/spaces/canvas/failure-sentence';
import { resolveUploadFailure } from '@web/spaces/canvas/upload-failure';
import { ModelImportError } from '@web/spaces/three-d/model-import-errors';
import { runOnce } from '@web/stores/task-actions-in-flight';

type SceneModels = typeof import('@web/pages/agent-host/scene-models');

/**
 * A 3D scene, open.
 * @param deps - What the run works with.
 * @param spaceId - The Space.
 * @param writes - Whether it is to be changed.
 * @returns Its document and what is in it.
 * @throws {ToolRefusal} When it is no 3D Space, the user may not change it, or this version cannot read it.
 */
async function openScene(deps: PageToolDeps, spaceId: string, writes: boolean): Promise<{ held: HeldDoc; scene: SceneDocumentSnapshot }> {
  await assertSpace(deps, spaceId, '3d');
  const held = await deps.hold.open(docName.threeDSpace(deps.projectId, spaceId), writes);
  const scene = readSceneDocument(held.doc);
  if (scene.status !== 'ready') throw new ToolRefusal('This scene was made with another version of Breatic and cannot be read here.');
  return { held, scene };
}

/**
 * Pass on a failure where three.js draws: on a computer that cannot draw 3D, another try fails the same way.
 * @param err - The failure.
 * @throws {ToolRefusal} When this computer cannot draw 3D.
 * @throws {unknown} The failure itself otherwise.
 */
async function drawingFailed(err: unknown): Promise<never> {
  const { default: WebGL } = await import('three/addons/capabilities/WebGL.js');
  throw WebGL.isWebGL2Available() ? err : new ToolRefusal('This computer cannot draw 3D: its graphics hardware is missing, switched off or too old for WebGL 2. Another try ends the same way; tell the user.');
}

/**
 * A number as it is worth reading.
 * @param value - The number.
 * @returns It, to a thousandth, never minus zero.
 */
function short(value: number): number {
  return Math.round(value * 1000) / 1000 + 0;
}

/**
 * A number a scale is worked out from, or is, however small.
 * @param value - The number.
 * @returns It, to four significant digits, never minus zero.
 */
function scaling(value: number): number {
  return Number(value.toPrecision(4)) + 0;
}

/**
 * An object as an Agent reads it.
 * @param object - The object.
 * @param three - The three.js side.
 * @returns Its fields.
 */
function described(object: SceneObject, three: SceneModels): Record<string, unknown> {
  const { degreesOf } = three;
  const { id, name, model, position, rotation, scale, locked, pose, look, number: _number, ...own } = object;
  return {
    id, name, what: thingOf(model),
    ...(model.kind === 'asset' && { model: model.url }),
    position: position.map(short),
    rotation: degreesOf(rotation).map(short),
    ...(isSceneModelFile(model) && { scale: scale.map(scaling) }),
    ...own,
    ...(locked && { locked }),
    ...(pose !== undefined && { pose: Object.fromEntries(Object.entries(pose).map(([key, value]) => [key === SCENE_POSE_HIPS_KEY ? 'hips' : key, (key === SCENE_POSE_HIPS_KEY ? value : degreesOf(value)).map(short)])) }),
    ...(look !== undefined && { look }),
  };
}

/**
 * What an object's model file tells of it, as an Agent reads it.
 * @param object - The object.
 * @param model - Its model.
 * @param three - The three.js side.
 * @param limits - The Project's import budgets.
 * @param signal - Stops the download.
 * @returns The box around it, its parts and its joints, or why the file cannot be read.
 */
async function measured(object: SceneObject, model: SceneModelFile, three: SceneModels, limits: SceneImportLimits, signal: AbortSignal): Promise<Record<string, unknown>> {
  try {
    const { box, parts, joints } = await three.modelFacts(model, limits, signal, object);
    return {
      box: { min: box.min.map(scaling), max: box.max.map(scaling) },
      // A built-in model's parts have no names, and take their colour from each viewer's theme.
      parts: parts.map(({ key, name, color, thumbnail: _thumbnail, ...part }) => ({ part: key, ...(name !== null && { name, color }), ...part })),
      joints,
    };
  } catch (err) {
    signal.throwIfAborted();
    return { unreadable: String(err) };
  }
}

/**
 * A row of the Space's task list as an Agent reads it.
 * @param task - The row.
 * @returns Its name, how it stands and the model it made.
 */
function describedTask(task: SpaceTask): Record<string, unknown> {
  return {
    id: task.id, name: task.label, state: task.status,
    ...(task.modelFile != null && { model: task.modelFile.url }),
    ...(task.status === 'failed' && { error: failureSentence(task.errorMessage ?? 'internal', t) }),
    ...(task.notice === 'rig_failed' && { note: 'it came without the joints asked for' }),
  };
}

/**
 * The addresses of the pictures a call puts on parts, in this Project.
 * @param projectId - The Project, whose media they join.
 * @param changes - The changes.
 * @returns The Project's own address of each that Breatic holds.
 */
async function ownPictures(projectId: string, changes: readonly SceneChange[]): Promise<Record<string, string | null>> {
  const urls = [...new Set(changes.flatMap((one) => (one.do === 'look' && typeof one.map === 'string' && one.map !== 'none' ? [one.map] : [])))];
  return urls.length === 0 ? {} : (await canvasApi.paste({ project_id: projectId, urls, pairs: [], history: [] })).map;
}

/**
 * Make a model file of a script.
 * @param source - The script.
 * @param stem - Its name without the ending.
 * @param timeoutMs - How long it may run.
 * @param signal - Stops it.
 * @returns The model file.
 * @throws {ToolRefusal} When it makes none; says why.
 */
async function modelOf(source: File, stem: string, timeoutMs: number, signal: AbortSignal): Promise<File> {
  const { runModelScript } = await import('@web/pages/agent-host/model-script');
  const glb = await runModelScript(await source.text(), timeoutMs, signal).catch((err: unknown) => {
    throw err instanceof ToolRefusal ? new ToolRefusal(`${source.name} made no model: ${err.message}`) : err;
  });
  return new File([glb], `${stem}.glb`, { type: 'model/gltf-binary' });
}

/**
 * What is wrong with a model file.
 * @param fault - What its inspection said.
 * @returns The words.
 */
function modelFault(fault: ModelImportError): string {
  const { message, detail, budget, info } = fault;
  const facts = [
    ...(detail === '' ? [] : [detail]),
    ...(budget === undefined ? [] : [`${budget.limit}: ${budget.actual}, at most ${budget.allowed}`]),
    ...(info?.missing.length ? [`missing: ${info.missing.join(', ')}`] : []),
    ...(fault.code === 'entry' && info !== undefined ? [`say which as \`entry\`: ${info.entries.join(', ')}`] : []),
  ];
  return facts.length === 0 ? message : `${message} (${facts.join('; ')})`;
}

/**
 * A row of a 3D Space's task list, once it has ended. Collab writes a
 * change version into the Space's document after each change of a row, as
 * SpaceTasksWatcher reads it.
 * @param projectId - The Project.
 * @param spaceId - The Space.
 * @param doc - The Space's document.
 * @param taskId - The row.
 * @param signal - Stops waiting.
 * @returns The row, or undefined when the list does not have it.
 */
async function endedRow(projectId: string, spaceId: string, doc: HeldDoc['doc'], taskId: string | undefined, signal: AbortSignal): Promise<SpaceTask | undefined> {
  const versions = doc.getMap(SPACE_TASKS_KEY);
  for (;;) {
    const change = Promise.withResolvers<void>();
    change.promise.catch(() => undefined);
    const done = new AbortController();
    /**
     * Read the list again.
     * @returns Nothing.
     */
    const again = (): void => change.resolve();
    versions.observe(again);
    signal.addEventListener('abort', () => change.reject(signal.reason), { signal: done.signal });
    try {
      const row = (await listSpaceTasks(projectId, spaceId, signal)).tasks.find(({ id }) => id === taskId);
      if (row?.status !== 'running') return row;
      await change.promise;
    } finally {
      versions.unobserve(again);
      done.abort();
    }
  }
}

/**
 * Put a model among the models of a 3D Space.
 * @param deps - What the run works with.
 * @param held - The Space's document.
 * @param spaceId - The Space.
 * @param file - The checked model file.
 * @param label - Its name there.
 * @param signal - Stops it.
 * @returns The address it is stored under.
 * @throws {ToolRefusal} When it did not go up; says why.
 */
async function sendModel(deps: PageToolDeps, held: HeldDoc, spaceId: string, file: File, label: string, signal: AbortSignal): Promise<string> {
  const { projectId } = deps;
  let taskId: string | undefined;
  let sending = true;
  let failure: UploadFailure | undefined;
  /**
   * End a row whose bytes will not come: it would otherwise stand as coming in for every member until its time is up.
   * @param row - The row.
   */
  const endRow = (row: string | undefined): void => {
    if (row !== undefined) void reportSpaceTaskFailure(projectId, spaceId, row).catch((err: unknown) => console.warn('[agent-host] a model upload\'s failure was not taken', { row, err }));
  };
  try {
    await runMediaUpload(file, { projectId, purpose: 'scene_model', spaceId, label }, {
      getUploadConfig: assetsApi.fetchUploadConfig,
      hashFile,
      // The server has made the row once it is asked, so its answer is waited for even when the run is stopped.
      requestTicket: async (params) => {
        const answer = await assetsApi.requestUploadTicket(params);
        taskId = answer.taskId;
        return answer;
      },
      sendToIngest: sendFileAndFinish,
      onRegistering: () => { sending = false; },
      // Where it is stored is read from its row below.
      onSuccess: () => undefined,
      onFailure: (outcome) => { failure = outcome; },
    }, signal);
  } catch (err) {
    if (signal.aborted && sending) endRow(taskId);
    throw err;
  }
  if (failure !== undefined) {
    const plan = resolveUploadFailure(failure);
    if (plan.kind === 'reportToServer') endRow(plan.taskId);
    throw uploadRefusal(failure, file.name);
  }
  // The bytes are there; the server checks them and files them by itself.
  const row = await endedRow(projectId, spaceId, held.doc, taskId, signal);
  const url = row?.modelFile?.url;
  if (row?.status === 'failed') throw new ToolRefusal(`${file.name} is not in the Space: ${failureSentence(row.errorMessage ?? 'internal', t)}`);
  if (url === undefined) throw new ToolRefusal(`${file.name} went up, and its model cannot be found in the Space. Somebody may have removed it.`);
  return url;
}

/**
 * Start a 3D generation the server has checked.
 * @param deps - What the run works with.
 * @param spaceId - The 3D Space whose models the result joins.
 * @param proposal - The generation.
 * @throws {ToolRefusal} When it did not start; says why.
 */
export async function generateModel(deps: PageToolDeps, spaceId: string, proposal: SceneGenerationProposal): Promise<void> {
  await assertSpace(deps, spaceId, '3d');
  const { mode, model, prompt, images } = proposal;
  const body: SceneGenerationBody = {
    mode, model, params: proposal.params as SceneGenerationBody['params'], origin: 'agent',
    ...(mode === 't23d' ? { prompt: prompt ?? '' } : { image_asset_ids: images.map(({ assetId }) => assetId) }),
  };
  const ended = await runOnce(`agent-run:${newId()}`, {
    scope: 'generate',
    prepare: () => body,
    send: (key, sent: SceneGenerationBody) => submitSceneGeneration(deps.projectId, spaceId, sent, key),
  });
  if (ended.kind === 'done') return;
  const why = ended.kind === 'failed' ? await executeFailureMessage(ended.error, t) : t('common.runOnce.unknownResult');
  throw new ToolRefusal(`It is not generating: ${why}`);
}

/** The long edge of the picture a program looks at, in pixels: enough to judge a scene by, and what vision models take whole. */
const SEEN_LONG_EDGE = 1024;

const space = { space_id: z.string() };

/** The page's tools for 3D Spaces, by name. */
export const SCENE_TOOLS: Readonly<Record<string, PageTool>> = {
  read_scene: pageTool(
    'Read what a 3D Space holds: every object with its id, name, kind, position in metres (Y up), rotation in degrees and scale, cameras and lights with their settings, the light all around, ' +
      'and `models`, the models brought in or generated in this Space and how each stands; one that is done has the address edit_scene adds it by. ' +
      'Give `object_ids` to read only those objects, each then with the box around it where it stands (the corners `min` and `max`), its `parts` for changing how it looks, and its `joints` for posing it.',
    z.object({ ...space, object_ids: z.array(z.string()).min(1).optional() }).strict(),
    async (deps, { space_id: spaceId, object_ids: asked }, signal) => {
      const { projectId, limits: { spaceReadMaxChars } } = deps;
      const { scene } = await openScene(deps, spaceId, false);
      const known = new Map(scene.objects.map((object) => [object.id, object]));
      const gone = (asked ?? []).filter((one) => !known.has(one));
      if (gone.length > 0) throw new ToolRefusal(`${gone.join(', ')} ${gone.length === 1 ? 'is' : 'are'} not in the scene. Read it without object_ids to see what is.`);
      const three = await import('@web/pages/agent-host/scene-models');
      const around = { ambient: { color: scene.environment.ambientColor, intensity: scene.environment.ambientIntensity } };
      if (asked !== undefined) {
        const { import: limits } = await getSceneControls(projectId, signal);
        const objects = [];
        for (const object of asked.map((one) => known.get(one)!)) {
          objects.push({ ...described(object, three), ...(isSceneModelFile(object.model) ? await measured(object, object.model, three, limits, signal) : {}) });
        }
        return { text: JSON.stringify({ objects, ...around }) };
      }
      const { tasks } = await listSpaceTasks(projectId, spaceId, signal);
      const rest = { ...around, models: tasks.map(describedTask) };
      const whole = JSON.stringify({ objects: scene.objects.map((object) => described(object, three)), ...rest });
      if (whole.length <= spaceReadMaxChars) return { text: whole };
      const objects = scene.objects.map(({ id, name, model }) => ({ id, name, what: thingOf(model) }));
      return { text: JSON.stringify({ note: 'The scene is too long to give whole, so its objects are given by name. Read the ones you need with object_ids.', objects, ...rest }) };
    },
  ),

  edit_scene: pageTool(
    `Change a 3D Space: add, place, turn, rename, copy and remove objects, pose figures, change how parts look, and set up cameras and lights. Make everything that belongs together in one call: all of it is made, or nothing when one change cannot be. Answers the ids of what it added. An object somebody locked is left alone.\n${SCENE_CHANGES_DESCRIPTION}`,
    z.object({ ...space, changes: sceneChangesSchema }).strict(),
    async (deps, { space_id: spaceId, changes }, signal) => {
      const { projectId, conversationId, hold } = deps;
      const { held, scene } = await openScene(deps, spaceId, true);
      const [{ import: limits, director: { maxLights } }, { tasks }, pictures, three] = await Promise.all([
        getSceneControls(projectId, signal), listSpaceTasks(projectId, spaceId, signal), ownPictures(projectId, changes), import('@web/pages/agent-host/scene-models'),
      ]);
      const models = new Map<string, PlaceableModel>();
      for (const { model, name } of scene.objects) if (model.kind === 'asset') models.set(model.url, { model, name });
      for (const { modelFile, label } of tasks) if (modelFile != null) models.set(modelFile.url, { model: { kind: 'asset', ...modelFile }, name: label });
      const { steps, made } = await planSceneChanges(changes, { scene, models, limits, three, pictures, signal });
      await asAgentStep(conversationId, held, () => {
        signal.throwIfAborted();
        const written = applySceneCommands(held.doc, steps, AGENT_SCENE_ORIGIN, held.name, { maxLights });
        if (written.ok) return;
        throw 'at' in written ? sceneRefusal(written.at, written.reason, maxLights) : new ToolRefusal('Nothing was changed: the Space has no room left.');
      }, hold);
      return changed(Object.keys(made).length === 0 ? 'Done.' : `Done. The ids of what was added: ${JSON.stringify(made)}`, { spaceId });
    },
  ),

  import_model: pageTool(
    'Bring a model into a 3D Space from the project folder: a .glb, a .gltf that holds everything itself, a .zip of a .gltf and the files it names, or a .js file whose code makes the model. When a .zip holds several models, `entry` says which. ' +
      'Write such a file when no model at hand fits: a JavaScript module whose default export is a function, async or not, that returns a three.js object (a Group or a Mesh). It may import "three" and ' +
      '"three/addons/utils/BufferGeometryUtils.js" and nothing else, has no network and no page, and draws textures on an OffscreenCanvas. Model in metres, Y up, facing +Z, standing at y = 0; use MeshStandardMaterial or MeshPhysicalMaterial. ' +
      'Answers the address edit_scene adds the model by, and the corners `min` and `max` of the box around it. It shows in the scene once edit_scene has added it.',
    z.object({ ...space, path: z.string().min(1), entry: z.string().min(1).optional(), name: z.string().trim().min(1).max(SCENE_OBJECT_NAME_MAX).optional() }).strict(),
    async (deps, { space_id: spaceId, path, entry, name }, signal) => {
      const { projectId } = deps;
      const { held } = await openScene(deps, spaceId, true);
      if (!checkAdd(held.name, { notify: false }).ok) throw new ToolRefusal('Nothing was brought in: the Space has no room left.');
      const source = await folderFile(deps, path);
      const [, stem, kind] = /^(.*)\.(glb|gltf|zip|js)$/iu.exec(source.name) ?? [];
      if (stem === undefined || kind === undefined) throw new ToolRefusal(`${path} is not a model: bring in a .glb, .gltf or .zip file, or a .js file that makes one.`);
      const { import: limits, modelScriptTimeoutMs } = await getSceneControls(projectId, signal);
      const file = kind.toLowerCase() === 'js' ? await modelOf(source, stem, modelScriptTimeoutMs, signal) : source;
      const { prepareSceneModel } = await import('@web/spaces/three-d/model-import-preparation');
      const ready = await prepareSceneModel([{ path: file.name, file }], entry, signal, limits).catch((err: unknown) => {
        if (err instanceof ModelImportError) throw new ToolRefusal(`${path} cannot be brought in: ${modelFault(err)}.`);
        return drawingFailed(err);
      });
      // Named as the import dialog names it: after the model that was taken, which a .zip may hold several of.
      const label = name ?? (ready.entry.slice(ready.entry.lastIndexOf('/') + 1).replace(/\.(glb|gltf)$/iu, '').slice(0, SCENE_OBJECT_NAME_MAX) || path);
      const { center, min } = ready.bounds;
      try {
        const model = await sendModel(deps, held, spaceId, ready.file, label, signal);
        const box = { min: min.map(scaling), max: center.map((middle, axis) => scaling(2 * middle - min[axis]!)) };
        return changed(JSON.stringify({ model, name: label, box, ...(ready.warnings?.length && { not_shown: ready.warnings }) }), { spaceId, file: label });
      } finally {
        ready.dispose();
      }
    },
  ),

  view_scene: pageTool(
    'Look at a 3D Space: answers a picture of it. Gives all of the scene, or what one of its cameras takes (`camera_id`), or the scene from a point (`position` and `target`, in metres). ' +
      'With `keep` the picture is also saved in Breatic, larger, and its address given: propose_canvas_action puts it on a canvas, where it can be the reference for an image or a video.',
    z.object({ ...space, camera_id: z.string().optional(), position: SceneVectorSchema.optional(), target: SceneVectorSchema.optional(), keep: z.boolean().optional() }).strict()
      .refine(({ position, target }) => (position === undefined) === (target === undefined), 'give position and target together')
      .refine(({ camera_id: camera, position }) => camera === undefined || position === undefined, 'give camera_id or a position, not both'),
    async (deps, { space_id: spaceId, camera_id: cameraId, position, target, keep = false }, signal) => {
      const { projectId } = deps;
      const { scene } = await openScene(deps, spaceId, keep);
      const camera = scene.objects.filter(isSceneCamera).find(({ id }) => id === cameraId);
      if (cameraId !== undefined && camera === undefined) {
        const cameras = scene.objects.filter(isSceneCamera).map(({ id, name }) => `${JSON.stringify(name)} (${id})`);
        throw new ToolRefusal(`${cameraId} is not a camera of the scene. ${cameras.length === 0 ? 'It has none.' : `It has: ${cameras.join(', ')}.`}`);
      }
      const from: SceneLookout | null = camera !== undefined ? { camera } : position !== undefined && target !== undefined ? { view: { position, target } } : null;
      const [controls, { drawScene }] = await Promise.all([getSceneControls(projectId, signal), import('@web/pages/agent-host/scene-view')]);
      const { pictures: [seen, large], missing } = await drawScene(scene, from, keep ? [SEEN_LONG_EDGE, controls.capture.longEdgePx] : [SEEN_LONG_EDGE], controls, signal).catch(drawingFailed);
      const address = large === undefined ? undefined : await storeFile(new File([large], `${camera?.name ?? '3D'}.png`.replace(/[\\/:*?"<>|]/gu, '_'), { type: 'image/png' }), { projectId, spaceId }, signal);
      return {
        text: ['The scene as it is now.', ...missing.map((one) => `${one}.`), ...(address === undefined ? [] : [`Saved as ${address}.`])].join(' '),
        png: encodeBase64Bytes(await seen!.arrayBuffer()),
        shown: { landed: { spaceId } satisfies LandedStep },
      };
    },
  ),
};
