// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The transitions runner on the frozen plan and the frame grid (inner#2047 execution design §13.5; frames-split §5.4 dispatch
 * and job identity rows, §7.17 `chunk_encode`, `transition_window` and `stitch` rows, §7.19). Each pickup rebuilds the
 * timeline from the frozen draft and each clip's frozen grid, then runs the frozen layout as it is in one stage: a
 * `chunk_encode` on the run's standard-4 class for each encode window, on the clip it lies in; a `transition_window` on the
 * frozen GL class for each window chunk. Every job of that stage already opened is read before any is opened. Then one
 * `stitch` over every chunk in output order, with both clips' audio and the crossfade window (none for a Cut), is staged;
 * the commit point registers it.
 */
import type { AcceptedMiniToolExecution } from "@breatic/domain";
import { videoPresentationWorkKeyFor, type MiniToolPlanRecipe } from "@breatic/shared";
import { miniToolById, planVideoTimeline, transitionFitRect, videoContainerJobId, type VideoContainerJobSpec, type VideoToolDraftById } from "@breatic/shared/mini-tools";
import { advanceChunks, advanceStaged, type ContainerRun, type ContainerStep } from "@worker/handlers/mini-tool/container-steps.js";
import { failedResult, type VideoToolPickup } from "@worker/handlers/mini-tool/run-video-tool.js";
import { planColorOf } from "@worker/handlers/frozen-plan-facts.js";
import { chunkInputId, chunkRefsOf, segmentTarget, toolInputOf, windowOf, type FrameWindow, type ToolInput } from "@worker/handlers/video-presentation-recipes.js";
import { StillRunning } from "@worker/handlers/still-running.js";

type Transitions = Extract<AcceptedMiniToolExecution, { tool: "video.transitions" }>;
type Profile = Extract<MiniToolPlanRecipe, { kind: "transition_window" }>["profile"];
/** One clip as the runner reads it: its frozen version, its tool source and its place on the output grid. */
interface Clip { version: Transitions["presentations"][string]; input: ToolInput; placement: { startFrame: number; inFrame: number }; frameCount: number }

/**
 * The input id a job binds clip `at` under, fixed per clip so a rebuilt request is the same request.
 * @param at - The clip's place in the timeline.
 * @returns A UUID distinct from a chunk's.
 * @throws {never} Never.
 */
const clipInputId = (at: number): string => `00000000-0000-4000-8002-${String(at).padStart(12, "0")}`;
/**
 * The input id a stitch reads clip `at`'s original audio under, when its frames come from an edit file (§4.4).
 * @param at - The clip's place in the timeline.
 * @returns A UUID distinct from a chunk's and a clip's.
 * @throws {never} Never.
 */
const clipAudioId = (at: number): string => `00000000-0000-4000-8003-${String(at).padStart(12, "0")}`;

/**
 * One pickup of a transitions run, walked once reading only what is opened and, when that would open new work and nothing
 * failed, again opening it (frames-split §7.19).
 * @param execution - The frozen run.
 * @param userId - Who ran the tool.
 * @param deadlineAt - The task deadline.
 * @returns The one output once it is reported or failed, and whether a job still runs.
 * @throws {Error} When the frozen draft no longer plans a timeline, or persistence or grants fail.
 */
export async function runMiniToolTransitions(execution: Transitions, userId: string, deadlineAt: number): Promise<VideoToolPickup> {
  const { layout, taskId } = execution;
  // The frozen profile was built with the configured x264 preset; the plan hash binds it.
  const profile = execution.profile as Profile;
  const draft = execution.draft as VideoToolDraftById["video.transitions"];
  const timeline = planVideoTimeline(draft.params.clips, Object.fromEntries(Object.entries(execution.presentations).map(([inputId, version]) => [inputId, version.display.fps])));
  // Each clip's frozen version gives its grid and tool source (§7.16); the container places its grid frames on the output.
  const clips: Clip[] = timeline.clips.map((placed, at) => {
    const version = execution.presentations[placed.inputId];
    const sourceKey = execution.sourceKeys[placed.inputId];
    if (version === undefined || sourceKey === undefined) throw new Error("A transitions clip has no frozen input");
    return { version, input: toolInputOf(version, sourceKey, clipInputId(at), clipAudioId(at)),
      placement: { startFrame: placed.startFrame, inFrame: placed.inFrame }, frameCount: placed.frameCount };
  });
  const boundary = timeline.window?.startFrame ?? clips[1]!.placement.startFrame;
  /**
   * One recipe entry for each of the two clips, typed as the recipe's clip pair.
   * @param make - One clip's entry from the clip and its order.
   * @returns The pair.
   * @throws {never} Never.
   */
  const both = <T>(make: (clip: Clip, at: number) => T): [T, T] => [make(clips[0]!, 0), make(clips[1]!, 1)];
  // Where each clip sits on the output frame, the one rectangle its window chunks use (§7.17).
  const fits = clips.map((clip) => transitionFitRect(clip.version.display, profile));
  const run: ContainerRun = { taskId, projectId: execution.projectId, sourceKey: execution.sourceKey, container: execution.container, log: "transitions" };
  const contentType = profile.alpha ? "video/webm" : "video/mp4";
  /**
   * One work chunk: a done output is pinned with the run, a failed attempt's output retired with its result.
   * @param spec - The chunk's §5.4 id per attempt.
   * @param build - Its recipe and bound inputs.
   * @param gl - Whether it runs on the frozen GL class.
   * @returns The step.
   * @throws {never} Never.
   */
  const work = (spec: (attempt: number) => VideoContainerJobSpec, build: () => { recipe: MiniToolPlanRecipe; inputs: ToolInput["inputs"] }, gl: boolean): ContainerStep => ({
    contentType, jobId: (attempt) => videoContainerJobId(spec(attempt)), outputKey: (id) => videoPresentationWorkKeyFor(execution.sourceKey, id),
    failed: (reason) => ({ failed: reason }), build: () => Promise.resolve(build()),
    ...(gl ? { containerClass: execution.windowContainer.containerClass, limits: execution.windowContainer.limits } : {}) });
  const planned: { window: FrameWindow; step: ContainerStep }[] = layout.encode.map((window, k) => {
    const clip = clips[window.end <= boundary ? 0 : 1]!;
    // The clip's own display size and plan matrix: the container fits it into the profile (`transitionFitRect`).
    return { window, step: work((attempt) => ({ kind: "run-chunk", taskId, output: 0, chunk: k, attempt }), () => ({
      recipe: { kind: "chunk_encode", ...windowOf(clip.input, window, { ...segmentTarget(clip.version, profile.encode), format: undefined }), profile, placement: clip.placement },
      inputs: clip.input.inputs.slice(0, 1) }), false) };
  });
  const window = timeline.window;
  for (const [k, frames] of layout.window.entries()) {
    if (window === null) throw new Error("A Cut has no transition window");
    planned.push({ window: frames, step: work((attempt) => ({ kind: "run-window", taskId, output: 0, chunk: k, attempt }), () => ({
      recipe: { kind: "transition_window", frames: { start: frames.start, end: frames.end }, window: { startFrame: window.startFrame, frameCount: window.frameCount },
        transition: window.kind, profile,
        // Each clip converts by its own plan's matrix and tone mapping before the blend.
        clips: both((clip, at) => {
          const { colorMatrix, toneMap } = planColorOf(clip.version);
          return { inputId: clip.input.inputId, grid: clip.input.grid, source: clip.input.source, placement: clip.placement, colorMatrix, toneMap, fit: fits[at]! };
        }) },
      inputs: clips.map((clip) => clip.input.inputs[0]!) }), true) });
  }
  const output = miniToolById(execution.tool)?.outputs?.[0];
  if (output === undefined) throw new Error("video.transitions declares no output");
  /**
   * One walk: every encode and window chunk in one stage, then the staged stitch.
   * @param open - Whether new work may start.
   * @returns Whether it would open new work, or the pickup's outcome.
   * @throws {Error} When persistence or grants fail.
   */
  const walk = async (open: boolean): Promise<"unopened" | VideoToolPickup> => {
    const pickup: VideoToolPickup = { results: new Map(), waiting: false };
    try {
      const ended = await advanceChunks(run, planned.map((chunk) => chunk.step), deadlineAt, open);
      if ("unopened" in ended) return "unopened";
      if (!("keys" in ended)) { pickup.results.set(0, failedResult(ended.failed)); return pickup; }
      const chunks = planned.map((chunk, at) => ({ ...chunk.window, key: ended.keys[at]! })).sort((left, right) => left.start - right.start);
      // Each clip's original audio over exactly the output frames it shows, from its in frame; a source with no audio track
      // plays as silence. The original is the tool source itself, or bound beside its edit file.
      const originals = clips.map((clip) => clip.input.inputs.at(-1)!);
      const written = await advanceStaged(run, { stepKey: "out:0:stitch", namePrefix: output.namePrefix, container: profile.alpha ? "webm" : "mp4", retire: chunks.map((chunk) => chunk.key),
        build: () => Promise.resolve({ inputs: [...originals, ...chunks.map((chunk, at) => ({ inputId: chunkInputId(at), storageKey: chunk.key }))],
          recipe: { kind: "stitch", profile, chunks: chunkRefsOf(chunks),
            clips: both((clip, at) => ({ inputId: originals[at]!.inputId, grid: clip.input.grid, placement: clip.placement, frameCount: clip.frameCount, audio: true })),
            crossfade: window === null ? null : { startFrame: window.startFrame, frameCount: window.frameCount } } }) }, userId, deadlineAt, open);
      if ("unopened" in written) return "unopened";
      pickup.results.set(0, "failed" in written ? failedResult(written.failed) : { status: "reported" });
    } catch (error) {
      if (!(error instanceof StillRunning)) throw error;
      pickup.waiting = true;
    }
    return pickup;
  };
  const first = await walk(false);
  if (first !== "unopened") return first;
  const second = await walk(true);
  return second === "unopened" ? { results: new Map(), waiting: true } : second;
}
