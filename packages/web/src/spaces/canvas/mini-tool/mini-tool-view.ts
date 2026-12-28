// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * What a mini-tool panel shows and whether it may run (inner#888 §7), as pure
 * functions over the registry, the pinned model's catalog entry and the draft.
 */

import {
  boundsOf,
  isAdjustValueNeutral,
  parseAdjustValue,
  type ModelEntry,
  type ParamDescriptor,
} from '@breatic/shared';
import { isExpanded, sourceTooLargeToExpand, type ExpandFrame } from '@web/spaces/canvas/mini-tool/expand-frame';
import { isJoinTool, joinCrossfadeCap } from '@web/spaces/canvas/mini-tool/join';
import { keepsSourceSize } from '@web/spaces/canvas/mini-tool/output-placement';
import {
  defaultSizeTier,
  gridShapeOf,
  isModelTool,
  paramsOf,
  pickedCellsOf,
  promptOf,
  resultWithinCap,
  sizeTierOptions,
  sourceContainerAllowed,
  sourceFrameAllowed,
  tieredParamKeys,
  type MiniToolModelParam,
  type MiniToolSlot,
  type MiniToolSlotValue,
  type MiniToolSpec,
  type SizeTierOption,
} from '@breatic/shared/mini-tools';

/**
 * The params of a model tool drawn as one time on the source's waveform (inner#2370).
 * @param spec - The tool.
 * @returns Their keys, in the tool's order.
 */
export function pointParamKeys(spec: MiniToolSpec): string[] {
  return isModelTool(spec) ? spec.params.filter((param) => param.display === 'point').map((param) => param.key) : [];
}

/**
 * Where a point nobody moved stands: ten seconds before the end, or halfway through a source too short for that.
 * @param duration - The source's length in seconds.
 * @returns The time, to the tenth of a second.
 */
export function defaultPointOf(duration: number): number {
  return Math.round((duration >= 20 ? duration - 10 : duration / 2) * 10) / 10;
}

/** A crop rectangle in source pixels. */
export interface CropRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** A source's pixel size. */
export interface SourceSize {
  width: number;
  height: number;
}

/** What the source node is showing, as far as the panel needs it. */
export interface MiniToolSourceInfo {
  width?: number | undefined;
  height?: number | undefined;
  /** Seconds. */
  duration?: number | undefined;
  /** Where the source plays from. */
  url?: string | undefined;
  /** What the ledger measured the stored file at, in bytes. */
  sizeBytes?: number | undefined;
  /** The stored file's media type, as the node records it. */
  mimeType?: string | undefined;
}

/** A param chosen as an output size: its tiers on the source and the one in use. */
export interface SizeTierChoice {
  key: string;
  options: readonly SizeTierOption[];
  /** The tier the run takes; undefined when no tier is usable for the source. */
  selected: string | undefined;
}

/** Why Execute is held back, or null when it may run. */
export type MiniToolRefusal =
  | 'sourceMissing'
  | 'noUsableTier'
  | 'slotMissing'
  | 'slotTooLong'
  | 'joinTooMany'
  | 'sourceTooLong'
  | 'sourceTooLarge'
  | 'sourceFormat'
  | 'sourceFrameTooLarge'
  | 'noUsableFactor'
  | 'drawingEmpty'
  | 'adjustNeutral'
  | 'singleTile'
  | 'noTilePicked'
  | 'sourceTooLargeToExpand'
  | 'frameNotExpanded'
  | 'promptMissing'
  | 'exporting'
  | null;

/** The refusals that disable Execute; the rest let it be pressed and say why. */
export const BLOCKING_REFUSALS: ReadonlySet<MiniToolRefusal> = new Set<MiniToolRefusal>([
  'slotMissing',
  'drawingEmpty',
  'adjustNeutral',
  'singleTile',
  'noTilePicked',
  'frameNotExpanded',
  'promptMissing',
  'exporting',
]);

/** How the panel's footer states the cost. */
export type CreditMode = 'free' | 'usage' | 'estimate';

/**
 * The size tiers a model tool offers, as they fall on the source. The draft
 * holds the picked tier's label; a tier the source has outgrown is not kept.
 * @param spec - The tool.
 * @param entry - The pinned model's catalog entry.
 * @param draft - The panel's draft params.
 * @param source - The source as the panel knows it.
 * @returns One choice per tiered param; none while the source size is unknown.
 */
export function sizeTierChoices(
  spec: MiniToolSpec,
  entry: ModelEntry | undefined,
  draft: Readonly<Record<string, unknown>>,
  source: MiniToolSourceInfo,
): SizeTierChoice[] {
  if (!isModelTool(spec) || source.width === undefined || source.height === undefined) return [];
  const size = { width: source.width, height: source.height };
  return paramsOf(spec, draft).flatMap((param) => {
    if (param.sizeTiers === undefined) return [];
    const options = sizeTierOptions(param.sizeTiers, size, entry?.params[param.key]);
    const picked = draft[param.key];
    const usable = options.some((option) => option.usable && option.label === picked);
    return [{ key: param.key, options, selected: usable ? (picked as string) : defaultSizeTier(options) }];
  });
}

/**
 * The params a run is sent: a model tool's listed params on the pinned model's
 * defaults with the draft on top, a size tier sent as the megapixels it comes
 * to on the source and a point nobody moved where the panel shows it; a local
 * tool's draft, with a range nobody dragged sent as the whole clip the panel
 * shows it as.
 * @param spec - The tool.
 * @param entry - The pinned model's catalog entry, for a model tool.
 * @param draft - The panel's draft params.
 * @param source - The source as the panel knows it.
 * @param tiers - The size tiers as they fall on the source.
 * @param slots - The draft slots; a param the panel hides while a slot is filled is not sent.
 * @returns The params by key.
 */
export function resolvedParams(
  spec: MiniToolSpec,
  entry: ModelEntry | undefined,
  draft: Readonly<Record<string, unknown>>,
  source: MiniToolSourceInfo = {},
  tiers: readonly SizeTierChoice[] = sizeTierChoices(spec, entry, draft, source),
  slots: MiniToolSlots = {},
): Record<string, unknown> {
  if (!isModelTool(spec)) {
    const out: Record<string, unknown> = { ...draft };
    for (const param of spec.params) {
      if (param.kind === 'range' && out[param.key] == null && source.duration !== undefined) {
        out[param.key] = { start: 0, end: source.duration };
      }
      // A join's crossfade is held to what its clips take, so the run is sent
      // what the slider shows.
      const cap = param.kind === 'number' ? joinCrossfadeCap(spec, param, slots) : undefined;
      if (cap !== undefined && typeof out[param.key] === 'number' && (out[param.key] as number) > cap) out[param.key] = cap;
    }
    return out;
  }
  const tierOf = new Map(tiers.map((choice) => [choice.key, choice]));
  const hidden = new Set(hiddenParams(spec, slots));
  const out: Record<string, unknown> = {};
  // The way the user picked travels with the run, the default one until they pick (inner#2082), and its own settings
  // are the ones sent (inner#2441).
  const variant = spec.variant;
  const way = variant === undefined
    ? {}
    : { [variant.key]: variant.options.some((option) => option.value === draft[variant.key]) ? draft[variant.key] : variant.default };
  for (const param of paramsOf(spec, draft)) {
    if (hidden.has(param.key)) continue;
    if (param.sizeTiers !== undefined) {
      const choice = tierOf.get(param.key);
      const tier = choice?.options.find((option) => option.label === choice.selected);
      if (tier !== undefined) out[param.key] = tier.megapixels;
      continue;
    }
    const value = fittingValue(entry?.params[param.key], param.key in draft ? draft[param.key] : (param.default ?? entry?.params[param.key]?.default), source);
    const most = sharedCapOf(param, entry?.params[param.key]?.max, slots);
    if (typeof value === 'number' && most !== undefined) out[param.key] = Math.min(value, most);
    else if (value !== undefined && value !== null) out[param.key] = value;
    else if (param.display === 'point' && source.duration !== undefined) out[param.key] = defaultPointOf(source.duration);
  }
  // A number whose range another setting decides is sent within it, as its slider shows it (inner#2496).
  for (const [key, value] of Object.entries(out)) {
    const declared = entry?.params[key];
    if (typeof value !== 'number' || (declared?.bounds === undefined && declared?.max_result_pixels === undefined)) continue;
    const { min = value, max = value } = rangeOf(declared, out, source);
    out[key] = Math.min(Math.max(value, min), max);
  }
  return { ...out, ...way };
}

/**
 * The range a number param slides over on this source: its own under the other settings, ending at the last step whose
 * result is within the model's pixel cap, past which the model enlarges by less than was picked (inner#2496).
 * @param declared - The param's catalog declaration.
 * @param params - The run's params.
 * @param source - The source as the panel knows it.
 * @returns The range; an end the catalog does not give is left out.
 */
export function rangeOf(declared: ParamDescriptor, params: Readonly<Record<string, unknown>>, source: MiniToolSourceInfo): { min?: number; max?: number } {
  const range = boundsOf(declared, params);
  const { max_result_pixels: cap, step } = declared;
  const { min, max } = range;
  if (cap === undefined || step === undefined || min === undefined || max === undefined || source.width === undefined || source.height === undefined) return range;
  const most = Math.sqrt(cap / (source.width * source.height));
  return { min, max: Math.min(max, min + Math.max(0, Math.floor((most - min) / step)) * step) };
}

/** The draft slots, by slot key. */
type MiniToolSlots = Readonly<Record<string, MiniToolSlotValue | readonly MiniToolSlotValue[] | undefined>>;

/**
 * The most a count that shares its cap with a slot's picks can be now (inner#2467).
 * @param param - The tool's param.
 * @param max - The param's maximum in the catalog.
 * @param slots - The draft slots.
 * @returns The maximum less the picks, or undefined when the param shares it with no slot.
 */
export function sharedCapOf(param: MiniToolModelParam, max: number | undefined, slots: MiniToolSlots): number | undefined {
  if (param.sharesCap === undefined || max === undefined) return undefined;
  const held = slots[param.sharesCap];
  return max - (Array.isArray(held) ? held.length : held === undefined ? 0 : 1);
}

/**
 * Whether a slot holds anything.
 * @param held - What the draft holds for it.
 * @returns True when it holds a pick.
 */
export function slotFilled(held: MiniToolSlotValue | readonly MiniToolSlotValue[] | undefined): boolean {
  return held !== undefined && !(Array.isArray(held) && held.length === 0);
}

/**
 * The params the panel hides, and the run does not send, while the slot the
 * tool names holds a pick.
 * @param spec - The tool.
 * @param slots - The draft slots.
 * @returns The hidden param keys.
 */
export function hiddenParams(spec: MiniToolSpec, slots: MiniToolSlots): readonly string[] {
  const rule = spec.panel?.whenSlotFilled;
  return rule !== undefined && slotFilled(slots[rule.slot]) ? rule.hide : [];
}

/**
 * Whether a slot may stay empty: the tool does not require it and its yaml
 * param says `optional`.
 * @param slot - The slot.
 * @param entry - The pinned model's catalog entry.
 * @returns True when the run goes without it.
 */
export function slotOptional(slot: MiniToolSlot, entry: ModelEntry | undefined): boolean {
  return slot.required !== true && entry?.params[slot.param]?.optional === true;
}

/**
 * Whether the run must carry a prompt: the picked way draws a prompt box and
 * its pinned model takes one.
 * @param spec - The tool.
 * @param entry - The pinned model's catalog entry.
 * @param params - The run's params, which choose among a tool's ways.
 * @returns True when an empty prompt holds Execute back.
 */
export function promptRequired(spec: MiniToolSpec, entry: ModelEntry | undefined, params: Readonly<Record<string, unknown>> = {}): boolean {
  const box = promptOf(spec, params);
  return box !== undefined && box.defaultText === undefined && entry?.takes_prompt === true;
}

/**
 * The value a capped factor is sent at: the picked one while its result fits the model's pixel cap on the source,
 * otherwise the largest that fits, as a picked output size gives way to one that fits (inner#2441).
 * @param declared - The param's catalog declaration.
 * @param value - The picked value.
 * @param source - The source as the panel knows it.
 * @returns The value to send; the picked one when no declared value fits.
 */
function fittingValue(declared: ParamDescriptor | undefined, value: unknown, source: MiniToolSourceInfo): unknown {
  if (resultWithinCap(declared, value, source)) return value;
  return (declared?.values ?? []).filter((candidate) => resultWithinCap(declared, candidate, source)).at(-1) ?? value;
}

/**
 * The values of each param the picked way offers that would enlarge the
 * source past the model's pixel cap (inner#2441), which the panel greys out.
 * @param spec - The tool.
 * @param entry - The pinned model's catalog entry.
 * @param params - The run's params, which choose among a tool's ways.
 * @param source - The source as the panel knows it.
 * @returns The blocked values by param key; a param with none is left out.
 */
export function blockedValuesOf(
  spec: MiniToolSpec,
  entry: ModelEntry | undefined,
  params: Readonly<Record<string, unknown>>,
  source: MiniToolSourceInfo,
): Record<string, unknown[]> {
  if (!isModelTool(spec)) return {};
  const out: Record<string, unknown[]> = {};
  for (const { key } of paramsOf(spec, params)) {
    const declared = entry?.params[key];
    const blocked = (declared?.values ?? []).filter((value) => !resultWithinCap(declared, value, source));
    if (blocked.length > 0) out[key] = blocked;
  }
  return out;
}

/**
 * The total length a `many` slot is over, when its picks add up past the
 * pinned model's `max_total_duration`. Picks whose length is unknown are not
 * counted; the model answers for them.
 * @param spec - The tool.
 * @param entry - The pinned model's catalog entry.
 * @param slots - The draft slots.
 * @returns The cap in seconds that is exceeded, or null.
 */
export function slotLengthCap(
  spec: MiniToolSpec,
  entry: ModelEntry | undefined,
  slots: MiniToolSlots,
): number | null {
  for (const slot of spec.slots) {
    const cap = entry?.params[slot.param]?.max_total_duration;
    const held = slots[slot.key];
    if (cap === undefined || !Array.isArray(held)) continue;
    const total = (held as readonly MiniToolSlotValue[]).reduce((sum, pick) => sum + (pick.duration ?? 0), 0);
    if (total > cap) return cap;
  }
  return null;
}

/**
 * Whether a tool lays its result out in the source's pixels: the expand's
 * frame and the grid's tiles. Its size arrives with the source's metadata, or
 * from the shown picture when the node records none.
 * @param spec - The tool.
 * @returns True when the result needs the source's pixel size.
 */
export function laysOutInSourcePixels(spec: MiniToolSpec): boolean {
  return spec.expand !== undefined || spec.outputLayout === 'grid';
}

/**
 * Whether the panel reads the size of the picture the node shows when the
 * node's data does not carry it: the tool measures something on the source,
 * or the server takes its ratio from the size the request says.
 * @param spec - The tool.
 * @returns True when the shown size is read.
 */
export function readsShownSize(spec: MiniToolSpec): boolean {
  return (
    tieredParamKeys(spec).length > 0 ||
    spec.drawing !== undefined ||
    laysOutInSourcePixels(spec) ||
    keepsSourceSize(spec) ||
    spec.sourceAspectParam !== undefined
  );
}

/**
 * Why Execute is held back right now.
 * @param input - What the panel knows.
 * @param input.spec - The tool.
 * @param input.entry - The pinned model's catalog entry, for a model tool.
 * @param input.prompt - The draft prompt.
 * @param input.slots - The draft slots.
 * @param input.sourceShown - Whether the source node is showing its media.
 * @param input.source - The source as the panel knows it.
 * @param input.tiers - The size tiers as they fall on the source.
 * @param input.exporting - Whether a press of this tool is still under way: making its file or
 *   images in the browser, or waiting for the server's answer.
 * @param input.inked - Whether a drawing tool's drawing leaves any ink.
 * @param input.params - The draft params.
 * @param input.expandFrame - An expand tool's frame.
 * @param input.join - A join's list and cap.
 * @param input.join.clips - How many clips its list holds, the first included.
 * @param input.join.cap - The most clips it takes.
 * @returns The first reason in the order the user would fix them, or null.
 */
export function miniToolRefusal(input: {
  spec: MiniToolSpec;
  entry: ModelEntry | undefined;
  prompt: string;
  slots: MiniToolSlots;
  sourceShown: boolean;
  source?: MiniToolSourceInfo;
  tiers?: readonly SizeTierChoice[];
  exporting: boolean;
  inked?: boolean;
  params?: Readonly<Record<string, unknown>>;
  expandFrame?: ExpandFrame;
  /** A join's whole list, its first clip included, and the most clips `/canvas/limits` lets it take. */
  join?: { readonly clips: number; readonly cap: number };
}): MiniToolRefusal {
  const { spec, entry, prompt, slots, sourceShown, source = {}, exporting, params = {} } = input;
  if (exporting) return 'exporting';
  if (!sourceShown) return 'sourceMissing';
  // A range or a point is measured on the source's length, which arrives with its metadata.
  const measuresLength = isModelTool(spec) ? pointParamKeys(spec).length > 0 : spec.params.some((param) => param.kind === 'range');
  if (measuresLength && source.duration === undefined) return 'sourceMissing';
  // A size tier is measured on the source's pixel size, which arrives the same way.
  if (tieredParamKeys(spec, params).length > 0) {
    const choices = input.tiers ?? sizeTierChoices(spec, entry, params, source);
    if (choices.length === 0) return 'sourceMissing';
    if (choices.some((choice) => choice.selected === undefined)) return 'noUsableTier';
  }
  for (const slot of spec.slots) {
    if (!slotFilled(slots[slot.key]) && !slotOptional(slot, entry)) return 'slotMissing';
  }
  if (slotLengthCap(spec, entry, slots) !== null) return 'slotTooLong';
  // A selection past the cap opens the panel holding every clip it picked.
  if (isJoinTool(spec) && input.join !== undefined && input.join.clips > input.join.cap) return 'joinTooMany';
  const limit = sourceLimitOf(spec, entry, source);
  if (limit !== null) return limit.kind === 'duration' ? 'sourceTooLong' : 'sourceTooLarge';
  if (isModelTool(spec) && !sourceContainerAllowed(entry?.params[spec.sourceParam], source.mimeType)) return 'sourceFormat';
  if (isModelTool(spec) && !sourceFrameAllowed(entry?.params[spec.sourceParam], source)) return 'sourceFrameTooLarge';
  // A factor is held to the model's pixel cap on the source; only a source no factor fits is refused (inner#2441).
  if (isModelTool(spec) && paramsOf(spec, params).some(({ key }) => !resultWithinCap(entry?.params[key], fittingValue(entry?.params[key], params[key] ?? entry?.params[key]?.default, source), source))) {
    return 'noUsableFactor';
  }
  if (spec.drawing !== undefined && input.inked !== true) return 'drawingEmpty';
  if (laysOutInSourcePixels(spec) && (source.width === undefined || source.height === undefined)) return 'sourceMissing';
  if (spec.expand !== undefined && source.width !== undefined && source.height !== undefined) {
    const cap = expandCapOf(entry);
    if (sourceTooLargeToExpand({ width: source.width, height: source.height }, cap)) return 'sourceTooLargeToExpand';
    if (input.expandFrame === undefined || !isExpanded(input.expandFrame, { width: source.width, height: source.height })) {
      return 'frameNotExpanded';
    }
  }
  // Every slider at zero changes nothing.
  const adjust = isModelTool(spec) ? undefined : spec.params.find((param) => param.kind === 'adjust');
  if (adjust !== undefined && isAdjustValueNeutral(parseAdjustValue(params[adjust.key]))) return 'adjustNeutral';
  // A grid of one cell leaves nothing cut; a grid with no cell picked makes nothing.
  const shape = gridShapeOf(spec, params);
  if (shape !== null && shape.rows * shape.cols <= 1) return 'singleTile';
  if (pickedCellsOf(spec, params)?.length === 0) return 'noTilePicked';
  if (promptRequired(spec, entry, params) && prompt.trim() === '') return 'promptMissing';
  return null;
}

/**
 * The pinned model's ceiling a model tool's source is past (inner#1305 §7.3):
 * the length or the size its source param declares in the catalog. A source
 * whose length or size is not known is not held back; the model answers for it.
 * @param spec - The tool.
 * @param entry - The pinned model's catalog entry, undefined before the catalog is read.
 * @param source - What the panel knows of the source.
 * @returns Which ceiling is passed and its value, or null when none is.
 */
export function sourceLimitOf(
  spec: MiniToolSpec,
  entry: ModelEntry | undefined,
  source: MiniToolSourceInfo,
): { kind: 'duration' | 'bytes'; limit: number } | null {
  if (!isModelTool(spec)) return null;
  const declared = entry?.params[spec.sourceParam];
  const maxSeconds = declared?.max_total_duration;
  if (maxSeconds !== undefined && source.duration !== undefined && source.duration > maxSeconds) {
    return { kind: 'duration', limit: maxSeconds };
  }
  const maxBytes = declared?.max_bytes;
  if (maxBytes !== undefined && source.sizeBytes !== undefined && source.sizeBytes > maxBytes) {
    return { kind: 'bytes', limit: maxBytes };
  }
  return null;
}

/**
 * The expand frame's long-side cap in source pixels, from the pinned model's
 * catalog entry.
 * @param entry - The entry, undefined before the catalog is read.
 * @param entry.max_output_side - The model's longest output side, when it has one.
 * @returns The cap, unbounded for a model that sets none.
 * @throws {never} Never.
 */
export function expandCapOf(entry: { max_output_side?: number } | undefined): number {
  return entry?.max_output_side ?? Infinity;
}

/**
 * Whether a press makes something in the browser before the run: a browser
 * tool's file, or a drawing tool's images. The panel shows the press as under
 * way for that stretch, and the Space keeps the whole press as an operation
 * until it resolves.
 * @param spec - The tool.
 * @returns True when the press exports first.
 */
export function exportsBeforeRun(spec: MiniToolSpec): boolean {
  return spec.run.kind === 'browser' || spec.drawing !== undefined || spec.expand !== undefined;
}

/**
 * How the footer states the cost: a browser tool is free, a container tool is
 * billed on what it used, a model tool shows the yaml estimate.
 * @param spec - The tool.
 * @returns The mode.
 */
export function creditMode(spec: MiniToolSpec): CreditMode {
  if (spec.run.kind === 'browser') return 'free';
  if (spec.run.kind === 'container') return 'usage';
  return 'estimate';
}

/**
 * The width-to-height ratio an aspect choice locks the crop to.
 * @param aspect - `free`, `original` or `a:b`.
 * @param source - The source's size.
 * @returns The ratio, or null when free.
 */
export function aspectRatioOf(aspect: unknown, source: SourceSize): number | null {
  if (aspect === 'original') return source.width / source.height;
  if (typeof aspect !== 'string') return null;
  const match = /^(\d+):(\d+)$/.exec(aspect);
  if (match === null) return null;
  return Number(match[1]) / Number(match[2]);
}

/**
 * The largest rectangle of a ratio, centred in the source.
 * @param ratio - Width over height.
 * @param source - The source's size.
 * @returns The rectangle in whole pixels.
 */
export function rectForAspect(ratio: number, source: SourceSize): CropRect {
  const w = Math.min(source.width, Math.round(source.height * ratio));
  const h = Math.min(source.height, Math.round(w / ratio));
  return {
    x: Math.round((source.width - w) / 2),
    y: Math.round((source.height - h) / 2),
    w,
    h,
  };
}

/**
 * The rectangle after the user types one side: a locked ratio moves the
 * other side, and the rectangle is kept inside the source from where it
 * starts.
 * @param rect - The rectangle now.
 * @param side - Which side was typed.
 * @param value - The typed size.
 * @param ratio - The locked ratio, or null when free.
 * @param source - The source's size.
 * @returns The new rectangle.
 */
export function setRectSide(
  rect: CropRect,
  side: 'w' | 'h',
  value: number,
  ratio: number | null,
  source: SourceSize,
): CropRect {
  const roomW = source.width - rect.x;
  const roomH = source.height - rect.y;
  const typed = Math.max(1, Math.round(value));
  if (ratio === null) {
    return side === 'w'
      ? { ...rect, w: Math.min(typed, roomW) }
      : { ...rect, h: Math.min(typed, roomH) };
  }
  let w = side === 'w' ? typed : typed * ratio;
  let h = side === 'h' ? typed : typed / ratio;
  const shrink = Math.min(1, roomW / w, roomH / h);
  w = Math.max(1, Math.round(w * shrink));
  h = Math.max(1, Math.round(h * shrink));
  return { ...rect, w, h };
}
