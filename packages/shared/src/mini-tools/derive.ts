// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * What the web, the server and the worker read off the registry (inner#888
 * §5). Pure functions over {@link MINI_TOOLS}, so nothing here is a second
 * copy of a declaration.
 */

import { defaultAdjustValue } from "@shared/adjust-value.js";
import { extractPromptText } from "@shared/agent/extract-prompt.js";
import { defaultDynamicsValue } from "@shared/audio-dynamics.js";
import { defaultEqValue } from "@shared/audio-eq.js";
import { MINI_TOOLS } from "@shared/mini-tools/tools.js";
import type {
  MiniToolModelParam,
  MiniToolOutput,
  MiniToolParam,
  MiniToolPrompt,
  MiniToolSpec,
  MiniToolVariantOption,
  ModelToolSpec,
  SizeTier,
} from "@shared/mini-tools/types.js";
import type { EstimateInput } from "@shared/pricing/prepare.js";
import type { ModelCatalog, ModelEntry, ParamDescriptor } from "@shared/types/model-catalog.js";
import { paramValueAllowed } from "@shared/types/param-values.js";
import { extensionOfMediaType } from "@shared/upload/media-type.js";

/** One piece of media picked into a slot. */
export interface MiniToolSlotValue {
  readonly url: string;
  readonly cover?: string;
  /** Seconds, when the medium has a length. */
  readonly duration?: number;
  /**
   * The canvas node it was picked from and that node's name (inner#1825):
   * the browser's draft wires and orders by them, and the request leaves them out.
   */
  readonly nodeId?: string;
  readonly name?: string;
  /** A picked video's selected presentation version, which says whether it is transparent (inner#2261). */
  readonly presentationRef?: { readonly toolInputId: string; readonly planSha256: string };
}

/** What a run was started with: the panel's draft at the moment Execute was pressed. */
export interface MiniToolSnapshot {
  readonly params: Readonly<Record<string, unknown>>;
  readonly prompt: string;
  readonly source: { readonly url: string; readonly duration?: number; readonly width?: number; readonly height?: number; readonly presentationRef?: { readonly toolInputId: string; readonly planSha256: string } };
  readonly slots: Readonly<Record<string, MiniToolSlotValue | readonly MiniToolSlotValue[] | undefined>>;
  /**
   * Where what the user drew was uploaded: a mask tool's mask, sent beside
   * the source, or a sketch tool's composite, sent in place of it.
   */
  readonly drawing?: { readonly mask: string } | { readonly image: string };
  /** Where an expand tool's padded picture and its mask were uploaded. */
  readonly expand?: { readonly image: string; readonly mask: string };
}

const BY_ID = new Map(MINI_TOOLS.map((tool) => [tool.id, tool]));

/**
 * The tool declared under an id.
 * @param id - The tool id.
 * @returns The declaration, or undefined for an id the registry does not hold.
 */
export function miniToolById(id: string): MiniToolSpec | undefined {
  return BY_ID.get(id);
}

/**
 * The tools a node of this type offers, in submenu order.
 * @param type - The node's type.
 * @returns The tools whose source is that type and that are not retired; empty for every other kind.
 */
export function miniToolsFor(type: string): readonly MiniToolSpec[] {
  return MINI_TOOLS.filter((tool) => tool.source === type && tool.retired !== true);
}

/**
 * The catalog entry with this name, in whichever modality bucket holds it.
 * @param catalog - The model catalog.
 * @param name - The model name.
 * @returns The entry, or undefined when the catalog does not serve it.
 */
export function catalogEntryOf(catalog: ModelCatalog, name: string): ModelEntry | undefined {
  for (const bucket of [catalog.image, catalog.video, catalog.audio, catalog.tts, catalog.three_d]) {
    const entry = bucket.find((model) => model.name === name);
    if (entry !== undefined) return entry;
  }
  return undefined;
}

/**
 * The tools a node of this type can open now: every browser and container
 * tool, and the model tools whose pinned model the catalog serves.
 * @param type - The node's type.
 * @param catalog - The model catalog, or undefined before it has loaded.
 * @returns The tools in submenu order.
 */
export function servedMiniToolsFor(type: string, catalog: ModelCatalog | undefined): readonly MiniToolSpec[] {
  return miniToolsFor(type).filter((tool) => {
    if (!isModelTool(tool)) return true;
    return catalog !== undefined && catalogEntryOf(catalog, tool.run.model) !== undefined;
  });
}

/**
 * Whether a tool runs on a pinned catalog model.
 * @param spec - The tool.
 * @returns True for a model tool.
 */
export function isModelTool(spec: MiniToolSpec): spec is ModelToolSpec {
  return spec.run.kind === "model";
}

/**
 * The model a model tool's run is pinned to and the results it makes, for the way the run's params chose: the
 * tool's own on a tool that offers no choice, and the default option's when the params choose none.
 * @param spec - The tool.
 * @param params - The run's params.
 * @returns The model and the results.
 */
export function modelRunOf(spec: ModelToolSpec, params: Readonly<Record<string, unknown>>): { model: string; outputs: readonly MiniToolOutput[] } {
  const chosen = chosenWayOf(spec, params);
  return chosen === undefined ? { model: spec.run.model, outputs: spec.outputs } : { model: chosen.model, outputs: chosen.outputs };
}

/**
 * The way a model tool's params picked, or its default way when the params name none it offers.
 * @param spec - The tool.
 * @param params - The run's params.
 * @returns The way, or undefined for a tool that offers no ways.
 */
function chosenWayOf(spec: ModelToolSpec, params: Readonly<Record<string, unknown>>): MiniToolVariantOption | undefined {
  const variant = spec.variant;
  return variant?.options.find((option) => option.value === params[variant.key])
    ?? variant?.options.find((option) => option.value === variant.default);
}

/**
 * The settings a model tool shows and sends for the way its params picked (inner#2441): the way's own, or the tool's.
 * @param spec - The tool.
 * @param params - The run's params, which choose among a tool's ways to run.
 * @returns The settings.
 */
export function paramsOf(spec: ModelToolSpec, params: Readonly<Record<string, unknown>> = {}): readonly MiniToolModelParam[] {
  return chosenWayOf(spec, params)?.params ?? spec.params;
}

/**
 * The prompt box a tool shows and sends for the way its params picked (inner#2441): the way's own, or the tool's.
 * @param spec - The tool.
 * @param params - The run's params, which choose among a tool's ways to run.
 * @returns The prompt box, or undefined when the run takes none.
 */
export function promptOf(spec: MiniToolSpec, params: Readonly<Record<string, unknown>> = {}): MiniToolPrompt | undefined {
  return (isModelTool(spec) ? chosenWayOf(spec, params)?.prompt : undefined) ?? spec.prompt;
}

/**
 * The hint a prompt box shows for the settings picked.
 * @param box - The prompt box.
 * @param params - The run's params.
 * @returns The message key.
 */
export function placeholderKeyOf(box: MiniToolPrompt, params: Readonly<Record<string, unknown>>): string {
  const by = box.placeholderBy;
  const value = by === undefined ? undefined : params[by.param];
  return (typeof value === "string" ? by?.keys[value] : undefined) ?? box.placeholderKey;
}

/**
 * The line the panel shows under the settings: the picked way's own, or the tool's.
 * @param spec - The tool.
 * @param params - The run's params, which choose among a tool's ways to run.
 * @returns The message key, or undefined when there is none.
 */
export function noteKeyOf(spec: MiniToolSpec, params: Readonly<Record<string, unknown>> = {}): string | undefined {
  return (isModelTool(spec) ? chosenWayOf(spec, params)?.noteKey : undefined) ?? spec.noteKey;
}

/**
 * The param a tool's chosen way to run is sent under.
 * @param spec - The tool.
 * @returns The key, or undefined for a tool that offers no choice.
 */
export function variantKeyOf(spec: MiniToolSpec): string | undefined {
  return isModelTool(spec) ? spec.variant?.key : undefined;
}

/**
 * Whose limit a refused source met, as the messages that say it take it: the way picked, where another way of the tool
 * may take the source (inner#2496), else the tool.
 * @param spec - The tool.
 * @returns The `by` of the `sourceTooLong`, `sourceTooLarge`, `sourceFormat` and `sourceFrameTooLarge` messages.
 */
export function sourceLimitBy(spec: MiniToolSpec): "way" | "tool" {
  return variantKeyOf(spec) === undefined ? "tool" : "way";
}

/**
 * The catalog model a model tool's run is pinned to.
 * @param spec - The tool.
 * @param params - The run's params, which choose among a tool's ways to run.
 * @returns The model name, or undefined for a browser or container tool.
 */
export function modelOf(spec: MiniToolSpec, params: Readonly<Record<string, unknown>> = {}): string | undefined {
  return isModelTool(spec) ? modelRunOf(spec, params).model : undefined;
}

/**
 * The yaml params a model tool's panel exposes: the only keys its draft,
 * request body and validation accept.
 * @param spec - The tool.
 * @param params - The run's params, which choose among a tool's ways to run.
 * @returns The keys, empty for a browser or container tool.
 */
export function toolParamKeys(spec: MiniToolSpec, params: Readonly<Record<string, unknown>> = {}): readonly string[] {
  if (!isModelTool(spec)) return [];
  const keys = paramsOf(spec, params).map((param) => param.key);
  return spec.variant === undefined ? keys : [...keys, spec.variant.key];
}

/**
 * Every media param a tool fills on its pinned model: the source, each slot's
 * param, and a mask tool's mask.
 * @param spec - The tool.
 * @returns The yaml param names, source first.
 */
export function toolFilledParams(spec: MiniToolSpec): string[] {
  const mask = spec.drawing?.kind === "mask" ? [spec.drawing.maskParam] : [];
  const expandMask = spec.expand === undefined ? [] : [spec.expand.maskParam];
  return [spec.sourceParam, ...spec.slots.map((slot) => slot.param), ...mask, ...expandMask];
}

/** No turn and no flip: the picture as it is, the orientation param's default. */
export const UPRIGHT: Readonly<{ turns: number; flipX: boolean; flipY: boolean }> = Object.freeze({
  turns: 0,
  flipX: false,
  flipY: false,
});

/**
 * The starting value of one declared param.
 * @param param - The param.
 * @returns Its default; null for a rectangle or range that waits on the source's size.
 */
function defaultOf(param: MiniToolParam): unknown {
  switch (param.kind) {
    case "number":
    case "enum":
      return param.default;
    case "rect":
    case "range":
      return null;
    case "adjust":
      return { ...defaultAdjustValue };
    case "orient":
      return { ...UPRIGHT };
    case "cells":
      return [];
    case "toggle":
      return param.default;
    case "eq":
      return { ...defaultEqValue, gains: [...defaultEqValue.gains] };
    case "dynamics":
      return { ...defaultDynamicsValue };
  }
}

/**
 * The panel label of a browser or container tool's param. A model tool's
 * params are labelled as the generation panel labels them.
 * @param key - The param's key.
 * @returns The message key.
 */
export function localParamLabelKey(key: string): string {
  return `canvas.miniTool.param.${key}.label`;
}

/**
 * A browser or container tool's starting params. A model tool's draft is
 * resolved from its catalog entry when the panel opens, so it starts empty.
 * @param spec - The tool.
 * @returns The params keyed by name.
 */
export function defaultParamsOf(spec: MiniToolSpec): Record<string, unknown> {
  if (isModelTool(spec)) return {};
  return Object.fromEntries(spec.params.map((param) => [param.key, defaultOf(param)]));
}

/** One size tier as it falls on a source. */
export interface SizeTierOption {
  readonly label: string;
  readonly width: number;
  readonly height: number;
  /** What the run is sent, to two decimals. */
  readonly megapixels: number;
  /** False when the tier would not enlarge the source or passes the model's ceiling. */
  readonly usable: boolean;
}

/** The tier picked when the user has not chosen one. */
const DEFAULT_SIZE_TIER = "4K";

/**
 * Each tier's output on a source: the area of its long edge scaled to the
 * tier's, the short edge keeping the source's proportion, asked for in whole
 * megapixels rounded up (the upscaler takes no fraction, inner#2397), and the
 * size those megapixels make.
 * @param tiers - The param's tiers.
 * @param source - The source's pixel size.
 * @param source.width - Its width.
 * @param source.height - Its height.
 * @param declared - The pinned model's declaration of the param, whose range the
 * server holds every run to.
 * @returns One option per tier, in order.
 */
export function sizeTierOptions(
  tiers: readonly SizeTier[],
  source: { width: number; height: number },
  declared: Pick<ParamDescriptor, "values" | "min" | "max" | "type"> | undefined,
): SizeTierOption[] {
  const long = Math.max(source.width, source.height);
  return tiers.map((tier) => {
    const scale = tier.longEdge / long;
    const megapixels = Math.ceil((Math.round(source.width * scale) * Math.round(source.height * scale)) / 1_000_000);
    const made = Math.sqrt((megapixels * 1_000_000) / (source.width * source.height));
    const width = Math.round(source.width * made);
    const height = Math.round(source.height * made);
    const usable = tier.longEdge > long && paramValueAllowed(declared ?? {}, megapixels);
    return { label: tier.label, width, height, megapixels, usable };
  });
}

/**
 * The params a tool measures as output sizes on its source.
 * @param spec - The tool.
 * @param params - The run's params, which choose among a tool's ways to run.
 * @returns Their keys; empty for a tool with none.
 */
export function tieredParamKeys(spec: MiniToolSpec, params: Readonly<Record<string, unknown>> = {}): string[] {
  return isModelTool(spec) ? paramsOf(spec, params).filter((param) => param.sizeTiers !== undefined).map((param) => param.key) : [];
}

/**
 * The tier a run takes when the user has not picked one: 4K when it can be
 * used, otherwise the first that can.
 * @param options - The tiers on the source.
 * @returns The tier's label, or undefined when none enlarges the source.
 */
export function defaultSizeTier(options: readonly SizeTierOption[]): string | undefined {
  const usable = options.filter((option) => option.usable);
  return (usable.find((option) => option.label === DEFAULT_SIZE_TIER) ?? usable[0])?.label;
}

/**
 * Durations of the picked media, when every one is known.
 * @param values - The media a param carries.
 * @returns Their lengths in order, or undefined while any is unknown.
 */
function knownDurations(values: readonly MiniToolSlotValue[]): number[] | undefined {
  const lengths = values.map((value) => value.duration);
  return lengths.every((length): length is number => length !== undefined) ? lengths : undefined;
}

/**
 * The prompt a run is sent: an empty one on a tool that has its own is sent as that one, and a tool's preamble goes
 * before whatever the user wrote.
 * @param spec - The tool.
 * @param typed - What the user wrote.
 * @param params - The run's params, which choose the way's prompt box.
 * @returns The prompt, before the worker cleans it.
 * @throws {never} Never.
 */
export function miniToolPrompt(spec: MiniToolSpec, typed: string, params: Readonly<Record<string, unknown>> = {}): string {
  const box = promptOf(spec, params);
  if (box === undefined) return "";
  const empty = typed.trim() === "";
  if (box.preamble !== undefined) return empty ? box.preamble : `${box.preamble} Also: ${typed.trim()}`;
  return empty && box.defaultText !== undefined ? box.defaultText : typed;
}

/**
 * The estimate input of one run: the draft params first, then the source and
 * every filled slot written under the model params they fill. A sketch's
 * composite stands in for the source and a mask fills the mask param; an
 * expand's padded picture stands in for the source beside its mask.
 * @param spec - The tool.
 * @param snapshot - What the run reads, its prompt as the user typed it.
 * @returns The run as set up, which `prepareRunParams` prepares for the pinned model.
 */
export function miniToolEstimateInput(spec: MiniToolSpec, snapshot: MiniToolSnapshot): EstimateInput {
  const drawing = snapshot.drawing;
  const sourceUrl = drawing !== undefined && "image" in drawing ? drawing.image : snapshot.source.url;
  // The way a tool was chosen to run picks its model; it is no param of that model (inner#2082).
  const { [variantKeyOf(spec) ?? "\u0000"]: _variant, ...modelParams } = snapshot.params;
  const params: Record<string, unknown> = {
    ...modelParams,
    [spec.sourceParam]: spec.sourceMany ? [sourceUrl] : sourceUrl,
  };
  const durations: Record<string, readonly number[]> = {};
  const sourceLength = knownDurations([snapshot.source]);
  if (sourceLength) durations[spec.sourceParam] = sourceLength;
  const { width, height } = snapshot.source;
  for (const slot of spec.slots) {
    const filled = snapshot.slots[slot.key];
    if (filled === undefined) continue;
    const list = Array.isArray(filled) ? (filled as readonly MiniToolSlotValue[]) : [filled as MiniToolSlotValue];
    params[slot.param] = slot.many ? list.map((value) => value.url) : list[0]?.url;
    const lengths = knownDurations(list);
    if (lengths) durations[slot.param] = lengths;
  }
  if (spec.drawing?.kind === "mask" && drawing !== undefined && "mask" in drawing) {
    params[spec.drawing.maskParam] = drawing.mask;
  }
  if (spec.expand !== undefined && snapshot.expand !== undefined) {
    params[spec.expand.imageParam] = snapshot.expand.image;
    params[spec.expand.maskParam] = snapshot.expand.mask;
  }
  return {
    params,
    // The prompt as the worker sends it, so a limit on its length reads what the upstream is sent.
    prompt: extractPromptText(miniToolPrompt(spec, snapshot.prompt, snapshot.params)),
    durations,
    ...(width !== undefined && height !== undefined && { pixels: { [spec.sourceParam]: [width * height] } }),
    sources: toolFilledParams(spec),
  };
}

/**
 * Whether a source of this media type is in a container the model takes (inner#2441): a param that names no
 * containers takes any, and a type we cannot name an extension for is left to the model.
 * @param declared - The source param's declaration.
 * @param declared.containers - The extensions it takes, without the dot.
 * @param mimeType - The source's media type, as the ledger or the node records it.
 * @returns False only when the type maps to an extension the param does not list.
 * @throws {never} Never.
 */
export function sourceContainerAllowed(declared: { containers?: readonly string[] } | undefined, mimeType: string | undefined): boolean {
  const containers = declared?.containers;
  if (containers === undefined || mimeType === undefined) return true;
  const extension = extensionOfMediaType(mimeType);
  return extension === undefined || containers.includes(extension.slice(1));
}

/**
 * The containers a source param takes, as both the server's refusal and the panel's name them (inner#2441).
 * @param declared - The source param's declaration.
 * @param declared.containers - The extensions it takes, without the dot.
 * @returns The extensions upper-cased and comma-separated; empty when it names none.
 */
export function containersLabelOf(declared: { containers?: readonly string[] } | undefined): string {
  return (declared?.containers ?? []).map((container) => container.toUpperCase()).join(", ");
}

/**
 * Whether a factor keeps the result within the model's pixel cap (inner#2441): the source's pixels times the
 * factor squared. It holds listed factors alone: past a range's cap the model enlarges by less.
 * @param declared - The factor param's declaration.
 * @param declared.max_result_pixels - The largest result in pixels.
 * @param declared.values - The factors it lists.
 * @param factor - The factor.
 * @param size - The source's size; unknown is left to the model.
 * @param size.width - Its width in pixels.
 * @param size.height - Its height in pixels.
 * @returns False only when the size is known and the result passes the cap.
 * @throws {never} Never.
 */
export function resultWithinCap(
  declared: { max_result_pixels?: number; values?: readonly unknown[] } | undefined,
  factor: unknown,
  size: { width?: number | null | undefined; height?: number | null | undefined },
): boolean {
  const cap = declared?.max_result_pixels;
  if (cap === undefined || declared?.values === undefined || typeof factor !== "number" || size.width == null || size.height == null) return true;
  return size.width * size.height * factor * factor <= cap;
}

/**
 * Whether a source's frame is one the model takes (inner#2496): at most the pixels of the largest one it declares,
 * whichever way it is turned.
 * @param declared - The source param's declaration.
 * @param declared.max_frame - The largest frame's width and height.
 * @param size - The source's size; unknown is left to the model.
 * @param size.width - Its width in pixels.
 * @param size.height - Its height in pixels.
 * @returns False only when the size is known and has more pixels.
 * @throws {never} Never.
 */
export function sourceFrameAllowed(
  declared: { max_frame?: readonly [number, number] } | undefined,
  size: { width?: number | null | undefined; height?: number | null | undefined },
): boolean {
  const largest = declared?.max_frame;
  if (largest === undefined || size.width == null || size.height == null) return true;
  return size.width * size.height <= largest[0] * largest[1];
}

/**
 * A length ceiling as the user is told it: whole minutes, or seconds under two minutes (inner#2441), so one minute
 * reads "60 seconds", as the way it belongs to is labelled.
 * @param seconds - The ceiling in seconds.
 * @returns The amount and its unit, for the `sourceTooLong` messages.
 * @throws {never} Never.
 */
export function lengthLimitOf(seconds: number): { amount: number; unit: "seconds" | "minutes" } {
  return seconds < 120 ? { amount: seconds, unit: "seconds" } : { amount: Math.round(seconds / 60), unit: "minutes" };
}
