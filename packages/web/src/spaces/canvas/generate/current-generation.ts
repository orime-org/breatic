// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * What a node's panel would run right now: the mode, model and params in
 * effect, resolved by the same rules the panels resolve by.
 *
 * The node stores choices that can be stale — a mode this deployment no longer
 * serves, a model picked under another mode, a param set in another mode. The
 * attach snapshot hands the agent both the stored data and this
 * answer, so it can tell what is written from what would actually run.
 */

import {
  applyForcesInMode,
  missingSources,
  paramsForMode,
  RELAXED_MODERATION,
  type GenerationNodeType,
  type ModelCatalog,
  type ModelEntry,
} from '@breatic/shared';

import type { KeyPlan } from '@web/data/api/byok';
import type { ContentNodeView } from '@web/data/yjs/node-view';
import { AUDIO_MODE_OPTIONS } from '@web/spaces/canvas/generate/audio-mode-options';
import { buildAudioPanelViewModel, withListDefaultVoice } from '@web/spaces/canvas/generate/audio-panel-view-model';
import { withGatewayParams } from '@web/spaces/canvas/generate/gateway-params';
import { IMAGE_MODE_OPTIONS } from '@web/spaces/canvas/generate/image-mode-selection';
import { modelsForModality } from '@web/spaces/canvas/generate/modality-buckets';
import { resolveModelSwitch } from '@web/spaces/canvas/generate/model-params';
import { withStyleImages } from '@web/spaces/canvas/generate/style-picks';
import { wireParams } from '@web/spaces/canvas/generate/stand-in';
import {
  filterAvailableModes,
  filterModelsByMode,
  pickModelForMode,
  resolveAvailableMode,
} from '@web/spaces/canvas/generate/mode-selection';
import { VIDEO_MODE_OPTIONS } from '@web/spaces/canvas/generate/video-mode-options';

/** The generation a node would run if its panel's Generate were pressed now. */
export interface CurrentGeneration {
  readonly mode: string;
  readonly model: string;
  /** The settings as chosen, each coming back once nothing forces it. */
  readonly params: Record<string, unknown>;
  /** The settings that run at another value than the chosen one, at the value they run at. */
  readonly forced?: Record<string, unknown>;
  /** Set when it goes out with relaxed moderation, which `params` leaves out. */
  readonly relaxed?: true;
}

const MODE_OPTIONS: Readonly<Record<GenerationNodeType, readonly { value: string }[]>> = {
  image: IMAGE_MODE_OPTIONS,
  video: VIDEO_MODE_OPTIONS,
  audio: AUDIO_MODE_OPTIONS,
};

/**
 * Resolves what a node would run right now.
 * @param kind - The node's generating type.
 * @param content - The node's content view.
 * @param catalog - The model catalog, or undefined before it arrives.
 * @param firstVoiceOf - The first voice of a model's list, which the audio
 *   panel sends when nobody picked one; undefined when it is not known.
 * @param keyPlan - Whose key the Project's runs use: a draft is one on our gateway alone (inner#2410). Undefined when
 *   it was not read: a draft is then off, and relaxed moderation as the node holds it, as on the panels.
 * @returns The generation in effect, or null when the catalog is missing or
 *   serves nothing for this type.
 */
export function currentGeneration(
  kind: GenerationNodeType,
  content: ContentNodeView,
  catalog: ModelCatalog | undefined,
  firstVoiceOf: (model: string) => { id: string } | null | undefined,
  keyPlan?: KeyPlan,
): CurrentGeneration | null {
  const models = modelsForModality(catalog, kind);
  const mode = resolveAvailableMode(content.mode, filterAvailableModes(MODE_OPTIONS[kind], models));
  if (!mode) return null;
  const modeModels = filterModelsByMode(models, mode);
  const name = pickModelForMode(content.model, mode, content.modelByMode, modeModels);
  const entry = modeModels.find((m) => m.name === name);
  if (!entry) return null;
  // As the run sends them: the side of a stand-in not in use and its switch
  // stay behind, and so do params declared for other modes. Relaxed moderation
  // stays behind too: the Agent is never offered it (inner#2376), so that a
  // run has it is said beside the params.
  const own = paramsForMode(
    wireParams(
      entry,
      kind === 'audio'
        ? audioParams(content, models, mode, firstVoiceOf)
      // The image and video panels send the style images the model takes.
        : withStyleImages(entry, mode, content.styleImageUrls, resolveModelSwitch(content, entry).params).params,
    ),
    entry.params,
    mode,
  );
  const { [RELAXED_MODERATION]: _switch, ...params } = own;
  const relaxed = withGatewayParams(entry, own, keyPlan)[RELAXED_MODERATION] === true;
  const running = applyForcesInMode(entry.forces ?? [], withGatewayParams(entry, params, keyPlan), missingSources(entry, mode, {})).params;
  const forced = Object.entries(running).filter(([key, value]) => value !== params[key]);
  return { mode, model: entry.name, params, ...(forced.length > 0 ? { forced: Object.fromEntries(forced) } : {}), ...(relaxed && { relaxed }) };
}

/**
 * The audio panel's params: the node's own, plus the list's first voice where
 * nobody picked one, by the panel's own two steps.
 * @param content - The node's content view.
 * @param models - The audio models on offer.
 * @param mode - The mode in effect.
 * @param firstVoiceOf - The first voice of a model's list.
 * @returns The params.
 */
function audioParams(
  content: ContentNodeView,
  models: ModelEntry[],
  mode: string,
  firstVoiceOf: (model: string) => { id: string } | null | undefined,
): Record<string, unknown> {
  const vm = buildAudioPanelViewModel({ nodeId: '', nodes: [{ id: '', type: 'audio', data: content }], edges: [], models, mode });
  // Asked for only where the panel asks for it.
  const first = vm.voiceRequired && !vm.voiceChosen ? firstVoiceOf(vm.model) : undefined;
  return withListDefaultVoice(vm, first).params;
}
