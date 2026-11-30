// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The lip-sync facts a fresh admission checks and freezes (inner#2047 execution design §13.4; §9.2, §9.3; frames-split
 * §7.11 fresh row): the selected model, the run caps, the referenced people analysis, the registered audio durations, the
 * timeline and the used source range on the grid. Each refusal is a 400 whose message tells the user why.
 */
import { z } from "zod";
import { AppError, ValidationError, getStorageAdapter, type MiniToolsConfig } from "@breatic/core";
import { t, type VideoPresentationDisplay } from "@breatic/shared";
import {
  lipsyncClipCropFrames, lipsyncPictureBytes, lipsyncSourceSpan, lipsyncTimeline, lipsyncUsedSourceRange, miniToolAnalysisRecordSchema,
  type LipsyncTimeline, type MiniToolPlannedRequest, type VideoExecutionDialogue,
} from "@breatic/shared/mini-tools";
import { miniToolFrozenAnalysisSchema } from "@domain/mini-tool/analysis.service.js";
import * as assetRepo from "@domain/asset/asset.repo.js";
import { modelSecondsRange } from "@domain/mini-tool/model-call-admission.js";
import * as taskRepo from "@domain/task/task.repo.js";

/** A fresh lip-sync request. */
export type LipSyncRequest = Extract<MiniToolPlannedRequest, { tool: "video.lip-sync" }>;
/** The configured lip-sync execution. */
export type LipSyncSettings = NonNullable<MiniToolsConfig["executions"]["video.lip-sync"]>;
/**
 * A per-person lip-sync step's readable name (execution design §13.4 tracking row): its container steps are keyed
 * `${taskId}:<step>:a<n>`; `gen` and the two `track:*` are model steps, told apart by model and item index.
 */
export type LipSyncPersonStep = "track:fwd" | "track:rev" | "track_join" | "faces" | "clip" | "stem" | "gen";
/** A shared lip-sync step's readable name: a tracking clip's preparation, a composite chunk or the stitch. */
export type LipSyncSharedStep = "prepare:fwd" | "prepare:rev" | `composite:${number}` | "stitch";
/** A referenced person as the plan freezes it; `detectionNumber` is the "Person N" a failure names (§13.6). */
export interface LipSyncPerson {
  personId: string;
  detectionNumber: number;
  /** The people analysis's anchor, a grid frame. */
  anchor: { frameIndex: number };
  anchorFaceBox: { x: number; y: number; width: number; height: number };
}

/**
 * The selected model and the run caps, checked before anything is read.
 * @param request - The request.
 * @param settings - The configured lip-sync execution, absent where the deployment offers none.
 * @returns The configuration and the selected model.
 * @throws {AppError} When the model is not selectable or the rows exceed a cap.
 */
export function lipSyncModel(request: LipSyncRequest, settings: LipSyncSettings | undefined): { settings: LipSyncSettings; model: LipSyncSettings["models"][number] } {
  const modelId = request.draft.params.modelId ?? settings?.models[0]?.name;
  const model = settings?.models.find((candidate) => candidate.name === modelId);
  if (settings === undefined || model === undefined) throw new AppError(400, t("server.mini_tool.lipSyncModelUnavailable"));
  const { dialogues } = request.draft.params;
  if (dialogues.length > settings.max_dialogues) throw new AppError(400, t("server.mini_tool.lipSyncTooManyDialogues", { max: settings.max_dialogues }));
  if (new Set(dialogues.map((row) => row.personId)).size > settings.max_people) throw new AppError(400, t("server.mini_tool.lipSyncTooManyPeople", { max: settings.max_people }));
  return { settings, model };
}

/**
 * The referenced people analysis's people the rows name, in result order with their detection numbers: the one people
 * reference of this Project, completed, on this tool input, and every row's person one of that run's people.
 * @param request - The request.
 * @param projectId - The run's project.
 * @returns The referenced people.
 * @throws {AppError} When the analysis still runs, or no longer matches this video and these rows.
 */
export async function lipSyncPeople(request: LipSyncRequest, projectId: string): Promise<LipSyncPerson[]> {
  const stale = new AppError(400, t("server.mini_tool.lipSyncPeopleStale"));
  const ref = request.analysis_refs.find((candidate) => candidate.kind === "people");
  const task = ref === undefined ? null : await taskRepo.getAnalysisTask(ref.analysisRunId);
  if (ref === undefined || task === null || task.taskType !== "mini_tool_analysis" || task.projectId !== projectId) throw stale;
  if (task.status === "pending" || task.status === "running") throw new AppError(400, t("server.mini_tool.lipSyncPeopleRunning"));
  const frozen = miniToolFrozenAnalysisSchema.safeParse(task.params.analysis);
  const stored = miniToolAnalysisRecordSchema.safeParse((task.result as { analysis?: unknown } | null)?.analysis);
  const result = stored.success ? stored.data.result : null;
  if (task.status !== "completed" || !frozen.success || frozen.data.kind !== "people" || result?.kind !== "people"
    || frozen.data.inputFingerprint !== ref.inputFingerprint
    || frozen.data.presentationRef.source.toolInputId !== request.presentation_ref.source.toolInputId) throw stale;
  const rows = request.draft.params.dialogues;
  if (rows.some((row) => row.analysisRunId !== ref.analysisRunId || !result.people.some((person) => person.personId === row.personId))) throw stale;
  const named = new Set(rows.map((row) => row.personId));
  return result.people.flatMap((person, index) => named.has(person.personId)
    ? [{ personId: person.personId, detectionNumber: index + 1, anchor: result.anchor, anchorFaceBox: person.faceBox }] : []);
}

/**
 * Each row with its audio's registered duration; the client's media claims never set a duration.
 * @param request - The request.
 * @returns The execution dialogues.
 * @throws {ValidationError} When a row's audio is not a live registered audio.
 */
export async function lipSyncDialogues(request: LipSyncRequest): Promise<VideoExecutionDialogue[]> {
  const storage = await getStorageAdapter();
  const inputs = new Map(request.draft.inputs.map((input) => [input.inputId, input]));
  return Promise.all(request.draft.params.dialogues.map(async (row) => {
    const { personId, audioInputId } = row;
    const input = audioInputId === null ? undefined : inputs.get(audioInputId);
    const key = input === undefined ? null : storage.keyFromUrl(input.url);
    const asset = key === null ? null : await assetRepo.findLiveByStorageKey(key);
    if (personId === null || audioInputId === null || asset === null || asset.kind !== "audio" || asset.durationSeconds === null || !(asset.durationSeconds > 0)) throw new ValidationError(t("server.mini_tool.foreignSource"));
    return { dialogueId: row.dialogueId, personId, audioInputId, startTime: row.startTime, duration: asset.durationSeconds };
  }));
}

/**
 * Whether a length lies in a range, both ends included.
 * @param value - The length in seconds.
 * @param range - The range.
 * @param range.minSeconds - Its shortest length.
 * @param range.maxSeconds - Its longest length.
 * @returns True when inside.
 * @throws {never} Never.
 */
function within(value: number, range: { minSeconds: number; maxSeconds: number }): boolean {
  return value >= range.minSeconds && value <= range.maxSeconds;
}

/**
 * The timeline and the used source range on the grid (§9.2, §13.4): V is the real picture's duration, the used range is
 * grid frames [0, e) by the shared planner; the result is checked against the lip-sync model's seconds and the used range
 * against the tracker's, both from their vendors' provider rejects (§11.5).
 * @param request - The request.
 * @param display - The selected version's display grid.
 * @param dialogues - The rows with registered durations.
 * @param settings - The configured lip-sync execution.
 * @param model - The selected model.
 * @returns The timeline and the used range in grid frames.
 * @throws {AppError} 400 when either lies outside its model's range, 503 when a model's rejects state no longest length.
 * @throws {ValidationError} When the rows or the anchor do not fit the video.
 */
export function lipSyncTimeline(request: LipSyncRequest, display: VideoPresentationDisplay, dialogues: VideoExecutionDialogue[], settings: LipSyncSettings,
  model: LipSyncSettings["models"][number]): { timeline: LipsyncTimeline; usedRange: { start: 0; end: number } } {
  const grid = { fps: display.fps, frameCount: display.frameCount, realFrameCount: display.realFrameCount };
  const anchor = request.draft.params.anchor.frameIndex;
  let timeline: LipsyncTimeline;
  try {
    if (anchor >= display.frameCount) throw new RangeError("The anchor lies outside the grid");
    timeline = lipsyncTimeline({ grid, dialogues, syncMode: request.draft.params.syncMode });
  } catch (error) {
    if (!(error instanceof RangeError || error instanceof z.ZodError)) throw error;
    throw new ValidationError(t("server.mini_tool.foreignSource"));
  }
  const generator = modelSecondsRange(model.name);
  const tracker = modelSecondsRange(settings.tracking.model);
  if (generator.maxSeconds === null || tracker.maxSeconds === null) throw new AppError(503, t("server.mini_tool.unavailable"));
  const generatorRange = { minSeconds: generator.minSeconds, maxSeconds: generator.maxSeconds };
  if (!within(timeline.duration, generatorRange)) {
    throw new AppError(400, t("server.mini_tool.lipSyncDurationOutOfRange", { min: generator.minSeconds, max: generator.maxSeconds }));
  }
  const usedRange = lipsyncUsedSourceRange(timeline, grid, [anchor]);
  const usedSeconds = (usedRange.end * display.fps.denominator) / display.fps.numerator;
  if (!within(usedSeconds, { minSeconds: tracker.minSeconds, maxSeconds: tracker.maxSeconds })) {
    throw new AppError(400, t("server.mini_tool.lipSyncTrackingOutOfRange", { min: tracker.minSeconds, max: tracker.maxSeconds }));
  }
  return { timeline, usedRange };
}

/**
 * The disk a lip-sync job's raw decoded frames may fill (execution design paragraph before §9.4): the configured share of
 * its instance class's disk, the rest left to its downloaded inputs and its encoded output.
 * @param diskGb - The class's disk in GB (10^9 bytes, as Cloudflare publishes it).
 * @param share - The configured `encoding.raw_disk_share`.
 * @returns The bytes.
 * @throws {never} Never.
 */
export function lipsyncRawDiskBytes(diskGb: number, share: number): number {
  return Math.floor(diskGb * 1_000_000_000 * share);
}

/**
 * The crop file a person's clip writes (execution design paragraph before §9.4): one crop for each source frame the result
 * uses after the clip's forward decode has passed it.
 * @param sources - The source frame of each result frame.
 * @param cropSize - The crop side.
 * @returns The bytes.
 * @throws {never} Never.
 */
export function lipsyncClipCropBytes(sources: readonly number[], cropSize: number): number {
  return lipsyncClipCropFrames(sources).length * lipsyncPictureBytes(cropSize, cropSize, false);
}

/** Half-open result frames. */
type ResultWindow = { start: number; end: number };

/**
 * Split a window evenly into parts.
 * @param window - The window.
 * @param parts - The part count, at most its length.
 * @returns The parts in order.
 * @throws {never} Never.
 */
function evenParts(window: ResultWindow, parts: number): ResultWindow[] {
  const length = window.end - window.start;
  return Array.from({ length: parts }, (_unused, at) => ({ start: window.start + Math.floor((at * length) / parts), end: window.start + Math.floor(((at + 1) * length) / parts) }));
}

/**
 * The composite chunks (frames-split §5.4; execution design paragraph before §9.4): the result split evenly into the fewest
 * chunks each within the chunk share, across loop and bounce segment boundaries; a chunk whose source frames go back decodes
 * its union source window to a raw file, so one whose window is over the disk budget is cut at its segment boundaries and
 * each piece that still goes back is split evenly until its window fits.
 * @param input - The result's source frames, its monotonic segments, a window's job seconds, the share, a source window's
 * raw bytes and the disk budget.
 * @param input.sources - The source frame of each result frame.
 * @param input.segments - The monotonic segments in result order.
 * @param input.seconds - One chunk's job seconds, its start included.
 * @param input.shareSeconds - The chunk share.
 * @param input.rawBytes - The raw bytes of a decoded source window.
 * @param input.diskBytes - The raw disk budget.
 * @returns Half-open result-frame windows tiling the result.
 * @throws {RangeError} When the result is empty or one result frame alone is over the share.
 */
export function lipsyncCompositeChunks(input: { sources: readonly number[]; segments: readonly { resultStart: number; resultEnd: number }[];
  seconds: (window: ResultWindow) => number; shareSeconds: number; rawBytes: (span: ResultWindow) => number; diskBytes: number }): ResultWindow[] {
  const { sources, segments, seconds, shareSeconds, rawBytes, diskBytes } = input;
  const whole = { start: 0, end: sources.length };
  if (whole.end === 0) throw new RangeError("Expected a result frame");
  // Splitting never lowers the total work, so the whole's seconds over the share is the least chunk count.
  let timed: ResultWindow[] | null = null;
  for (let parts = Math.min(whole.end, Math.max(1, Math.ceil(seconds(whole) / shareSeconds))); timed === null && parts <= whole.end; parts += 1) {
    const windows = evenParts(whole, parts);
    if (windows.every((window) => seconds(window) <= shareSeconds)) timed = windows;
  }
  if (timed === null) throw new RangeError("One lip-sync result frame alone is over the chunk share");
  /**
   * Whether a window streams its source or its raw source window fits the disk.
   * @param window - The window.
   * @returns True when it fits.
   * @throws {never} Never.
   */
  const fits = (window: ResultWindow): boolean => { const span = lipsyncSourceSpan(sources, window); return !span.goesBack || rawBytes(span) <= diskBytes; };
  // ponytail: an oversized chunk is cut at every segment boundary; merge neighbouring pieces if the chunk count matters.
  return timed.flatMap((chunk) => fits(chunk) ? [chunk] : segments
    .map((segment) => ({ start: Math.max(segment.resultStart, chunk.start), end: Math.min(segment.resultEnd, chunk.end) }))
    .filter((piece) => piece.end > piece.start)
    .flatMap((piece) => {
      // A single result frame never goes back, so this ends.
      for (let parts = 1; ; parts += 1) {
        const windows = evenParts(piece, parts);
        if (windows.every(fits)) return windows;
      }
    }));
}
