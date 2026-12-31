// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * What `POST /mini-tools` decides before any row opens (inner#888 §6.1): the
 * model a model tool is pinned to and whether the request's values fit it,
 * the stored key a container tool reads, the params the run goes out with,
 * and what the credit precheck holds the user to.
 */

import { AppError, env, getMiniToolsConfig, getStorageAdapter, logger } from "@breatic/core";
import { assertServable, assertTakesInput } from "@server/modules/task/model-servable.js";
import { mediaRunKeys } from "@breatic/domain";
import { accountKeys, runRoute, type RunKeys } from "@server/modules/task/run-keys.js";
import { admitContainerVideo, type ContainerVideoInput } from "@server/modules/mini-tool/container-video-admission.js";
import {
  assetRepo,
  containerCostUsd,
  creditsForUsd,
  estimateTaskCredits,
  MIN_TASK_CREDIT_COST,
  modelCatalog,
} from "@breatic/domain";
import {
  formatBytes,
  getActiveLocale,
  paramValueAllowed,
  t,
  type ModelEntry,
} from "@breatic/shared";
import {
  catalogEntryOf,
  isModelTool,
  lengthLimitOf,
  miniToolEstimateInput,
  miniToolPrompt,
  modelOf,
  promptOf,
  resultWithinCap,
  containersLabelOf,
  sourceContainerAllowed,
  sourceFrameAllowed,
  toolParamKeys,
  sourceLimitBy,
  variantKeyOf,
  type ContainerOp,
  type MiniToolRequest,
  type MiniToolSnapshot,
  type MiniToolSpec,
} from "@breatic/shared/mini-tools";

/** A run ready to queue. */
export interface PreparedRun {
  /** The pinned model; absent on a container tool. */
  model: string | undefined;
  /** What the run goes out with, recorded on the task. */
  params: Record<string, unknown>;
  /** The stored object a container tool reads. */
  sourceKey: string | undefined;
  /**
   * Every stored object a container tool reads, in order, the source first; a
   * join's clips follow it (inner#1825 §6.4). Absent on a model tool.
   */
  inputKeys?: string[];
  /** What the precheck holds the user to. */
  credits: number;
  /** A model tool's keys (inner#1953); absent on a container tool, which runs on ours. */
  keys?: RunKeys;
}

/**
 * The catalog ratio nearest a size, by how far apart the two shapes are on a
 * log scale, so 2:1 and 1:2 are as far from 1:1 as each other.
 * @param values - The param's values; `a:b` ones are candidates.
 * @param width - The source's width.
 * @param height - The source's height.
 * @returns The nearest ratio, or `auto` when none is a ratio.
 */
function nearestRatio(values: readonly unknown[], width: number, height: number): string {
  const shape = Math.log(width / height);
  let best = "auto";
  let gap = Infinity;
  for (const value of values) {
    const match = typeof value === "string" ? /^(\d+):(\d+)$/.exec(value) : null;
    if (match === null) continue;
    const d = Math.abs(Math.log(Number(match[1]) / Number(match[2])) - shape);
    if (d < gap) {
      gap = d;
      best = value as string;
    }
  }
  return best;
}

/**
 * The run as the estimate reads it, with the ratio a tool takes from its
 * source written in when the request says the source's size and the user
 * picked no ratio.
 * @param spec - The tool.
 * @param body - The validated request.
 * @param entry - The pinned model's catalog entry.
 * @returns The snapshot.
 */
function snapshotOf(spec: MiniToolSpec, body: MiniToolRequest, entry: ModelEntry): MiniToolSnapshot {
  const params: Record<string, unknown> = { ...body.params };
  const aspect = spec.sourceAspectParam;
  if (aspect !== undefined && (params[aspect] ?? "auto") === "auto") {
    const { width, height } = body.source;
    params[aspect] =
      width !== undefined && height !== undefined ? nearestRatio(entry.params[aspect]?.values ?? [], width, height) : "auto";
  }
  return {
    params,
    prompt: body.prompt ?? "",
    source: {
      url: body.source.url,
      ...(body.source.duration !== undefined && { duration: body.source.duration }),
      ...(body.source.width !== undefined && { width: body.source.width }),
      ...(body.source.height !== undefined && { height: body.source.height }),
    },
    slots: body.slots,
    ...(body.drawing !== undefined && { drawing: body.drawing }),
    ...(body.expand !== undefined && { expand: body.expand }),
  };
}

/**
 * Refuse a source the pinned model takes no longer, larger, of a larger frame
 * or in another container than (inner#1305, inner#2441, inner#2496), or that one
 * of the model's listed factors would enlarge past its pixel cap (past a range's
 * cap the model enlarges by less), measured by what the ledger recorded of the
 * stored file rather than what the request claims. A file the ledger has not measured
 * goes through, and the model answers for it.
 * @param spec - The tool.
 * @param body - The validated request.
 * @param entry - The pinned model's catalog entry.
 * @returns Nothing.
 * @throws {AppError} 400 when the stored file is past a ceiling or in a container the model does not take.
 */
async function assertSourceWithinModel(spec: MiniToolSpec, body: MiniToolRequest, entry: ModelEntry): Promise<void> {
  const declared = entry.params?.[spec.sourceParam];
  const maxSeconds = declared?.max_total_duration;
  const maxBytes = declared?.max_bytes;
  const capped = Object.entries(entry.params ?? {}).filter(([, param]) => param.max_result_pixels !== undefined);
  if (maxSeconds === undefined && maxBytes === undefined && declared?.containers === undefined && declared?.max_frame === undefined && capped.length === 0) return;
  const key = (await getStorageAdapter()).keyFromUrl(body.source.url);
  const measured = key === null ? null : await assetRepo.findLiveByStorageKey(key);
  if (measured === null) return;
  if (maxSeconds !== undefined && measured.durationSeconds !== null && measured.durationSeconds > maxSeconds) {
    throw new AppError(400, t("server.mini_tool.sourceTooLong", { by: sourceLimitBy(spec), ...lengthLimitOf(maxSeconds), kind: spec.source }));
  }
  if (maxBytes !== undefined && measured.sizeBytes > maxBytes) {
    throw new AppError(400, t("server.mini_tool.sourceTooLarge", { by: sourceLimitBy(spec), size: formatBytes(maxBytes, getActiveLocale()) }));
  }
  if (!sourceContainerAllowed(declared, measured.mimeType)) {
    throw new AppError(400, t("server.mini_tool.sourceFormat", { by: sourceLimitBy(spec), formats: containersLabelOf(declared) }));
  }
  if (declared?.max_frame !== undefined && !sourceFrameAllowed(declared, measured)) {
    const [width, height] = declared.max_frame;
    throw new AppError(400, t("server.mini_tool.sourceFrameTooLarge", { by: sourceLimitBy(spec), width, height }));
  }
  for (const [name, param] of capped) {
    if (!resultWithinCap(param, body.params[name] ?? param.default, measured)) {
      throw new AppError(400, t("server.mini_tool.resultTooLarge"));
    }
  }
}

/**
 * A model tool's run: the pinned model, its values held to the catalog, and
 * the source and slots written under the model params they fill.
 * @param spec - The tool.
 * @param body - The validated request.
 * @returns The prepared run.
 * @throws {AppError} 503 when the pinned model is not served or no upstream here can serve it; 400 when a value is one it does not take.
 * @throws {ValidationError} When the route names an upstream the model is not offered through, or no upstream here takes the run.
 */
async function prepareModelRun(spec: MiniToolSpec, body: MiniToolRequest): Promise<PreparedRun> {
  const model = modelOf(spec, body.params) ?? "";
  const entry = catalogEntryOf(modelCatalog.getModelCatalog(), model);
  if (!entry) throw new AppError(503, t("server.mini_tool.unavailable"));
  // inner#1953: the keys of whoever pays for the Studio, settled once here; the task records their rows.
  const keys = await mediaRunKeys(body.project_id, model);
  const route = runRoute(keys, body.route);
  const onAccount = accountKeys(keys.media);
  assertServable(model, entry.display_name, route, onAccount);
  // A tool with ways takes every way's settings in its request schema; a run carries only the picked way's (inner#2441).
  const taken = new Set(toolParamKeys(spec, body.params));
  for (const [name, value] of Object.entries(body.params)) {
    const declared = entry.params?.[name];
    if (!taken.has(name) || (declared && !paramValueAllowed(declared, value))) {
      throw new AppError(400, t("server.mini_tool.invalidParam", { name }));
    }
  }
  await assertSourceWithinModel(spec, body, entry);
  const snapshot = snapshotOf(spec, body, entry);
  const input = miniToolEstimateInput(spec, snapshot);
  await assertTakesInput(model, entry.display_name, input, route, { tool: body.tool, projectId: body.project_id }, onAccount);
  const params: Record<string, unknown> = { ...input.params };
  // The way the user picked stays on the task: the worker reads the run's model and results from it (inner#2082).
  const variantKey = variantKeyOf(spec);
  if (variantKey !== undefined && body.params[variantKey] !== undefined) params[variantKey] = body.params[variantKey];
  if (promptOf(spec, body.params)) params.prompt = miniToolPrompt(spec, snapshot.prompt, body.params);
  // The run is held, priced and served on one route: the task carries the one the estimate used.
  if (route !== undefined) params.route = route;
  return {
    model,
    params,
    sourceKey: undefined,
    credits: await estimateTaskCredits(model, input, route, onAccount),
    keys,
  };
}

/**
 * The stored key behind one input of a container tool, checked as the source
 * is: one of our addresses, filed as the tool's medium; read with its size
 * from the one ledger row.
 * @param spec - The tool, whose declared source medium the stored file must be.
 * @param op - The container operation, for the log.
 * @param url - The input's address.
 * @returns Its storage key and the size the ledger holds for it.
 * @throws {AppError} 400 when the input is not one of our addresses, or not the tool's medium.
 */
async function checkedInput(spec: MiniToolSpec, op: string, url: string): Promise<{ key: string; sizeBytes: number; asset: ContainerVideoInput["asset"] }> {
  const key = (await getStorageAdapter()).keyFromUrl(url);
  if (key === null) throw new AppError(400, t("server.mini_tool.foreignSource"));
  // A container operation reads the medium its tool declares; the panel only
  // offers a tool on a node of that medium, so another kind here came from a
  // forged request.
  const row = await assetRepo.findLiveByStorageKey(key);
  if (row?.kind !== spec.source) {
    logger.warn({ op, sourceKey: key, kind: row?.kind ?? null, expected: spec.source }, "mini_tool_source_wrong_kind");
    throw new AppError(400, t("server.mini_tool.foreignSource"));
  }
  return { key, sizeBytes: row.sizeBytes, asset: row };
}

/**
 * A container tool's run: the stored keys it reads, and the precheck its
 * operation's expected seconds come to at the class's published prices. A
 * tool with slots (the joins, inner#1825 §6.4) also reads every slot's clips
 * after the source, between 1 and `join_max_clips − 1` of them, and their
 * bytes twice over (read, then written again as the output) must fit the
 * class's disk.
 * @param spec - The tool, whose declared source medium every stored file must be.
 * @param op - The container operation.
 * @param body - The validated request.
 * @returns The prepared run.
 * @throws {AppError} 400 when an input is not one of our addresses or not the tool's medium, when the clip count is out of range, or when the clips are too large together.
 */
async function prepareContainerRun(spec: MiniToolSpec, op: string, body: MiniToolRequest): Promise<PreparedRun> {
  const config = getMiniToolsConfig();
  const source = await checkedInput(spec, op, body.source.url);
  const inputKeys = [source.key];
  const videoInputs: ContainerVideoInput[] = [{ key: source.key, ref: body.source.presentation_ref, asset: source.asset }];
  const plan = config.ops[op as keyof typeof config.ops];
  // ponytail: the joins are the only container tools with slots, so slots mean a join.
  if (spec.slots.length > 0) {
    const clips = spec.slots.flatMap((slot) => body.slots[slot.key] ?? []);
    // The panel holds a join to the cap; a request past it is said as the count.
    if (clips.length < 1 || clips.length > config.join_max_clips - 1) {
      throw new AppError(400, t("server.mini_tool.joinClipCount", { max: config.join_max_clips }));
    }
    let bytes = source.sizeBytes;
    for (const clip of clips) {
      const input = await checkedInput(spec, op, clip.url);
      inputKeys.push(input.key);
      videoInputs.push({ key: input.key, ref: clip.presentation_ref, asset: input.asset });
      bytes += input.sizeBytes;
    }
    if (bytes * 2 > config.classes[plan.container_class]!.disk_gb * 1_000_000_000) {
      throw new AppError(400, t("server.mini_tool.clipsTooLarge"));
    }
  }
  // A video tool's output follows its inputs' transparency (inner#2261); its format and class are frozen into the params.
  const video = spec.source === "video" ? await admitContainerVideo(op as ContainerOp, body.params, videoInputs, config) : null;
  const containerClass = video?.containerClass ?? plan.container_class;
  // The expected run billed as the charge bills it, with the full vCPU for its time.
  const usd = containerCostUsd({ wallMs: Math.max(plan.precheck_seconds, video?.plannedSeconds ?? 0) * 1000, cpuUsec: null },
    config.classes[containerClass]!, config.prices);
  return {
    model: undefined,
    params: video === null || (video.format === "mp4" && containerClass === plan.container_class) ? body.params : {
      ...body.params, container_class: video.containerClass, ...(video.format !== "mp4" && { output_format: video.format }),
      // A WebM is encoded at the presentation's quality, as every other transparent result is.
      ...(video.format === "webm" && { output_crf: config.presentation.crf }),
      ...(video.outputFps !== undefined && { output_fps: video.outputFps }),
    },
    sourceKey: source.key,
    inputKeys,
    credits: Math.max(creditsForUsd(usd, env.CREDIT_MULTIPLIER), MIN_TASK_CREDIT_COST),
  };
}

/**
 * Everything a server-run tool needs settled before its rows open.
 * @param spec - The tool the request names.
 * @param body - The validated request.
 * @returns The prepared run.
 * @throws {AppError} 503 / 400 as the two preparations state.
 */
export function prepareRun(spec: MiniToolSpec, body: MiniToolRequest): Promise<PreparedRun> {
  if (isModelTool(spec)) return prepareModelRun(spec, body);
  if (spec.run.kind === "container") return prepareContainerRun(spec, spec.run.op, body);
  throw new AppError(400, t("server.mini_tool.unavailable"));
}
