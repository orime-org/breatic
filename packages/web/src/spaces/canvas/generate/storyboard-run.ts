// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Multi-shot's part of one video run, one answer for the submit's
 * gate and its payload.
 *
 * Off Multi-shot the main prompt goes out and nothing else. On it every
 * shot is written into one prompt that goes out in place of the main one,
 * and those same shots are what the execute gate judges. The shots' words are read
 * straight off their fragments (`fragment-prompt.ts`), so each shot is judged as
 * it is sent; what a mentioned pose image means goes ahead of all the shots and
 * is not judged (inner#1827).
 */

import { storyboardPrompt, type ExecuteGateInput, type StoryboardSpec } from '@breatic/shared';
import type * as Y from 'yjs';

import type { ReferenceRailItem } from '@web/spaces/canvas/generate/derive-references';
import { mentionedSourceIds, promptFragmentWords } from '@web/spaces/canvas/generate/fragment-prompt';
import { withPoseWords } from '@web/spaces/canvas/generate/reference-mention';
import type { MentionTokens } from '@web/spaces/canvas/generate/reference-urls';
import type { VideoPanelViewModel } from '@web/spaces/canvas/generate/video-panel-view-model';

/**
 * The storyboard a run writes its shots out by: defined only on Multi-shot (inner#2192).
 * @param vm - The panel's view model.
 * @returns The model's storyboard spec on Multi-shot, else undefined.
 */
export function shotsOn(vm: Pick<VideoPanelViewModel, 'shots' | 'storyboard'>): StoryboardSpec | undefined {
  return vm.shots === 'multi' ? vm.storyboard : undefined;
}

/**
 * The total seconds a run's shots have to add up to.
 * @param spec - The model's storyboard.
 * @param params - The run's params.
 * @returns The total, 0 when the model names none.
 */
export function totalOf(spec: StoryboardSpec | undefined, params: Readonly<Record<string, unknown>>): number {
  const raw = spec?.totalParam === undefined ? undefined : params[spec.totalParam];
  return typeof raw === 'number' ? raw : 0;
}

/** What the shots add to a run. */
export interface StoryboardRun {
  /** The prompt sent in place of the main one: the shots written out, after what each pose image they mention means; undefined off Multi-shot, where the main prompt goes out. */
  readonly writtenPrompt: string | undefined;
  /** The shots for the execute gate, on Multi-shot only. */
  readonly gate: ExecuteGateInput['storyboard'];
}

/** No shots in the run. */
const NONE: StoryboardRun = { writtenPrompt: undefined, gate: undefined };

/**
 * The shots' part of a run.
 * @param spec - The current model's storyboard in the current mode (`storyboardSpec`), undefined off Multi-shot.
 * @param shots - The node's shots, in order.
 * @param total - The run's total seconds.
 * @param pool - The node's reference rows, for what a text chip says.
 * @param tokens - Each media chip's words, by source id.
 * @returns What goes into the run.
 */
export function storyboardRun(
  spec: StoryboardSpec | undefined,
  shots: ReadonlyArray<{ readonly prompt: Y.XmlFragment; readonly duration: number }>,
  total: number,
  pool: ReadonlyArray<ReferenceRailItem>,
  tokens: MentionTokens,
): StoryboardRun {
  if (spec === undefined) return NONE;
  const written = shots.map((shot) => ({
    prompt: promptFragmentWords(shot.prompt, pool, tokens),
    duration: shot.duration,
  }));
  return {
    writtenPrompt: withPoseWords(storyboardPrompt(spec, written), shots.flatMap((shot) => mentionedSourceIds(shot.prompt, pool)), pool, tokens),
    gate: {
      shots: written.map((shot) => ({ text: shot.prompt, duration: shot.duration })),
      total,
      maxShots: spec.maxShots,
    },
  };
}
