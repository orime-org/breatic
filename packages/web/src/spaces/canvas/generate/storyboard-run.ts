// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Multi-shot's part of one video run, one answer for the submit's
 * gate and its payload.
 *
 * Off Multi-shot the main prompt goes out and nothing else. On it every
 * shot goes out in place of the main prompt -- in Kling's own field, or
 * written into one prompt for a model with no field for shots -- and those
 * same shots are what the execute gate judges. The shots' words are read
 * straight off their fragments (`fragment-prompt.ts`), so what is judged and
 * what is sent are the same string.
 */

import { storyboardSend, type ExecuteGateInput, type StoryboardSpec } from '@breatic/shared';
import type * as Y from 'yjs';

import type { ReferenceRailItem } from '@web/spaces/canvas/generate/derive-references';
import { serializePromptFragment } from '@web/spaces/canvas/generate/fragment-prompt';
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
  /** Whether the main prompt goes out; false on Multi-shot. */
  readonly sendsPrompt: boolean;
  /** The prompt sent in place of the main one: the shots written out, for a model with no field for them. */
  readonly writtenPrompt: string | undefined;
  /** The params to merge into the payload. */
  readonly params: Record<string, unknown>;
  /** The shots for the execute gate, on Multi-shot only. */
  readonly gate: ExecuteGateInput['storyboard'];
}

/** No shots in the run. */
const NONE: StoryboardRun = { sendsPrompt: true, writtenPrompt: undefined, params: {}, gate: undefined };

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
    prompt: serializePromptFragment(shot.prompt, pool, tokens),
    duration: shot.duration,
  }));
  const send = storyboardSend(spec, written);
  return {
    sendsPrompt: false,
    writtenPrompt: send.prompt,
    params: send.params,
    gate: {
      shots: written.map((shot) => ({ text: shot.prompt, duration: shot.duration })),
      total,
      maxShots: spec.maxShots,
      maxChars: spec.maxChars,
    },
  };
}
