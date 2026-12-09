// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Multi-shot, a control inside the video modes (inner#2192): which modes a
 * model can write shots in, whether a node is on single shot or multi-shot,
 * and the prompt a run sends for the shots.
 *
 * A node keeps one list of shots across its modes. A model takes shots
 * through a `fill: storyboard` list param declared for the modes it takes them
 * in, with an `into_prompt` template: its shots are written into the prompt.
 */

import { appliesInMode } from "@shared/param-modes.js";
import type { ParamDescriptor } from "@shared/types/model-catalog.js";

/** The most shots a run takes, whatever a model allows. */
export const MULTI_SHOT_MAX_SHOTS = 6;

/** A model's storyboard in a mode, as its catalog entry declares it. */
export interface StoryboardSpec {
  /** The list param the shots are read from for the prompt. */
  readonly shotsParam: string;
  /** The field of a shot that carries its seconds, when a shot has one. */
  readonly secondsField: string | undefined;
  /**
   * The model's own param that each shot's seconds have to add up to: the
   * one named like the seconds field of a shot. Undefined when it has none.
   */
  readonly totalParam: string | undefined;
  /** The most shots it takes: its own limit, never above the mode's. */
  readonly maxShots: number;
  /** The template each shot is written into the prompt with. */
  readonly intoPrompt: string;
  /** The template the first shot is written with instead, where the model declares one. */
  readonly firstIntoPrompt: string | undefined;
}

/**
 * The storyboard a model declares for a mode: its `fill: storyboard` list
 * param and the template its shots are written into the prompt with. It says
 * the model can write shots in this mode; whether a node has them on is
 * `effectiveShots`.
 * @param params - The model's params.
 * @param mode - The mode the panel is in.
 * @returns The spec, or undefined where the model takes no shots in this mode.
 */
export function storyboardSpec(
  params: Readonly<Record<string, ParamDescriptor>>,
  mode: string,
): StoryboardSpec | undefined {
  const shots = Object.entries(params).find(
    ([, spec]) => spec.fill === "storyboard" && spec.type === "items" && appliesInMode(spec, mode),
  );
  if (shots === undefined) return undefined;
  const [shotsParam, spec] = shots;
  if (spec.into_prompt === undefined) return undefined;
  const seconds = Object.keys(spec.fields ?? {}).find((field) => field !== "prompt");
  return {
    shotsParam,
    secondsField: seconds,
    totalParam: seconds !== undefined && seconds in params ? seconds : undefined,
    maxShots: Math.min(spec.max_items ?? MULTI_SHOT_MAX_SHOTS, MULTI_SHOT_MAX_SHOTS),
    intoPrompt: spec.into_prompt,
    firstIntoPrompt: spec.first_into_prompt,
  };
}

/** Which of the Shots control's two choices a node is on. */
export type ShotsChoice = "single" | "multi";

/**
 * The Shots choice a node is on in a mode: multi-shot when the node has it on
 * and the model takes shots there, else single shot.
 * @param spec - The model's storyboard in this mode, undefined where it takes no shots.
 * @param multiShot - The node's `multiShot` field.
 * @returns The choice.
 */
export function effectiveShots(spec: StoryboardSpec | undefined, multiShot: unknown): ShotsChoice {
  return spec !== undefined && multiShot === true ? "multi" : "single";
}

/** One shot as a run sends it: its words as plain text and its seconds. */
export interface StoryboardShotInput {
  readonly prompt: string;
  readonly duration: number;
}

/**
 * The prompt a multi-shot run sends in place of the main one: every shot
 * written out with the model's `into_prompt` template, each on its own line,
 * with its place and its running seconds.
 * @param spec - The model's storyboard.
 * @param shots - The shots, in order, with their words already plain text.
 * @returns The prompt.
 */
export function storyboardPrompt(spec: StoryboardSpec, shots: readonly StoryboardShotInput[]): string {
  let start = 0;
  return shots
    .map((shot, index) => {
      const end = start + shot.duration;
      const template = index === 0 && spec.firstIntoPrompt !== undefined ? spec.firstIntoPrompt : spec.intoPrompt;
      const line = template
        // Function replacements: a string one reads `$&`, `$$` and the like
        // in the user's words as patterns.
        .replaceAll("{n}", () => String(index + 1))
        .replaceAll("{start}", () => String(start))
        .replaceAll("{end}", () => String(end))
        .replaceAll("{at}", () => clockOf(start))
        .replaceAll("{prompt}", () => shot.prompt);
      start = end;
      return line;
    })
    .join("\n");
}

/**
 * Seconds as minutes:seconds.milliseconds, the cut time MiniMax's shot lines read.
 * @param seconds - Seconds from the start of the video.
 * @returns The time, such as `01:05.500`.
 */
function clockOf(seconds: number): string {
  const minutes = String(Math.floor(seconds / 60)).padStart(2, "0");
  return `${minutes}:${(seconds % 60).toFixed(3).padStart(6, "0")}`;
}
