// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The shape of one mini-tool declaration (inner#888 §5).
 *
 * A tool states where it runs, what it reads, what it writes and which
 * controls its panel draws. A model tool lists only the yaml param names it
 * exposes; their options, defaults and ranges are read from the pinned
 * model's catalog entry, so none of them is written here a second time.
 */

/** A modality a tool acts on or produces. */
export type MiniToolMedium = "image" | "video" | "audio";

/** The operations the mini-tool container runs, with ffmpeg and, for reverb and pitch, sox. */
export const CONTAINER_OPS = [
  "crop",
  "speed",
  "cut",
  "adjust",
  "audio_denoise",
  "stabilize",
  "hdr",
  // inner#1305: the operations on an audio source, each writing audio.
  "denoise",
  "normalize",
  "audio_speed",
  "audio_cut",
  "eq",
  "compress",
  "pan",
  "reverb",
  "voice",
  "pitch",
  // inner#1825: the joins, a video one and an audio one, each reading the
  // clips after the source.
  "join",
  "audio_join",
] as const;

/** One of {@link CONTAINER_OPS}. */
export type ContainerOp = (typeof CONTAINER_OPS)[number];

/**
 * Why a container job failed. `no_audio_track` is an operation on the sound
 * given a source without one; `internal` is the run losing the source download
 * or the output upload; `empty_foreground` is a tracking join finding no
 * foreground over the range, `tracking_output_mismatch` a track that does not
 * match its clip, and `model_output_mismatch` an erase result whose frame count
 * is not the range's (execution design §10.2, §10.4); `no_face` is the lip-sync
 * faces step finding no face inside a person's track over the used range
 * (execution design §9.4, §13.4); `expired` is ingest ending the job at its
 * deadline, which the worker shows as the tool's timeout reason; everything
 * else the tool broke on is `tool_failed`.
 */
export const CONTAINER_FAILURES = ["tool_failed", "no_audio_track", "internal", "empty_foreground", "no_face", "tracking_output_mismatch", "model_output_mismatch", "expired"] as const;

/** One of {@link CONTAINER_FAILURES}. */
export type ContainerFailure = (typeof CONTAINER_FAILURES)[number];

/** The most outputs one container job may write; every container tool's result count stays within it. */
export const MINI_TOOL_JOB_MAX_OUTPUTS = 8;

/** Where a tool runs. */
export type MiniToolRun =
  | { readonly kind: "planned" }
  | { readonly kind: "browser" }
  | { readonly kind: "model"; readonly model: string }
  | { readonly kind: "container"; readonly op: ContainerOp };

/** The lucide icon a tool's menu row shows. */
export type MiniToolIcon =
  | "Brush"
  | "ImageMinus"
  | "PencilLine"
  | "Eraser"
  | "Maximize2"
  | "Crop"
  | "RotateCw"
  | "GalleryVerticalEnd"
  | "StretchHorizontal"
  | "Wand2"
  | "PersonStanding"
  | "Clapperboard"
  | "Combine"
  | "Gauge"
  | "Scissors"
  | "SlidersHorizontal"
  | "AudioLines"
  | "Crosshair"
  | "Sun"
  | "SplitSquareVertical"
  | "Highlighter"
  | "Expand"
  | "Grid3x3"
  | "RefreshCw"
  | "Rotate3d"
  | "Lightbulb"
  | "Palette"
  | "SquarePen"
  | "Volume2"
  | "SlidersVertical"
  | "Shrink"
  | "MoveHorizontal"
  | "Waves"
  | "Mic"
  | "Music2"
  | "Sparkles"
  | "Languages"
  | "UserRound"
  | "Layers"
  | "Images";

/**
 * One choice of an enum param, named by its catalog key when it has a `label`
 * and by its value otherwise.
 */
export interface MiniToolOption {
  readonly value: string;
  /** The option's English name, present when it is not shown as its value; the panel shows `canvas.miniTool.<tool>.option.<param>.<value>` in the interface language (inner#2384). */
  readonly label?: string;
}

/** A slider. */
export interface NumberParam {
  readonly kind: "number";
  readonly key: string;
  readonly default: number;
  readonly min: number;
  readonly max: number;
  readonly step: number;
  readonly unit?: string;
  /**
   * How the value reads beside the slider, when not as the number and its
   * unit: `signed` with a plus on positives; `balance` as Center, L n or R n;
   * `denoiseDb` as the noise reduction it sets.
   */
  readonly format?: "signed" | "balance" | "denoiseDb";
}

/** A switch. */
export interface ToggleParam {
  readonly kind: "toggle";
  readonly key: string;
  readonly default: boolean;
}

/** The audio equaliser's ten bands and the preset they came from (shared `audio-eq.ts`). */
export interface EqParam {
  readonly kind: "eq";
  readonly key: string;
}

/** The audio compressor's settings and the preset they came from (shared `audio-dynamics.ts`). */
export interface DynamicsParam {
  readonly kind: "dynamics";
  readonly key: string;
}

/** A row of choices. */
export interface EnumParam {
  readonly kind: "enum";
  readonly key: string;
  readonly default: string;
  readonly options: readonly MiniToolOption[];
  /** `stack` lists the options one to a row, for long labels of equal weight. */
  readonly layout?: "stack";
}

/** A crop rectangle in source pixels; null until the panel reads the source size. */
export interface RectParam {
  readonly kind: "rect";
  readonly key: string;
  /** The enum param that locks the rectangle's aspect. */
  readonly aspect?: string;
}

/** A time range in seconds; null until the panel reads the source length. */
export interface RangeParam {
  readonly kind: "range";
  readonly key: string;
}

/** A set of colour sliders, each in the shared `AdjustValue` scale. */
export interface AdjustParam {
  readonly kind: "adjust";
  readonly key: string;
}

/** Quarter turns and flips. */
export interface OrientParam {
  readonly kind: "orient";
  readonly key: string;
}

/** A list of numbers the user enters, such as cut points; capped at `maxItems`. */
export interface ListParam {
  readonly kind: "list";
  readonly key: string;
  readonly item: { readonly min: number; readonly max: number; readonly step: number };
  readonly maxItems: number;
}

/**
 * Cells of a grid the user leaves out, by row-major index from 0; empty means
 * every cell. Named by a product count's `except`.
 */
export interface CellsParam {
  readonly kind: "cells";
  readonly key: string;
}

/** A param a browser or container tool declares in full. */
export type MiniToolParam =
  | NumberParam
  | EnumParam
  | RectParam
  | RangeParam
  | AdjustParam
  | OrientParam
  | ListParam
  | CellsParam
  | ToggleParam
  | EqParam
  | DynamicsParam;

/** One output size a megapixel param offers: the source's long edge scaled to `longEdge`. */
export interface SizeTier {
  /** The tier's name, the same word in every language. */
  readonly label: string;
  readonly longEdge: number;
}

/** A model tool's exposed param: the yaml name, everything else read from the catalog. */
export interface MiniToolModelParam {
  readonly key: string;
  /**
   * Present on a megapixel param chosen as an output size: the draft holds a
   * tier's label, and the run is sent the megapixels it comes to on the source.
   */
  readonly sizeTiers?: readonly SizeTier[];
  /**
   * The tool's own starting value, over the catalog's default, which the
   * generation panel keeps for the same model. One of the catalog's values.
   */
  readonly default?: string | number;
  /** The message key of its name in this tool's panel, when it is not the name the generation panel gives the param. */
  readonly labelKey?: string;
  /**
   * On a count that shares its catalog maximum with the media picked in a slot, that slot: each pick takes one off the
   * most it can be, and a value past that is sent as the most it can be (inner#2467).
   */
  readonly sharesCap?: string;
  /**
   * How the panel draws the param, when not by its declaration: `swatches` a
   * row of colours; `swatchCustom` the colour picked by hand, drawn as the
   * last cell of that row; `lightAngle` the light sphere, which takes the two
   * params so marked, the azimuth first; `percent` a 0–1 range read as a
   * whole percentage; `point` one time on the source's waveform, in seconds, null until the panel reads the source's
   * length; `stack` a choice listed one to a row, for long value names; `thirds` a choice in three equal columns, where filling
   * rows would leave the last value alone and widest; `times` a range read as a factor (2x).
   */
  readonly display?: "swatches" | "swatchCustom" | "lightAngle" | "percent" | "languages" | "point" | "stack" | "thirds" | "times";
}

/**
 * A tool's prompt box. `defaultText`, when given, is sent in place of an empty prompt; `preamble`, when given, is always
 * sent, with what the user wrote after it; `labelKey`, when given, heads the box.
 */
export interface MiniToolPrompt {
  readonly placeholderKey: string;
  /** Drawn before the settings although it may stay empty, when it names what the tool works on (inner#2441). */
  readonly leads?: boolean;
  /** The hint to show instead while a setting holds one of these values, keyed by value (inner#2441). */
  readonly placeholderBy?: { readonly param: string; readonly keys: Readonly<Record<string, string>> };
  readonly defaultText?: string;
  readonly preamble?: string;
  readonly labelKey?: string;
}

/**
 * One way a model tool runs: the model it is pinned to and the results it makes (inner#2082), and, when they differ
 * from the tool's own, the settings it shows and its prompt box (inner#2441). The tool's own are its default way's.
 */
export interface MiniToolVariantOption {
  readonly value: string;
  /** The option's English name; the panel shows `canvas.miniTool.<tool>.variant.<value>` in the interface language (inner#2384). */
  readonly label: string;
  readonly model: string;
  readonly outputs: readonly MiniToolOutput[];
  readonly params?: readonly MiniToolModelParam[];
  readonly prompt?: MiniToolPrompt;
  /** A line the panel shows under the settings while this way is picked. */
  readonly noteKey?: string;
}

/**
 * The ways a model tool offers, picked in the panel and sent under `key` among the run's params. The tool's own
 * `run.model` and `outputs` are the default option's.
 */
export interface MiniToolVariant {
  readonly key: string;
  readonly default: string;
  readonly options: readonly MiniToolVariantOption[];
}

/** A second piece of media the tool reads, picked from the canvas. */
export interface MiniToolSlot {
  readonly key: string;
  /**
   * The pinned model's yaml param it fills, or, on a container tool, the
   * name of the container operation's input it is sent as (inner#1825).
   */
  readonly param: string;
  readonly accepts: MiniToolMedium;
  /**
   * Whether the param is a list; its cap is the yaml param's `max_items`, or
   * for a container tool's input the cap the server hands out with its limits.
   */
  readonly many: boolean;
  /** The pick banner's text. */
  readonly bannerKey: string;
  /** Present when the tool needs the slot filled, though its param is optional in the catalog. */
  readonly required?: true;
  /** The name shown above the slot's tiles, when the tiles alone do not say what they are for. */
  readonly titleKey?: string;
}

/** The containers a transparent container video result is stored in (inner#2261): VP9 with alpha in WebM, ProRes 4444 in MOV. */
export type TransparentVideoContainer = "webm" | "mov";

/** One result node the tool produces. */
export interface MiniToolOutput {
  readonly modality: MiniToolMedium | "text";
  /** Upper-case prefix of the new node's name, as in `CROP-IMAGE-1`. */
  readonly namePrefix: string;
  /**
   * A video stored outside MP4: WebM for a transparent output, VP9 with alpha (§93 D5-12, inner#2261), or MOV for a
   * transparent HDR result, ProRes 4444.
   */
  readonly container?: TransparentVideoContainer;
  /**
   * The label the upstream gives this result (an OpenRouter separated track's type): the run's outputs are matched to
   * result nodes by it, and a node whose label the answer lacks fails on its own (inner#2082).
   */
  readonly track?: string;
  /**
   * Present on a model tool's only result when the node takes every one of this medium the upstream answers, however
   * many: they land on it as one set, the first shown (inner#2467).
   */
  readonly every?: true;
}

/**
 * A layer the user draws on the source; the run is sent an image made from
 * it, at the source's pixels as the browser shows them. A mask tool sends,
 * under `maskParam`, a black-and-white image of the same size, white where to
 * change, beside the source itself (stored upright since inner#1367); a sketch
 * tool sends the source with the drawing painted on it in place of the source.
 */
export type MiniToolDrawing =
  | { readonly kind: "mask"; readonly maskParam: string }
  | { readonly kind: "sketch" };

/** Fields every tool declares. */
interface MiniToolBase {
  /** `<source>.<name>`, unique across the registry. */
  readonly id: string;
  readonly source: MiniToolMedium;
  readonly labelKey: string;
  /**
   * What the tool is for, in one English clause the product guide sets after
   * its name, so the agent can match a user's need to the tool.
   */
  readonly guide: string;
  readonly icon: MiniToolIcon;
  readonly slots: readonly MiniToolSlot[];
  /** The param the source media fills: the model's yaml name, or the container op's input. */
  readonly sourceParam: string;
  /** Whether that param is a list, as a slot's `many` says of its param. */
  readonly sourceMany: boolean;
  /** Present on a tool the user draws on the node for. */
  readonly drawing?: MiniToolDrawing;
  /**
   * Present on a tool no node offers any more. It stays in the registry so the
   * records it left (task rows, activity, node history) still find its name.
   */
  readonly retired?: true;
  /**
   * Present on a tool that grows the picture past its edges: the run sends,
   * in place of the source, the picture padded onto the larger canvas under
   * `imageParam` and a mask of the same size, white where the canvas is new,
   * under `maskParam`.
   */
  readonly expand?: { readonly imageParam: string; readonly maskParam: string };
  /** Present on a model tool whose pinned model takes a prompt; a way to run may carry its own. */
  readonly prompt?: MiniToolPrompt;
  /** A line the panel shows under the controls, saying what the tool fixes for the user. */
  readonly noteKey?: string;
  /**
   * A catalog param the server fills with the aspect ratio nearest the
   * source's size, read off the request. A tool that also lists it among its
   * params lets the user pick a ratio, filled only while it holds `auto`.
   */
  readonly sourceAspectParam?: string;
  /**
   * How the panel lays the tool out, when not as one column: `columns.left`
   * names the params drawn in a left column, the rest going on the right;
   * `whenSlotFilled` hides params while a slot holds a pick, which then shows
   * large in the left column. Hidden params are not sent.
   */
  readonly panel?: {
    readonly columns?: { readonly left: readonly string[] };
    readonly whenSlotFilled?: { readonly slot: string; readonly hide: readonly string[] };
  };
}

/**
 * How many results a variable tool makes, read off its params before the run:
 * the product of number params (a grid's rows and columns), less the cells a
 * cells param named by `except` leaves out; or a list param's length plus
 * `plus` (cut points into segments).
 */
export type MiniToolOutputCount =
  | { readonly kind: "product"; readonly params: readonly string[]; readonly except?: string }
  | { readonly kind: "listLength"; readonly param: string; readonly plus: number };

/** A tool whose results are a fixed list. */
interface FixedOutputs {
  readonly outputs: readonly MiniToolOutput[];
  readonly output?: never;
  readonly outputCount?: never;
  readonly outputLayout?: never;
  readonly groupOutputs?: never;
}

/** A tool whose results are one template repeated as many times as its params say. */
interface VariableOutputs {
  readonly output: MiniToolOutput;
  readonly outputCount: MiniToolOutputCount;
  /**
   * How the results sit on the canvas: one column when absent, or rows by
   * columns for `"grid"`, whose count is the product of two params (rows first).
   */
  readonly outputLayout?: "grid";
  /** Whether the results go into a new group of their own. */
  readonly groupOutputs?: boolean;
  readonly outputs?: never;
}

/**
 * A tool run on a pinned catalog model. The registry does not declare its
 * params (the server checks them against the model's catalog entry at run
 * time), so nothing can count results from them and its outputs are fixed.
 */
export interface ModelToolSpec extends MiniToolBase, FixedOutputs {
  readonly run: { readonly kind: "model"; readonly model: string };
  readonly params: readonly MiniToolModelParam[];
  /** Present on a tool whose user picks how it runs; read through `modelRunOf`. */
  readonly variant?: MiniToolVariant | undefined;
}

/** The run and params of a tool run in the browser or in the container. */
interface LocalToolBase extends MiniToolBase {
  readonly run: { readonly kind: "browser" } | { readonly kind: "container"; readonly op: ContainerOp };
  readonly params: readonly MiniToolParam[];
}

/** A tool run in the browser or in the container. */
export type LocalToolSpec = LocalToolBase & (FixedOutputs | VariableOutputs);

/** A tool whose immutable execution plan determines inputs and output count. */
export interface PlannedToolSpec extends MiniToolBase, FixedOutputs {
  readonly run: { readonly kind: "planned" };
  readonly params: readonly MiniToolParam[];
}

/** One mini-tool declaration. */
export type MiniToolSpec = ModelToolSpec | LocalToolSpec | PlannedToolSpec;
