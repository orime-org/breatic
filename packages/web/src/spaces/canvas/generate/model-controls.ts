// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The controls only one model has (#2156, design §12).
 *
 * A panel draws its shared controls by name — ratio, resolution, duration.
 * A control only one model has is marked by a `label` in its yaml, and is
 * named on screen from the locales by its param name
 * (`canvas.generatePanel.param.<name>`); its shape comes from the
 * declaration: `values` is a row of options (a true/false pair is a switch),
 * `min`/`max` is a slider, `type: text` is a text box, `type: integer` a
 * whole-number box that may be left blank (inner#1691). The `label` is what
 * marks a param as one of these. A list of entries (`type: items`) is a list
 * editor whose rows follow the entry's `fields`. A param declared for some
 * modes only is drawn in those modes only, so every reader names the mode.
 */

import {
  CAMERA_ANGLE_AXES,
  CAMERA_ANGLE_GRID,
  appliesInMode,
  gateHolds,
  getLocale,
  isolate,
  nearestCameraAngle,
  resolveParams,
  type AngleGrid,
  type CameraAngle,
  type CameraAngleParams,
  type ItemField,
  type ModelEntry,
  type ParamDescriptor,
  modelValueName,
  switchHintText,
} from '@breatic/shared';

import type { AngleParams } from '@web/spaces/canvas/generate/angle-spheres';
import type { ParamOption } from '@web/spaces/canvas/generate/ParamOptionGroup';
import type { SliderStop } from '@web/spaces/canvas/generate/ParamSliderRow';

/**
 * Values on one line, as a settings button and its tooltip write them.
 * @param parts - The values; one that is missing or empty is left out.
 * @returns The line, each value in one piece, or an empty string.
 */
export function valuesLine(parts: readonly (string | undefined)[]): string {
  return parts.flatMap((part) => (part === undefined || part === '' ? [] : [isolate(part, getLocale())])).join(' · ');
}

/** One field of a list editor's row. */
export type ItemFieldControl =
  | { name: string; kind: 'text' }
  | { name: string; kind: 'choice'; options: ParamOption[] };

/** One control a model's own param calls for. */
export type ModelControl =
  /** `hint` says under a switch that runs another model what turning it on does. */
  | { kind: 'toggle'; name: string; hint?: string }
  /** `stack` lists the options one to a row, for long names that tell apart by their end. */
  | { kind: 'choice'; name: string; options: ParamOption[]; stack?: boolean }
  | { kind: 'range'; name: string; min: number; max: number; step: number; stops?: SliderStop[]; display?: 'percent' | 'times' }
  | { kind: 'text'; name: string }
  | { kind: 'integer'; name: string }
  | { kind: 'items'; name: string; max: number | undefined; fields: ItemFieldControl[] }
  | { kind: 'cameraAngle'; name: 'camera_angle'; params: CameraAngleParams }
  | { kind: 'lightAngle'; name: 'light_angle'; params: AngleParams }
  | {
      kind: 'swatches';
      name: string;
      options: ParamOption[];
      /** The param a colour picked by hand is written to, as the last cell. */
      custom?: string;
    }
  /** A choice of language among many, as a searchable list naming each in the user's language (inner#2082). */
  | { kind: 'languages'; name: string; options: LanguageOption[] };

/** One option of a languages control: its BCP-47 tag names it in the user's language, its label when none can. */
export interface LanguageOption extends ParamOption {
  tag?: string;
}

/** How a mini-tool's registry asks a param to be drawn (inner#1304). */
export type ParamDisplay = 'swatches' | 'swatchCustom' | 'lightAngle' | 'percent' | 'languages' | 'point' | 'stack' | 'times';

/**
 * How a pose on a sphere reads, azimuth then elevation then distance, each step
 * named by its param's `value_labels` (inner#830); a light has no distance.
 * @param specs - The model's params.
 * @param params - The pose's param names.
 * @param pose - The pose; read at the nearest step of the grid.
 * @param grid - The sphere's grid; the camera's when absent.
 * @returns One name per axis the params name.
 */
export function cameraAngleNames(
  specs: Readonly<Record<string, Pick<ParamDescriptor, 'value_labels'>>>,
  params: AngleParams,
  pose: CameraAngle,
  grid: AngleGrid = CAMERA_ANGLE_GRID,
): string[] {
  const at = nearestCameraAngle(pose, grid);
  return CAMERA_ANGLE_AXES.flatMap((axis) => {
    const name = params[axis];
    return name === undefined ? [] : [optionLabel(specs[name] ?? {}, at[axis])];
  });
}

/**
 * The params a control writes, by name.
 * @param control - One of a model's own controls.
 * @returns Its param names: three for a camera pose, two for the light sphere, one otherwise.
 */
export function controlParams(control: ModelControl): string[] {
  if (control.kind === 'cameraAngle') return CAMERA_ANGLE_AXES.map((axis) => control.params[axis]);
  if (control.kind === 'lightAngle') return [control.params.azimuth, control.params.elevation];
  return [control.name];
}

/**
 * How one value of a choice, or one step of a range, reads on screen.
 * @param spec - The param's declaration.
 * @param value - One of its values.
 * @returns The declared label, else the value with a capital first letter, in the
 *   interface language where the model catalog's words name it (inner#2384).
 */
export function optionLabel(spec: Pick<ParamDescriptor, 'value_labels'>, value: string | number): string {
  const raw = String(value);
  return modelValueName(spec.value_labels?.[raw] ?? raw.charAt(0).toUpperCase() + raw.slice(1));
}

/**
 * The steps of a range its `value_labels` name, in order along the track.
 * @param spec - The range's declaration.
 * @returns One stop per named step; empty when none is named.
 */
export function rangeStops(spec: Pick<ParamDescriptor, 'value_labels'>): SliderStop[] {
  return Object.entries(spec.value_labels ?? {})
    .map(([at, label]) => ({ value: Number(at), label: modelValueName(label) }))
    .sort((a, b) => a.value - b.value);
}

/**
 * The control one labelled panel param calls for.
 * @param name - The param name.
 * @param spec - Its declaration.
 * @param model - The model's name, which a switch's hint is translated under.
 * @returns The control, or undefined for a shape nothing here draws.
 */
function controlFor(name: string, spec: ParamDescriptor, model: string): ModelControl | undefined {
  if (spec.type === 'items') {
    const fields = Object.entries(spec.fields ?? {}).map(([field, declared]) => fieldControl(field, declared));
    return { kind: 'items', name, max: spec.max_items, fields };
  }
  if (spec.type === 'text') return { kind: 'text', name };
  if (spec.type === 'integer') return { kind: 'integer', name };
  const values = spec.values;
  if (values && values.length > 0) {
    if (values.every((v) => typeof v === 'boolean')) {
      return spec.switches_model === true && spec.description !== '' ? { kind: 'toggle', name, hint: switchHintText(model, name, spec.description ?? '') } : { kind: 'toggle', name };
    }
    const options = values
      .filter((v): v is string | number => typeof v !== 'boolean')
      .map((v) => ({ value: v, label: optionLabel(spec, v) }));
    return { kind: 'choice', name, options };
  }
  if (typeof spec.min === 'number' && typeof spec.max === 'number') {
    const stops = rangeStops(spec);
    return {
      kind: 'range',
      name,
      min: spec.min,
      max: spec.max,
      step: spec.step ?? 1,
      ...(stops.length > 0 ? { stops } : {}),
    };
  }
  return undefined;
}

/**
 * The control one field of a list entry calls for.
 * @param name - The field name.
 * @param field - Its declaration.
 * @returns A choice when it states values, else a text box.
 */
function fieldControl(name: string, field: ItemField): ItemFieldControl {
  const values = (field.values ?? []).filter((v): v is string | number => typeof v !== 'boolean');
  return values.length > 0
    ? { name, kind: 'choice', options: values.map((v) => ({ value: v, label: optionLabel({}, v) })) }
    : { name, kind: 'text' };
}

/**
 * The controls only this model has in a mode, in the order it declares them.
 * @param model - The active model.
 * @param mode - The mode the panel is in.
 * @returns One control per labelled param the panel fills in that mode.
 */
export function modelControls(model: ModelEntry, mode: string): ModelControl[] {
  const controls: ModelControl[] = [];
  for (const [name, spec] of Object.entries(model.params)) {
    if (spec.fill !== 'panel' || typeof spec.label !== 'string') continue;
    if (!appliesInMode(spec, mode)) continue;
    const control = controlFor(name, spec, model.name);
    if (control) controls.push(control);
  }
  return controls;
}

/**
 * The controls a mini-tool's panel draws for its pinned model (inner#888 §5):
 * the params the tool lists, in that order, each read from the model's own
 * declaration. A param only a mini-tool fills (`tool`) or one the generation
 * panel also fills (`panel`) is drawn; any other is left to the request.
 * The model's camera pose and the params the registry marks as the light
 * sphere are each one sphere, drawn where the first of its params is listed;
 * a param marked as swatches is a row of colours, whose last cell writes the
 * param marked as swatchCustom; a param marked as a point is left to the panel.
 * @param model - The pinned model.
 * @param keys - The params the tool lists.
 * @param display - How the registry asks a listed param to be drawn.
 * @returns One control per drawable listed param.
 */
export function controlsForKeys(
  model: ModelEntry,
  keys: readonly string[],
  display: Readonly<Record<string, ParamDisplay>> = {},
): ModelControl[] {
  const controls: ModelControl[] = [];
  const pose = model.camera_angle;
  const inPose = new Set(pose ? CAMERA_ANGLE_AXES.map((axis) => pose[axis]) : []);
  const light = keys.filter((key) => display[key] === 'lightAngle');
  const custom = keys.find((key) => display[key] === 'swatchCustom');
  for (const name of keys) {
    const spec = model.params[name];
    if (spec === undefined || (spec.fill !== 'tool' && spec.fill !== 'panel')) continue;
    if (pose && inPose.has(name)) {
      if (!controls.some((c) => c.kind === 'cameraAngle')) controls.push({ kind: 'cameraAngle', name: 'camera_angle', params: pose });
      continue;
    }
    if (display[name] === 'lightAngle') {
      const [azimuth, elevation] = light;
      if (name === azimuth && elevation !== undefined) {
        controls.push({ kind: 'lightAngle', name: 'light_angle', params: { azimuth, elevation } });
      }
      continue;
    }
    // A point is drawn on the source's waveform by the mini-tool panel itself.
    if (name === custom || display[name] === 'point') continue;
    const control = controlFor(name, spec, model.name);
    if (control?.kind === 'choice' && display[name] === 'languages') {
      /**
       * The language tag the catalog names one value by.
       * @param value - One of the param's values.
       * @returns Its tag, or undefined when it declares none.
       */
      const tagOf = (value: string | number): string | undefined => spec.value_locales?.[(spec.values ?? []).indexOf(value)];
      controls.push({
        kind: 'languages',
        name,
        options: control.options.map((option) => {
          const tag = tagOf(option.value);
          return tag === undefined ? option : { ...option, tag };
        }),
      });
    } else if (control?.kind === 'range' && display[name] === 'times') {
      controls.push({ ...control, display: 'times' });
    } else if (control?.kind === 'choice' && display[name] === 'stack') {
      controls.push({ ...control, stack: true });
    } else if (control?.kind === 'choice' && display[name] === 'swatches') {
      controls.push({ kind: 'swatches', name, options: control.options, ...(custom !== undefined && { custom }) });
    } else if (control?.kind === 'range' && display[name] === 'percent') {
      // A 0–1 value read as a whole percentage, so it names no steps of its own.
      const { stops: _stops, ...range } = control;
      controls.push({ ...range, display: 'percent' });
    } else if (control) {
      controls.push(control);
    }
  }
  return controls;
}

/**
 * What the node holds for this model's own controls, and nothing else.
 *
 * A panel hands its pickers a record built from the handful of params it
 * draws, memoised on their values; the model's own ones join that record the
 * same way, so a change to any other param does not redraw the popover.
 * @param model - The active model, or undefined before one resolves.
 * @param mode - The mode the panel is in.
 * @param params - Everything the node holds for it.
 * @returns The own controls' values, by param name.
 */
export function ownControlValues(
  model: ModelEntry | undefined,
  mode: string,
  params: Readonly<Record<string, unknown>>,
): Record<string, unknown> {
  if (!model) return {};
  const out: Record<string, unknown> = {};
  for (const control of modelControls(model, mode)) {
    for (const name of controlParams(control)) {
      if (params[name] !== undefined) out[name] = params[name];
    }
  }
  return out;
}

/**
 * Whether a control's condition holds on the values as they resolve, so it is drawn and summarised (inner#2370: Suno's
 * title, style and vocal gender belong to composing from the user's own lyrics); as the 3D dialog decides its own.
 * @param model - The active model.
 * @param control - One of its controls.
 * @param params - What the node holds for it.
 * @returns True when the control's param has no condition or the condition holds.
 */
export function conditionHolds(model: ModelEntry, control: ModelControl, params: Readonly<Record<string, unknown>>): boolean {
  const when = model.params[control.name]?.when;
  return when === undefined || gateHolds(when, resolveParams(model, params));
}

/**
 * What the model's own controls stand on, as the settings pill shows it: a
 * choice by its option's name, a range by its step's `value_labels` name or
 * else its number, a switch by its name
 * while it is on (and, given `offText`, a switch on by default by its name
 * and `offText` while it is off), a text box or a list by its name while it holds something.
 * @param model - The active model.
 * @param mode - The mode the panel is in.
 * @param params - What the node holds for it, with the model's defaults resolved in.
 * @param nameOf - A param's name on screen.
 * @param include - Which controls to summarise; all of them when absent.
 * @param named - Joins a choice's or a range's name to its value, for a
 *   summary drawn away from the controls; the value alone when absent.
 * @param offText - With `named`, what a switch that is on by default but
 *   turned off says, so the summary shows it is off.
 * @returns One part per control that has something to show, in declared order.
 */
export function ownControlSummary(
  model: ModelEntry,
  mode: string,
  params: Readonly<Record<string, unknown>>,
  nameOf: (name: string) => string,
  include?: (control: ModelControl) => boolean,
  named?: (name: string, value: string) => string,
  offText?: string,
): string[] {
  const parts: string[] = [];
  for (const control of modelControls(model, mode)) {
    if ((include && !include(control)) || !conditionHolds(model, control, params)) continue;
    const shown = params[control.name];
    if ((control.kind === 'choice' && (typeof shown === 'string' || typeof shown === 'number')) || (control.kind === 'range' && typeof shown === 'number')) {
      const value = optionLabel(model.params[control.name] ?? {}, shown);
      parts.push(named ? named(nameOf(control.name), value) : value);
    } else if (control.kind === 'toggle' && shown === true) {
      parts.push(nameOf(control.name));
    } else if (control.kind === 'toggle' && shown === false && named && offText !== undefined && model.params[control.name]?.default === true) {
      parts.push(named(nameOf(control.name), offText));
    } else if (control.kind === 'text' && typeof shown === 'string' && shown.trim() !== '') {
      parts.push(nameOf(control.name));
    } else if (control.kind === 'items' && Array.isArray(shown) && shown.length > 0) {
      parts.push(nameOf(control.name));
    }
  }
  return parts;
}

/** The settings the panel's shared controls draw under a name of their own, not under `canvas.generatePanel.param.*`. */
const SHARED_CONTROL_LABEL_KEY: Readonly<Record<string, string>> = {
  aspect_ratio: 'canvas.generatePanel.ratio',
  resolution: 'canvas.generatePanel.resolution',
  duration: 'canvas.generatePanel.duration',
  generate_audio: 'canvas.generatePanel.generateAudio',
};

/**
 * The message key of a setting's name as the generation panel shows it.
 * @param name - The setting, as its param is named.
 * @returns The key.
 * @throws {never} Never.
 */
export function paramLabelKey(name: string): string {
  return SHARED_CONTROL_LABEL_KEY[name] ?? `canvas.generatePanel.param.${name}`;
}
