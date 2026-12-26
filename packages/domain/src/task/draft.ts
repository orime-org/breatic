// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Drafts (inner#2410, inner#2425): what a draft's final is estimated with, and the admission of a final. A final names
 * its draft with `draft_of`; the gateway's reference to the draft stays on the draft's task row, or on its result's
 * step for a draft of several results, and is read by the worker, never sent with a request. A drafting model names
 * its final model in the catalog (`draft_final`).
 */

import { getNodeTaskConfig, getStorageAdapter, projectAuthService, ValidationError } from "@breatic/core";
import { canEditContent, draftOfSchema, finalParamsOf, RELAXED_MODERATION, t, type TaskFailureReason } from "@breatic/shared";
import { findLiveByStorageKey } from "@domain/asset/asset.repo.js";
import { getFullModelConfig, type FullModelEntry } from "@domain/model-catalog/model-catalog.js";
import * as taskRepo from "@domain/task/task.repo.js";
import * as upstreamStepRepo from "@domain/task/upstreamStep.repo.js";
import type { AdmissionRefusal } from "@domain/task/admission-refusal.js";

/** The marker a result step carries in its output: of a generation asking for several results (inner#2037) or making a second call (inner#1696). */
export const RESULT_STEP = "generationResult";

/** One day, in milliseconds. */
const DAY_MS = 86_400_000;

/** What a draft's final is estimated with: the draft's length, ratio and the seconds of video it read, and its final model. */
export interface DraftEstimate {
  duration: number;
  /** Null when the first frame decided the ratio. */
  aspectRatio: string | null;
  videoSeconds: number;
  /** The model that makes the final; absent for a model that names none. */
  finalModel?: string;
}

/**
 * A model of the video catalog.
 * @param model - Its name.
 * @returns Its entry, or undefined.
 */
function entryOf(model: string): FullModelEntry | undefined {
  return getFullModelConfig("video").models.find((m) => m.name === model);
}

/**
 * A param's declaration in the video catalog.
 * @param model - The model.
 * @param param - The param.
 * @returns Its declaration, or undefined.
 */
function declared(model: string, param: string): { default?: unknown; max?: number } | undefined {
  return entryOf(model)?.params?.[param];
}

/**
 * The model that makes the final of a drafting model's drafts.
 * @param model - The drafting model.
 * @returns The final model's name; undefined for a model that makes no drafts.
 */
function draftFinalOf(model: string): string | undefined {
  return entryOf(model)?.draft_final;
}

/**
 * Whether a model makes a draft's final: its catalog mode is `final`.
 * @param model - The model.
 * @returns Whether it does.
 */
function isDraftFinalModel(model: string): boolean {
  return entryOf(model)?.mode === "final";
}

/**
 * How long one of our stored clips is, by the asset it is stored as.
 * @param url - The clip.
 * @returns Its seconds; null when no live asset of ours says.
 * @throws {Error} When storage or the asset table cannot be read.
 */
export async function storedClipSeconds(url: string): Promise<number | null> {
  const key = (await getStorageAdapter()).keyFromUrl(url);
  const asset = key === null ? null : await findLiveByStorageKey(key);
  return asset?.durationSeconds ?? null;
}

/**
 * What a draft run's final is estimated with, read off the draft's params: its length (the model's default when it
 * names none), its ratio, and the seconds of reference video it read, an unknown clip counting as the most the final
 * takes.
 * @param model - The model the draft ran.
 * @param params - The draft's params.
 * @param clipSeconds - How long a clip is; null when unknown.
 * @returns The estimate's fields.
 * @throws {Error} When `clipSeconds` does.
 */
export async function draftEstimateOf(
  model: string, params: Readonly<Record<string, unknown>>, clipSeconds: (url: string) => Promise<number | null> = storedClipSeconds,
): Promise<DraftEstimate> {
  const fallback = typeof params.duration === "number" ? undefined : declared(model, "duration")?.default;
  const duration = typeof params.duration === "number" ? params.duration : typeof fallback === "number" ? fallback : 0;
  const finalModel = draftFinalOf(model);
  const clips = [params.videos].flat().filter((url): url is string => typeof url === "string");
  let videoSeconds = 0;
  const most = finalModel === undefined ? 0 : (declared(finalModel, "video_seconds")?.max ?? 0);
  if (clips.length > 0 && most > 0) {
    let seconds = 0;
    for (const url of clips) seconds += (await clipSeconds(url)) ?? most;
    videoSeconds = Math.min(most, Math.ceil(seconds));
  }
  return {
    duration,
    aspectRatio: typeof params.aspect_ratio === "string" ? params.aspect_ratio : null,
    videoSeconds,
    ...(finalModel === undefined ? {} : { finalModel }),
  };
}

/**
 * A refusal of a final, a 422 like every other gate's, whose sentence the panel shows.
 * @param reason - Why.
 * @param days - How many days a draft can be finished, for an expired one.
 * @returns The refusal.
 */
function refusal(reason: Extract<TaskFailureReason, `draft_${string}`>, days?: number): AdmissionRefusal {
  return {
    reason,
    ...(days === undefined ? {} : { detail: { days } }),
    error: new ValidationError(t(`canvas.task.failure.${reason}`, days === undefined ? {} : { days })),
    log: { reason },
  };
}

/**
 * The gateway's reference to a draft's result: on that result's step for a draft of several results, on the task row
 * for a draft of one.
 * @param taskId - The draft task.
 * @param resultIndex - The result.
 * @returns The reference; undefined when the task holds none for that result.
 * @throws {Error} When a read fails.
 */
export async function draftRefOf(taskId: string, resultIndex: number): Promise<string | undefined> {
  const step = (await upstreamStepRepo.listSteps(taskId)).find((s) => s.position === resultIndex && s.output.type === RESULT_STEP);
  const ref = step !== undefined
    ? (step.output as { draftRef?: unknown }).draftRef
    : resultIndex === 0 ? ((await taskRepo.getTaskById(taskId))?.result as { draftRef?: unknown } | null | undefined)?.draftRef : undefined;
  return typeof ref === "string" ? ref : undefined;
}

/** What a run's draft params come to: the params to judge and run with, and whether its draft had relaxed moderation on. */
export interface AdmittedDraftParams {
  params: Record<string, unknown>;
  /** True when the run is the final of a draft that had relaxed moderation on (inner#2429). */
  relaxed?: boolean;
}

/**
 * Admit a run's draft params: a final model's run is admitted by `admitDraftFinal`; any other model never names a
 * draft.
 * @param model - The model the run asks for.
 * @param userId - Who asks.
 * @param params - The run's params.
 * @returns The params to judge and run with, or why the run is refused.
 * @throws {Error} When a read fails.
 */
export async function admitDraftParams(
  model: string | undefined, userId: string, params: Readonly<Record<string, unknown>>,
): Promise<AdmittedDraftParams | { refusal: AdmissionRefusal }> {
  if (model !== undefined && isDraftFinalModel(model)) return admitDraftFinal(model, userId, params);
  return params.draft_of === undefined ? { params: { ...params } } : { refusal: refusal("draft_unusable") };
}

/**
 * Admit the final of a draft: the draft task exists, its user can edit its Project, it finished, its model's drafts
 * are finished by this final model, the result it names holds a draft reference, and it finished less than
 * `draft_valid_days` ago. The final's params are built here: the draft it names, the resolution asked for, and of the
 * draft's length, ratio (when the draft had one) and input video seconds those the final model declares, which its
 * estimate reads.
 * @param finalModel - The final model asked for.
 * @param userId - Who asks for the final.
 * @param params - The final's params, `draft_of` among them.
 * @returns The params to judge and run the final with, or why it is refused.
 * @throws {Error} When a read fails.
 */
async function admitDraftFinal(finalModel: string, userId: string, params: Readonly<Record<string, unknown>>): Promise<AdmittedDraftParams | { refusal: AdmissionRefusal }> {
  const of = draftOfSchema.safeParse(params.draft_of);
  if (!of.success) return { refusal: refusal("draft_missing") };
  const { taskId, resultIndex } = of.data;
  const draft = await taskRepo.getTaskById(taskId);
  if (draft === null || draft.deletedAt !== null) return { refusal: refusal("draft_missing") };
  // No role and a role that cannot edit are told alike, before anything else about the task, so a final says nothing of
  // a Project its user cannot open.
  const role = draft.projectId === null ? null : await projectAuthService.loadProjectRole(userId, draft.projectId);
  if (role === null || !canEditContent(role)) return { refusal: refusal("draft_no_access") };
  if (draft.status !== "completed") return { refusal: refusal("draft_unusable") };
  if (draftFinalOf(draft.model ?? "") !== finalModel) return { refusal: refusal("draft_unusable") };
  if ((await draftRefOf(taskId, resultIndex)) === undefined) return { refusal: refusal("draft_unusable") };
  const days = getNodeTaskConfig().draft_valid_days;
  const finishedAt = (draft.completedAt ?? draft.updatedAt).getTime();
  if (Date.now() - finishedAt >= days * DAY_MS) return { refusal: refusal("draft_expired", days) };
  const estimate = await draftEstimateOf(draft.model ?? "", draft.params ?? {});
  return {
    // inner#2429: a final runs on its draft's upstream, so it is judged by the draft's relaxed moderation.
    relaxed: draft.params?.[RELAXED_MODERATION] === true,
    params: {
      draft_of: { taskId, resultIndex },
      resolution: params.resolution,
      ...finalParamsOf(estimate, (param) => declared(finalModel, param) !== undefined),
    },
  };
}
