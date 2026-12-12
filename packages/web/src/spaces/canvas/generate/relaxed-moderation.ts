// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Relaxed moderation on a generation panel (inner#2376): only runs on our gateway can have it, and only a Project
 * whose payer has an enterprise agreement in force may turn it on, which the server judges again before a run.
 */

import { RELAXED_MODERATION, type ModelEntry } from '@breatic/shared';

import type { KeyPlan } from '@web/data/api/byok';

/**
 * The models as a panel's controls draw them: one whose runs do not go to our gateway (no gateway binding here, or the
 * payer's own key), or before the key plan is read, has no switch for it; a payer without an enterprise agreement still
 * sees it, dimmed.
 * @param models - The models on offer.
 * @param plan - The Project's key plan; undefined until it is read.
 * @returns The models; one with nothing to hide is the same entry.
 */
export function panelModels(models: readonly ModelEntry[], plan: KeyPlan | undefined): ModelEntry[] {
  return models.map((model) => {
    const { [RELAXED_MODERATION]: relaxed, ...params } = model.params;
    const shown = plan !== undefined && model.availability.exclusive !== undefined && plan.models[model.name] === undefined;
    return relaxed === undefined || shown ? model : { ...model, params };
  });
}

/**
 * A run's params with relaxed moderation as the run can have it: off where its payer may not turn it on or its model
 * does not run on our gateway, else as the node holds it.
 * @param model - The run's model, if any.
 * @param params - The run's params.
 * @param plan - The Project's key plan; undefined until it is read.
 * @returns The params, the same object when nothing changes.
 */
export function withRelaxedModeration(model: ModelEntry | undefined, params: Record<string, unknown>, plan: KeyPlan | undefined): Record<string, unknown> {
  if (model === undefined || params[RELAXED_MODERATION] !== true) return params;
  const refused = model.availability.exclusive === undefined || plan?.relaxedModeration === false || plan?.models[model.name] !== undefined;
  return refused ? { ...params, [RELAXED_MODERATION]: false } : params;
}
