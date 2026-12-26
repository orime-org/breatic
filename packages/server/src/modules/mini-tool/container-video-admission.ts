// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Admission of a container video tool by its inputs' transparency (inner#2261): each input is transparent when its
 * selected presentation version presents with alpha; a transparent run writes WebM (ProRes MOV for HDR): one that encodes
 * its picture runs on the encoder class, estimated as planned tools are and refused past one job's share, and one that
 * copies a WebM source's picture keeps its op's class and precheck; a transparent HDR result is held to the
 * single-video cap; a source whose transparent playback was too large to pack is refused. An adjust of an HDR source tone
 * maps it first (inner#1615), so an opaque one runs on the HDR tool's class and precheck and a transparent one's estimate
 * counts the tone map.
 */

import { AppError, getStorageConfig, type MiniToolsConfig } from "@breatic/core";
import { presentsTransparent, readPresentation, selectedToolInput, shareSeconds } from "@breatic/domain";
import { t } from "@breatic/shared";
import {
  containerVideoFormat,
  copiesTransparentVideo,
  originalVideoTiming,
  proresAlphaMaxSeconds,
  type ContainerOp,
  type ContainerVideoFormat,
  type MiniToolToolInputRef,
} from "@breatic/shared/mini-tools";

/** One video input of a run: its stored key, the version the panel named and its registered facts. */
export interface ContainerVideoInput {
  key: string;
  ref: MiniToolToolInputRef | undefined;
  asset: { contentHash: string; mimeType: string; width: number | null; height: number | null; durationSeconds: number | null };
}

/** What admission decided: the format and class the job is frozen with, and the seconds its hold covers. */
export interface ContainerVideoAdmission {
  format: ContainerVideoFormat;
  containerClass: string;
  /** The estimated seconds of the job; zero when it is held to its own op's precheck alone. */
  plannedSeconds: number;
  /**
   * The rate a transparent join or speed-up writes at most, frozen into the run: a join writes at its first clip's probed
   * rate up to it, a speed-up at it.
   */
  outputFps?: number;
}

/** What the estimate reads of one input. */
interface InputFacts {
  transparent: boolean;
  /** Whether its source is HDR, which its presentation tone maps, or may be with no version to tell. */
  hdr: boolean;
  /** Its length with the picture held to the sound's end, as a join writes it. */
  seconds: number;
  /** When its picture starts and ends, which the other tools read and write. */
  pictureStart: number;
  pictureEnd: number;
  width: number;
  height: number;
  /** Its own frames a second. */
  fps: number;
  /** Its grid's rate, or the presentation's frame rate cap without a version. */
  gridFps: number;
  decodeRate: number;
  /** False for an unpresented input whose registered length or size is unknown. */
  measured: boolean;
}

/**
 * One input's facts: its selected version's, or, with none named, its registered ones at the presentation's frame rate
 * cap and the slowest decode rate, the most the run could take.
 * @param input - The input.
 * @param config - The acceptance snapshot.
 * @returns Its facts.
 * @throws {AppError} 400 when the named version is not the selected one, or its transparent playback was too large to pack.
 * @throws {Error} When ingest fails.
 */
async function factsOf(input: ContainerVideoInput, config: MiniToolsConfig): Promise<InputFacts> {
  const rates = config.encoding.encoder.decode_convert_pixels_per_second;
  if (input.ref !== undefined) {
    const version = await selectedToolInput(input.ref, { contentHash: input.asset.contentHash }, input.key, config);
    return { transparent: presentsTransparent(version), hdr: version.plan.color.toneMap !== "none", ...originalVideoTiming(version.display, version.toolSource.videoFrames),
      gridFps: version.display.fps.numerator / version.display.fps.denominator, width: version.display.width,
      height: version.display.height, decodeRate: rates[version.toolSource.sourceDecodeKey], measured: true };
  }
  const failure = (await readPresentation(input.key, input.asset.contentHash, config)).preparation?.failure;
  // Only a transparent source is packed for playback, so this failure says the source is transparent and unpresented.
  if (failure === "packed_over_cap") throw new AppError(400, t("server.mini_tool.sourceUnsupported"));
  const { durationSeconds, width, height } = input.asset;
  // Every HDR source is given an edit file, so one whose edit file was too large may be HDR, the most the run could take.
  return { transparent: false, hdr: failure === "edit_over_cap", seconds: durationSeconds ?? 0, pictureStart: 0, pictureEnd: durationSeconds ?? 0, width: width ?? 1, height: height ?? 1,
    fps: config.presentation.max_fps, gridFps: config.presentation.max_fps, decodeRate: Math.min(...Object.values(rates)), measured: durationSeconds !== null && width !== null && height !== null };
}

/**
 * How long an input's picture lies inside a window of its grid: a cut's range, or all of it.
 * @param fact - The input.
 * @param window - The window, all of the input when absent.
 * @param window.start - Its start.
 * @param window.end - Its end.
 * @returns The seconds.
 * @throws {never} Never.
 */
function pictureSeconds(fact: InputFacts, window?: { start: number; end: number }): number {
  return Math.max(0, Math.min(window?.end ?? fact.pictureEnd, fact.pictureEnd) - Math.max(window?.start ?? fact.pictureStart, fact.pictureStart));
}

/**
 * The rate a transparent run that drops or adds frames writes at, at most (`op-args.ts`: a join's every clip, a speed-up's
 * output): its first input's grid rate or its own, whichever is higher, so a probed rate the input does not have (a
 * variable-rate or millisecond-stamped WebM) never sets it; the presentation's frame rate cap for an input with no version.
 * @param first - The source, a join's first clip.
 * @returns The frames a second.
 * @throws {never} Never.
 */
function outputFps(first: InputFacts): number {
  return Math.max(first.gridFps, first.fps);
}

/**
 * Whether a run's output rate is frozen: a join, and a speed-up, whose written frames follow a rate.
 * @param op - The operation.
 * @param params - Its validated params.
 * @returns True when it is.
 * @throws {never} Never.
 */
function writesAtRate(op: ContainerOp, params: Record<string, unknown>): boolean {
  return op === "join" || (op === "speed" && (params.rate as number) > 1);
}

/**
 * A side as the container writes it: rounded down to even, at least 2 (`op-args.ts` `even`, `EVEN`).
 * @param side - The side.
 * @returns The even side.
 * @throws {never} Never.
 */
function even(side: number): number {
  return Math.max(2, Math.floor(side / 2) * 2);
}

/**
 * The seconds a transparent encode takes (design 4.4): its start, then for each input the frames it decodes at its own
 * pixels and decode rate, plus the frames written of it at the output's pixels and the encode rate; an adjust of an HDR source
 * tone maps the frames it decodes too. A join writes every clip
 * at the first clip's even frame and own rate, its sound-led and held frames included; the other tools read and write only the
 * picture, a cut only its range of it; a crop writes its rect.
 * @param op - The operation.
 * @param params - Its validated params.
 * @param facts - The source, then a join's clips.
 * @param encodeRate - The output encoder's pixels a second.
 * @param encoder - The encoder's start seconds and tone map rate.
 * @returns The seconds.
 * @throws {never} Never.
 */
function encodeSeconds(op: ContainerOp, params: Record<string, unknown>, facts: readonly InputFacts[], encodeRate: number,
  encoder: MiniToolsConfig["encoding"]["encoder"]): number {
  const [source] = facts as [InputFacts, ...InputFacts[]];
  const rect = op === "crop" ? params.rect as { w: number; h: number } | null : null;
  const output = rect === null ? even(source.width) * even(source.height) : even(rect.w) * even(rect.h);
  /**
   * The seconds decoding so long of one input takes.
   * @param fact - The input.
   * @param seconds - The seconds read of it.
   * @returns The seconds.
   * @throws {never} Never.
   */
  const decode = (fact: InputFacts, seconds: number): number => Math.ceil(seconds * fact.fps) * (fact.width * fact.height) / fact.decodeRate;
  if (op === "join") {
    const fps = outputFps(source);
    return facts.reduce((total, fact) => total + decode(fact, pictureSeconds(fact)) + Math.ceil(fact.seconds * fps) * output / encodeRate, encoder.start_seconds);
  }
  const range = op === "cut" ? params.range as { start: number; end: number } : undefined;
  const read = pictureSeconds(source, range);
  const decoded = Math.ceil(read * source.fps);
  // Slowing down retimes the frames it reads and adds none; a speed-up is written at the frozen rate.
  const written = writesAtRate(op, params) ? Math.ceil(read / (params.rate as number) * outputFps(source)) : decoded;
  const toneMapped = op === "adjust" && source.hdr ? decoded * source.width * source.height / encoder.tonemap_pixels_per_second : 0;
  // Stabilize reads its source twice: the motion analysis, then the transform it encodes.
  return encoder.start_seconds + decode(source, read) * (op === "stabilize" ? 2 : 1) + toneMapped + written * output / encodeRate;
}

/**
 * Decide a container video run's format and class, and refuse a transparent one that cannot finish.
 * @param op - The operation.
 * @param params - Its validated params.
 * @param inputs - The source, then a join's clips.
 * @param config - The acceptance snapshot.
 * @returns The decision.
 * @throws {AppError} 400 for a ref that is not the selected version, a source too large to pack, a transparent HDR result
 * past the single-video cap, or a transparent encode past one job's share.
 * @throws {Error} When ingest fails.
 */
export async function admitContainerVideo(op: ContainerOp, params: Record<string, unknown>, inputs: readonly ContainerVideoInput[],
  config: MiniToolsConfig): Promise<ContainerVideoAdmission> {
  const facts = await Promise.all(inputs.map((input) => factsOf(input, config)));
  const format = containerVideoFormat(op, facts.some((fact) => fact.transparent));
  const ownClass = config.ops[op].container_class;
  if (format === "mp4" && op === "adjust" && facts[0]!.hdr) return { format, containerClass: config.ops.hdr.container_class, plannedSeconds: config.ops.hdr.precheck_seconds };
  if (format === "mp4" || copiesTransparentVideo(op, params, inputs[0]!.asset.mimeType)) return { format, containerClass: ownClass, plannedSeconds: 0 };
  // An unpresented input of unknown length or size cannot be shown to fit one job's share; the container would write all of it.
  if (facts.some((fact) => !fact.measured)) throw new AppError(400, t("server.mini_tool.sourceUnsupported"));
  const { encoder } = config.encoding;
  const [source] = facts as [InputFacts, ...InputFacts[]];
  if (format === "mov") {
    const max = proresAlphaMaxSeconds(source, encoder.prores_alpha_bits_per_pixel, getStorageConfig().upload.max_upload_bytes);
    if (pictureSeconds(source) > max) throw new AppError(400, t("server.mini_tool.hdrAlphaTooLong", { seconds: Math.floor(max) }));
  }
  const encodeRate = format === "mov" ? encoder.prores_4444_encode_pixels_per_second : encoder.vp9_alpha_encode_pixels_per_second;
  const plannedSeconds = encodeSeconds(op, params, facts, encodeRate, encoder);
  if (plannedSeconds > shareSeconds(config)) throw new AppError(400, t("server.mini_tool.alphaRunTooLong"));
  return { format, containerClass: encoder.container_class, plannedSeconds, ...(writesAtRate(op, params) && { outputFps: outputFps(source) }) };
}
