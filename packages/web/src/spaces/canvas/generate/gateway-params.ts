// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The params only our gateway serves, on a generation panel: relaxed moderation (inner#2376), which only a Project
 * whose payer has an enterprise agreement in force may turn on and the server judges again before a run, and a
 * Seedance 2.5 draft (inner#2410), which its final is made from on the same gateway.
 */

import { RELAXED_MODERATION, type ModelEntry } from '@breatic/shared';

import type { KeyPlan } from '@web/data/api/byok';

/** The switch that makes a Seedance 2.5 run a draft (inner#2410). */
export const DRAFT = 'draft';

/** The params a run has only on our gateway. */
const GATEWAY_ONLY: readonly string[] = [RELAXED_MODERATION, DRAFT];

/**
 * Whether a model's runs go to our gateway: it has a gateway binding here, the key plan is read, and the payer's own
 * key does not run it.
 * @param model - The model.
 * @param plan - The Project's key plan; undefined until it is read.
 * @returns True when they do.
 */
function onGateway(model: ModelEntry, plan: KeyPlan | undefined): boolean {
  return plan !== undefined && model.availability.exclusive !== undefined && plan.models[model.name] === undefined;
}

/**
 * The models as a panel's controls draw them: one whose runs do not go to our gateway (no gateway binding here, or the
 * payer's own key), or before the key plan is read, has no switch for the params only the gateway serves; a payer
 * without an enterprise agreement still sees relaxed moderation, dimmed.
 * @param models - The models on offer.
 * @param plan - The Project's key plan; undefined until it is read.
 * @returns The models; one with nothing to hide is the same entry.
 */
export function panelModels(models: readonly ModelEntry[], plan: KeyPlan | undefined): ModelEntry[] {
  return models.map((model) => {
    if (onGateway(model, plan) || !GATEWAY_ONLY.some((name) => Object.hasOwn(model.params, name))) return model;
    return { ...model, params: Object.fromEntries(Object.entries(model.params).filter(([name]) => !GATEWAY_ONLY.includes(name))) };
  });
}

/**
 * A run's params with the gateway's params as the run can have them: relaxed moderation off where its payer may not
 * turn it on or its model does not run on our gateway, a draft off where the run does not go to our gateway, else as
 * the node holds them.
 * @param model - The run's model, if any.
 * @param params - The run's params.
 * @param plan - The Project's key plan; undefined until it is read.
 * @returns The params, the same object when nothing changes.
 */
export function withGatewayParams(model: ModelEntry | undefined, params: Record<string, unknown>, plan: KeyPlan | undefined): Record<string, unknown> {
  if (model === undefined) return params;
  const relaxedOff = params[RELAXED_MODERATION] === true
    && (model.availability.exclusive === undefined || plan?.relaxedModeration === false || plan?.models[model.name] !== undefined);
  const draftOff = params[DRAFT] === true && !onGateway(model, plan);
  if (!relaxedOff && !draftOff) return params;
  return { ...params, ...(relaxedOff && { [RELAXED_MODERATION]: false }), ...(draftOff && { [DRAFT]: false }) };
}

/**
 * Whether a run's params ask relaxed moderation of a Project whose key plan says this browser is in mainland China,
 * where it does not run (inner#2429): the params are what the run sends, past {@link withGatewayParams}.
 * @param params - The run's params as it sends them.
 * @param plan - The Project's key plan; undefined until it is read.
 * @returns True when the run is stopped here.
 */
export function relaxedRefusedHere(params: Readonly<Record<string, unknown>>, plan: KeyPlan | undefined): boolean {
  return params[RELAXED_MODERATION] === true && plan?.inMainlandChina === true;
}
