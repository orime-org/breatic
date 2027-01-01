// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The changes a local Agent asks of a 3D scene in one call (inner#2488), and
 * the scene commands they come to. Everything that takes time (a model's
 * parts and joints, a picture's size) is looked up first, so the commands are
 * then written at once, as one step.
 */

import {
  isSceneLookImageMediaType, isSceneModelFile, newId, nextDirectorNumber, SCENE_AMBIENT_INTENSITY_MAX, SCENE_LIGHT_COLOR_DEFAULT,
  SCENE_LIGHT_INTENSITY, SCENE_LOOK_MAX_PARTS, SCENE_OBJECT_NAME_MAX, SCENE_POSE_HIPS_KEY, SCENE_POSE_MAX_KEYS, SceneLookPartSchema, SceneObjectValuesSchema, SceneScaleSchema,
  SceneVectorSchema, t, type SceneImportLimits, type SceneLook, type SceneLookPart, type SceneModel, type SceneObject, type ScenePose, type SceneRotation, type SceneVector,
} from '@breatic/shared';
import { z } from 'zod';

import type { SceneCommandFailure, SceneCommandStep, SceneDocumentSnapshot, SceneLookSet } from '@web/data/yjs/scene-document';
import type * as SceneModels from '@web/pages/agent-host/scene-models';
import { ToolRefusal } from '@web/pages/agent-host/space-hold';
import { checkLookWrite } from '@web/spaces/three-d/look-texture-budget';
import { pageLookPictureSizes } from '@web/spaces/three-d/look-picture-size';
import { LIGHT_LABEL } from '@web/spaces/three-d/SceneDirectorPanel';

/** What an object of a scene is, as an Agent reads and writes it. */
const THINGS = ['box', 'figure', 'model', 'camera', 'directional_light', 'point_light', 'spot_light'] as const;
type Thing = (typeof THINGS)[number];

const color = z.string().regex(/^#[0-9a-f]{6}$/iu, 'write a colour as #rrggbb');
const stored = SceneObjectValuesSchema.shape;

/** What an object is set to beyond its name and place; which kind takes which is in {@link TAKEN_BY}. */
const settings = {
  rotation: SceneVectorSchema.optional(),
  lookAt: SceneVectorSchema.optional(),
  scale: z.union([z.number().finite().positive(), SceneScaleSchema]).optional(),
  focalLength: stored.focalLength,
  frame: stored.frame,
  freeRatio: stored.freeRatio,
  color: color.optional(),
  intensity: stored.intensity,
  castShadow: stored.castShadow,
  angle: stored.angle,
};
type Setting = keyof typeof settings;
type Settings = z.infer<z.ZodObject<typeof settings>>;

const LIGHTS = ['directional_light', 'point_light', 'spot_light'] as const;
const MODELS = ['box', 'figure', 'model'] as const;
const AIMED = ['camera', 'directional_light', 'spot_light'] as const;
/** The kinds that take each setting. */
const TAKEN_BY: Readonly<Record<Setting, readonly Thing[]>> = {
  rotation: [...MODELS, ...AIMED], lookAt: AIMED, scale: MODELS, focalLength: ['camera'], frame: ['camera'], freeRatio: ['camera'],
  color: LIGHTS, intensity: LIGHTS, castShadow: LIGHTS, angle: ['spot_light'],
};

const objectName = z.string().trim().min(1).max(SCENE_OBJECT_NAME_MAX);
const id = z.string().min(1);
/** The name something added is called by in the rest of the call. */
const as = z.string().min(1).max(64).optional();

/** A part's look: what is given is set, null puts back what the model has. */
const look = z.object({
  ...Object.fromEntries(Object.entries(SceneLookPartSchema.shape).map(([key, field]) => [key, (field as z.ZodOptional<z.ZodType>).unwrap().nullable().optional()])),
  color: color.nullable().optional(),
  emissive: color.nullable().optional(),
}) as unknown as z.ZodObject<{ [K in keyof SceneLookPart]-?: z.ZodOptional<z.ZodNullable<z.ZodType<NonNullable<SceneLookPart[K]>>>> }>;

/** One change of a scene. */
const change = z.discriminatedUnion('do', [
  z.object({ do: z.literal('add'), what: z.enum(THINGS), as, model: z.url().optional(), name: objectName.optional(), position: SceneVectorSchema.optional(), ...settings }).strict(),
  z.object({ do: z.literal('set'), id, name: objectName.optional(), position: SceneVectorSchema.optional(), ...settings }).strict(),
  z.object({ do: z.literal('duplicate'), id, as }).strict(),
  z.object({ do: z.literal('delete'), ids: z.array(id).min(1) }).strict(),
  z.object({
    do: z.literal('pose'), id, preset: z.enum(['stand', 'sit', 'lie', 'walk', 'wave']).optional(),
    joints: z.record(z.string(), SceneVectorSchema).optional(), hips: SceneVectorSchema.optional(), reset: z.literal(true).optional(),
  }).strict(),
  z.object({ do: z.literal('look'), id, part: z.string(), ...look.shape }).strict(),
  z.object({ do: z.literal('reset_look'), id }).strict(),
  z.object({ do: z.literal('ambient'), color: color.optional(), intensity: z.number().min(0).max(SCENE_AMBIENT_INTENSITY_MAX).optional() }).strict(),
]);
export type SceneChange = z.infer<typeof change>;
/** What a program asks for in one call. */
export const sceneChangesSchema = z.array(change).min(1).max(500);

/** What a program is told of the changes there are. */
export const SCENE_CHANGES_DESCRIPTION =
  'Units are metres, Y is up, the ground is y = 0, and angles are degrees about X, Y and Z in that order. `changes` are made in order, each one of:\n' +
  '- {do:"add", what, as?, name?, position?, …}: `what` is "box" (1 m on each side, its origin in the middle of its underside), "figure" (a person 1.7 m tall with joints, standing at its origin, facing +Z), "model" (with `model`, an address read_scene lists under `models`), "camera", "directional_light", "point_light" or "spot_light". ' +
  '`as` is a name of your choice that later changes of the same call use as its id.\n' +
  '- {do:"set", id, name?, position?, …}: changes what you give and leaves the rest.\n' +
  '  Both take, by kind: rotation (all but point lights); scale, one number or [x,y,z] (box, figure, model); lookAt, a point to turn to, in place of rotation (camera, directional and spot lights, which face -Z when not turned); ' +
  'focalLength in mm, frame such as "16:9" or "Free" with freeRatio (camera); color, intensity (directional up to 20, point and spot up to 400), castShadow (lights); angle, half the cone (spot light).\n' +
  '- {do:"duplicate", id, as?}: a copy a metre beside it.\n' +
  '- {do:"delete", ids}.\n' +
  '- {do:"pose", id, preset?, joints?, hips?, reset?}: `preset` ("stand", "sit", "lie", "walk", "wave") poses a whole person; `joints` turns single joints, {"<joint>": [x,y,z]}, by the keys read_scene gives, from how they are at rest; for a person, rest is standing with the arms straight out, facing +Z, left hand on +X. `hips` moves the hips, in hip heights. `reset` starts from rest.\n' +
  '- {do:"look", id, part, …}: how one part looks, by the key read_scene gives (a box has part "0"): color, roughness, metalness, opacity, transmission (0 to 1), emissive, emissiveIntensity (0 to 10), map (the address of a picture in Breatic, or "none"), mapRepeat and mapOffset [x,y], mapRotation. null puts back what the model has.\n' +
  '- {do:"reset_look", id}.\n' +
  '- {do:"ambient", color?, intensity?}: the light all around, 0 to 10.';

/** A model that can be put in the scene. */
export interface PlaceableModel {
  model: Extract<SceneModel, { kind: 'asset' }>;
  name: string;
}

/** What changes are worked out with. */
export interface SceneEditDeps {
  scene: SceneDocumentSnapshot;
  /** The models this Space has, by address. */
  models: ReadonlyMap<string, PlaceableModel>;
  limits: SceneImportLimits;
  three: typeof SceneModels;
  /** The Project's own address of each picture the changes name; one that is not in Breatic is absent. */
  pictures: Readonly<Record<string, string | null>>;
  signal: AbortSignal;
}

/**
 * What an object is, as an Agent reads and writes it.
 * @param model - Its model.
 * @returns The word.
 */
export function thingOf(model: SceneModel): Thing {
  switch (model.kind) {
    case 'builtin': return model.id;
    case 'asset': return 'model';
    case 'camera': return 'camera';
    case 'light': return `${model.type}_light`;
  }
}

/** Where something added without a place stands. */
const PLACES: Readonly<Record<Thing, SceneVector>> = {
  box: [0, 0, 0], figure: [0, 0, 0], model: [0, 0, 0], camera: [0, 1.5, 5], directional_light: [2, 4, 3], point_light: [2, 4, 3], spot_light: [2, 4, 3],
};

/**
 * Refuse settings an object of a kind does not have.
 * @param thing - Its kind.
 * @param given - The settings.
 * @throws {ToolRefusal} When there is one, or a light is set brighter than its kind goes.
 */
function checkSettings(thing: Thing, given: Settings): void {
  for (const key of Object.keys(TAKEN_BY) as Setting[]) {
    if (given[key] !== undefined && !TAKEN_BY[key].includes(thing)) throw new ToolRefusal(`${key} is not for a ${thing}, only for ${TAKEN_BY[key].join(', ')}`);
  }
  if (given.rotation !== undefined && given.lookAt !== undefined) throw new ToolRefusal('give rotation or lookAt, not both');
  const type = thing.endsWith('_light') ? thing.slice(0, -'_light'.length) as keyof typeof SCENE_LIGHT_INTENSITY : undefined;
  if (type !== undefined && (given.intensity ?? 0) > SCENE_LIGHT_INTENSITY[type].max) throw new ToolRefusal(`the intensity of a ${thing} goes up to ${SCENE_LIGHT_INTENSITY[type].max}`);
}

/** Works out one call's changes, in order. */
class ScenePlanner {
  /** The ids of what this call adds, by the name or the place of the change that adds it. */
  readonly made: Record<string, string> = {};
  /** What each object is, as the changes so far leave it. */
  private readonly things: Map<string, SceneModel>;
  private readonly looks: Map<string, SceneLook>;
  private readonly facts = new Map<string, Promise<SceneModels.ModelFacts>>();

  /**
   * Start from the scene as it is.
   * @param deps - What the changes are worked out with.
   */
  constructor(private readonly deps: SceneEditDeps) {
    this.things = new Map(deps.scene.objects.map((object) => [object.id, object.model]));
    this.looks = new Map(deps.scene.objects.map((object) => [object.id, object.look ?? {}]));
  }

  /**
   * Work out one change.
   * @param asked - The change.
   * @param at - Its place in the call.
   * @returns The commands it comes to, once the scene is as the changes before it left it.
   * @throws {ToolRefusal} When it cannot be made.
   */
  async plan(asked: SceneChange, at: number): Promise<SceneCommandStep> {
    switch (asked.do) {
      case 'add': return this.add(asked, at);
      case 'set': return this.set(asked);
      case 'duplicate': {
        const source = this.idOf(asked.id);
        const copy = this.make(asked.as, at, this.things.get(source)!, this.looks.get(source));
        return () => [{ type: 'duplicate', copies: [{ sourceId: source, id: copy }] }];
      }
      case 'delete': {
        const ids = [...new Set(asked.ids.map((one) => this.idOf(one)))];
        for (const one of ids) this.things.delete(one);
        return () => [{ type: 'delete', ids }];
      }
      case 'pose': return this.pose(asked);
      case 'look': return this.look(asked);
      case 'reset_look': {
        const object = this.idOf(asked.id);
        this.looks.set(object, {});
        return () => [{ type: 'look', id: object, part: null, set: {} }];
      }
      case 'ambient': {
        const { color: ambientColor, intensity: ambientIntensity } = asked;
        return () => [{ type: 'environment', set: { ...(ambientColor !== undefined && { ambientColor: ambientColor.toLowerCase() }), ...(ambientIntensity !== undefined && { ambientIntensity }) } }];
      }
    }
  }

  /**
   * The object a change names.
   * @param ref - Its id, or the name this call gave it.
   * @returns Its id.
   * @throws {ToolRefusal} When there is none.
   */
  private idOf(ref: string): string {
    const found = Object.hasOwn(this.made, ref) ? this.made[ref]! : ref;
    if (!this.things.has(found)) throw new ToolRefusal(`${JSON.stringify(ref)} is not in the scene`);
    return found;
  }

  /**
   * Note something this call adds.
   * @param name - The name the call gives it.
   * @param at - The place of the change.
   * @param model - What it is.
   * @param looks - How it looks.
   * @returns Its id.
   * @throws {ToolRefusal} When the name is taken.
   */
  private make(name: string | undefined, at: number, model: SceneModel, looks: SceneLook = {}): string {
    const key = name ?? `change ${at + 1}`;
    if (Object.hasOwn(this.made, key) || this.things.has(key)) throw new ToolRefusal(`${JSON.stringify(key)} is the name of something else already`);
    const made = newId();
    this.made[key] = made;
    this.things.set(made, model);
    this.looks.set(made, looks);
    return made;
  }

  /**
   * What an object's model file holds.
   * @param object - The object.
   * @returns The facts.
   * @throws {ToolRefusal} When it has no model file or the file cannot be read.
   */
  private async factsOf(object: string): Promise<SceneModels.ModelFacts> {
    const model = this.things.get(object)!;
    if (!isSceneModelFile(model)) throw new ToolRefusal(`a ${thingOf(model)} has no joints and no parts`);
    const key = JSON.stringify(model);
    const facts = this.facts.get(key) ?? this.deps.three.modelFacts(model, this.deps.limits, this.deps.signal);
    this.facts.set(key, facts);
    return facts.catch((err: unknown) => {
      this.deps.signal.throwIfAborted();
      throw new ToolRefusal(`its model could not be read: ${String(err)}`);
    });
  }

  /**
   * The rotation settings come to.
   * @param given - The settings.
   * @param position - Where the object stands.
   * @returns It, or undefined when they give none.
   */
  private turn(given: Settings, position: SceneVector): SceneRotation | undefined {
    if (given.lookAt !== undefined) return this.deps.three.lookRotation(position, given.lookAt);
    return given.rotation === undefined ? undefined : this.deps.three.rotationOf(given.rotation);
  }

  /**
   * Add something.
   * @param asked - The change.
   * @param at - Its place in the call.
   * @returns Its commands.
   * @throws {ToolRefusal} When it cannot be added.
   */
  private add(asked: Extract<SceneChange, { do: 'add' }>, at: number): SceneCommandStep {
    const { what, as: called, model: address, name, position = PLACES[what], scale, focalLength, frame, freeRatio, color: lit, intensity, castShadow, angle } = asked;
    checkSettings(what, asked);
    if ((what === 'model') !== (address !== undefined)) throw new ToolRefusal('`model` goes with what: "model", and only with it');
    const own = address === undefined ? undefined : this.deps.models.get(address);
    if (address !== undefined && own === undefined) throw new ToolRefusal(`${address} is not a model of this Space; read_scene lists the ones it has, and import_model brings one in`);
    const model: SceneModel = own?.model
      ?? (what === 'box' || what === 'figure' ? { kind: 'builtin', id: what } : what === 'camera' ? { kind: 'camera' } : { kind: 'light', type: what.slice(0, -'_light'.length) as keyof typeof SCENE_LIGHT_INTENSITY });
    const made = this.make(called, at, model);
    // Something that faces a way and is told none faces the middle of the scene.
    const aimed = { ...asked, ...(asked.rotation === undefined && asked.lookAt === undefined && (AIMED as readonly Thing[]).includes(what) && { lookAt: [0, 0, 0] as SceneVector }) };
    const base = { id: made, model, position, rotation: this.turn(aimed, position) ?? [0, 0, 0, 1], scale: triple(scale ?? 1), locked: false };
    return ({ objects }) => {
      let object: SceneObject;
      if (model.kind === 'light') {
        const number = nextDirectorNumber(objects, 'light');
        object = { ...base, number, name: name ?? t('spaces.threeD.director.lightName', { type: t(`spaces.threeD.director.${LIGHT_LABEL[model.type]}`), n: number }),
          color: lit?.toLowerCase() ?? SCENE_LIGHT_COLOR_DEFAULT, intensity: intensity ?? SCENE_LIGHT_INTENSITY[model.type].initial, castShadow: castShadow ?? true, ...(angle !== undefined && { angle }) };
      } else if (model.kind === 'camera') {
        const number = nextDirectorNumber(objects, 'camera');
        object = { ...base, number, name: name ?? t('spaces.threeD.director.cameraName', { n: number }),
          ...(focalLength !== undefined && { focalLength }), ...(frame !== undefined && { frame }), ...(freeRatio !== undefined && { freeRatio }) };
      } else {
        object = { ...base, name: name ?? own?.name ?? t(what === 'box' ? 'spaces.threeD.box' : 'spaces.threeD.figure') };
      }
      return [{ type: 'create', objects: [object] }];
    };
  }

  /**
   * Change what an object is set to.
   * @param asked - The change.
   * @returns Its commands.
   * @throws {ToolRefusal} When its kind does not take it.
   */
  private set(asked: Extract<SceneChange, { do: 'set' }>): SceneCommandStep {
    const object = this.idOf(asked.id);
    checkSettings(thingOf(this.things.get(object)!), asked);
    const { do: _do, id: _id, rotation: _rotation, lookAt: _lookAt, scale, color: lit, ...kept } = asked;
    return ({ objects }) => {
      const rotation = this.turn(asked, asked.position ?? objects.find((one) => one.id === object)?.position ?? [0, 0, 0]);
      return [{ type: 'patch', patches: [{ id: object, ...kept, ...(rotation !== undefined && { rotation }), ...(scale !== undefined && { scale: triple(scale) }), ...(lit !== undefined && { color: lit.toLowerCase() }) }] }];
    };
  }

  /**
   * Pose something with joints.
   * @param asked - The change.
   * @returns Its commands.
   * @throws {ToolRefusal} When it has no such joints.
   */
  private async pose(asked: Extract<SceneChange, { do: 'pose' }>): Promise<SceneCommandStep> {
    const object = this.idOf(asked.id);
    const { joints, humanoid } = await this.factsOf(object);
    if (joints.length === 0) throw new ToolRefusal('it has no joints, so it takes no pose');
    if (!humanoid && (asked.preset !== undefined || asked.hips !== undefined)) throw new ToolRefusal('preset and hips are for a person, and its joints are not a person\'s; turn them one by one with `joints`');
    const turned = Object.entries(asked.joints ?? {});
    const unknown = turned.filter(([key]) => !joints.includes(key)).map(([key]) => key);
    if (unknown.length > 0) throw new ToolRefusal(`it has no joint ${unknown.join(', ')}; its joints are ${joints.join(', ')}`);
    const set: ScenePose = {
      ...(asked.preset !== undefined && this.deps.three.POSE_PRESETS[asked.preset]),
      ...Object.fromEntries(turned.map(([key, degrees]) => [key, this.deps.three.rotationOf(degrees)])),
      ...(asked.hips !== undefined && { [SCENE_POSE_HIPS_KEY]: asked.hips }),
    };
    return () => [{ type: 'pose', id: object, set, replace: asked.reset === true || asked.preset !== undefined }];
  }

  /**
   * Change how a part looks.
   * @param asked - The change.
   * @returns Its commands.
   * @throws {ToolRefusal} When there is no such part, or it cannot show the picture.
   */
  private async look(asked: Extract<SceneChange, { do: 'look' }>): Promise<SceneCommandStep> {
    const { do: _do, id: ref, part, map, color: tint, emissive, ...rest } = asked;
    const object = this.idOf(ref);
    const { parts, ownBytes, clampBytes } = await this.factsOf(object);
    if (!parts.some(({ key }) => key === part)) throw new ToolRefusal(`it has no part ${part}; its parts are ${parts.map(({ key, name }) => (name === null ? key : `${key} (${name})`)).join(', ')}`);
    const before = this.looks.get(object) ?? {};
    let picture = map;
    if (typeof map === 'string' && map !== 'none') {
      picture = this.deps.pictures[map] ?? undefined;
      if (picture === undefined) throw new ToolRefusal(`${map} is not in Breatic; upload_file brings a picture of the project folder in`);
      const sizes = pageLookPictureSizes();
      const { maxPictureHeaderBytes } = this.deps.limits;
      const mapSize = await sizes.size(picture, maxPictureHeaderBytes);
      if (mapSize === null || !isSceneLookImageMediaType(`image/${mapSize.type}`)) throw new ToolRefusal(`${map} could not be read as a PNG, JPEG or WebP picture`);
      const issue = await checkLookWrite({ ownBytes, clampBytes, limits: this.deps.limits, look: before, part, map: picture, mapSize, size: (url) => sizes.size(url, maxPictureHeaderBytes) });
      if (issue !== null) {
        throw new ToolRefusal(issue.reason === 'bytes'
          ? `${map} is too large: the object's pictures would take ${issue.total} bytes, and it may take ${this.deps.limits.maxTextureBytes}. Use a smaller one`
          : 'the size of another picture on the object could not be read, so what it may still take is unknown');
      }
    }
    const set = Object.fromEntries(Object.entries({ ...rest, map: picture, color: tint?.toLowerCase() ?? tint, emissive: emissive?.toLowerCase() ?? emissive }).filter(([, value]) => value !== undefined)) as SceneLookSet;
    this.looks.set(object, { ...before, [part]: Object.fromEntries(Object.entries({ ...before[part], ...set }).filter(([, value]) => value !== null)) });
    return () => [{ type: 'look', id: object, part, set }];
  }
}

/**
 * A scale along each axis.
 * @param scale - One number for all three, or the three.
 * @returns The three.
 */
function triple(scale: number | SceneVector): SceneVector {
  return typeof scale === 'number' ? [scale, scale, scale] : scale;
}

/**
 * Say that a call changed nothing, and which change is why.
 * @param at - The place of the change.
 * @param why - Why.
 * @returns The refusal.
 */
function refusedAt(at: number, why: string): ToolRefusal {
  return new ToolRefusal(`Nothing was changed: change ${at + 1}: ${why}.`);
}

/**
 * Work out the commands a call's changes come to.
 * @param changes - The changes.
 * @param deps - What they are worked out with.
 * @returns A step for each change, and the ids of what they add.
 * @throws {ToolRefusal} When one of them cannot be made; its message names it.
 */
export async function planSceneChanges(changes: readonly SceneChange[], deps: SceneEditDeps): Promise<{ steps: SceneCommandStep[]; made: Record<string, string> }> {
  const planner = new ScenePlanner(deps);
  const steps: SceneCommandStep[] = [];
  for (const [at, asked] of changes.entries()) {
    try {
      steps.push(await planner.plan(asked, at));
    } catch (err) {
      throw err instanceof ToolRefusal ? refusedAt(at, err.message) : err;
    }
  }
  return { steps, made: planner.made };
}

/**
 * Why the scene took none of a call's changes.
 * @param at - The place of the change it did not take.
 * @param reason - What the scene said.
 * @param maxLights - How many lights it holds.
 * @returns The refusal.
 */
export function sceneRefusal(at: number, reason: SceneCommandFailure, maxLights: number): ToolRefusal {
  const why: Partial<Record<SceneCommandFailure, string>> = {
    locked: 'the object is locked, and only the user unlocks one',
    missing: 'somebody has removed the object',
    lightLimit: `a scene holds at most ${maxLights} lights`,
    lookPartLimit: `an object holds the looks of at most ${SCENE_LOOK_MAX_PARTS} parts`,
    poseBoneLimit: `a pose holds at most ${SCENE_POSE_MAX_KEYS} joints`,
    unsupported: 'the scene was made with another version of Breatic and cannot be changed here',
  };
  return refusedAt(at, why[reason] ?? 'the scene does not take these values');
}
