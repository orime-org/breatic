// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Admission of a container video tool by its inputs' transparency (inner#2261): each input is transparent when its
 * selected presentation version presents with alpha; a transparent run writes WebM (ProRes MOV for HDR) on the encoder
 * class, estimated as planned tools are and refused past one job's share; a transparent HDR result is held to the
 * single-video cap; a source whose transparent playback was too large to pack is refused.
 */

import { AppError, getNodeTaskConfig, getStorageConfig, type MiniToolsConfig } from "@breatic/core";
import { presentationPreparationFailure, presentsTransparent, selectedToolInput } from "@breatic/domain";
import { t } from "@breatic/shared";
import {
  containerOutputSeconds,
  containerVideoFormat,
  copiesTransparentVideo,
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
  /** The estimated seconds of the job; zero when it is held to its precheck alone. */
  plannedSeconds: number;
}

/** What the estimate reads of one input. */
interface InputFacts {
  transparent: boolean;
  seconds: number;
  width: number;
  height: number;
  fps: number;
  decodeRate: number;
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
    const fps = version.display.fps.numerator / version.display.fps.denominator;
    return { transparent: presentsTransparent(version), seconds: version.display.frameCount / fps, width: version.display.width,
      height: version.display.height, fps, decodeRate: rates[version.toolSource.sourceDecodeKey] };
  }
  // Only a transparent source is packed for playback, so this failure says the source is transparent and unpresented.
  if (await presentationPreparationFailure(input.key, input.asset.contentHash, config) === "packed_over_cap") {
    throw new AppError(400, t("server.mini_tool.sourceUnsupported"));
  }
  return { transparent: false, seconds: input.asset.durationSeconds ?? 0, width: input.asset.width ?? 1, height: input.asset.height ?? 1,
    fps: config.presentation.max_fps, decodeRate: Math.min(...Object.values(rates)) };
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
  if (format === "mp4" || copiesTransparentVideo(op, params, inputs[0]!.asset.mimeType)) return { format, containerClass: ownClass, plannedSeconds: 0 };
  const { encoder } = config.encoding;
  const [source] = facts as [InputFacts, ...InputFacts[]];
  if (format === "mov") {
    const max = proresAlphaMaxSeconds(source, encoder.prores_alpha_bits_per_pixel, getStorageConfig().upload.max_upload_bytes);
    if (containerOutputSeconds(op, params, source.seconds, []) > max) throw new AppError(400, t("server.mini_tool.hdrAlphaTooLong", { seconds: Math.floor(max) }));
  }
  const encodeRate = format === "mov" ? encoder.prores_4444_encode_pixels_per_second : encoder.vp9_alpha_encode_pixels_per_second;
  const pieces = op === "join" ? facts.map((fact) => ({ fact, seconds: fact.seconds })) : [{ fact: source, seconds: containerOutputSeconds(op, params, source.seconds, []) }];
  const plannedSeconds = pieces.reduce((total, { fact, seconds }) => {
    const pixels = fact.width * fact.height;
    return total + Math.ceil(seconds * fact.fps) * (pixels / fact.decodeRate + pixels / encodeRate);
  }, encoder.start_seconds);
  if (plannedSeconds > config.encoding.chunk_share * (getNodeTaskConfig().default_budget_ms / 1000)) throw new AppError(400, t("server.mini_tool.alphaRunTooLong"));
  return { format, containerClass: encoder.container_class, plannedSeconds };
}
