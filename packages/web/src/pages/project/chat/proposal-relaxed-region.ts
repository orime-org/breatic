// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Whether a proposal card's Run asks relaxed moderation from mainland China
 * (inner#2429), decided before anything is placed.
 */

import { runsOnRun, type CanvasProposal, type ModelCatalog } from '@breatic/shared';
import { catalogEntryOf } from '@breatic/shared/mini-tools';
import type { KeyPlan } from '@web/data/api/byok';
import { relaxedRefusedHere, withGatewayParams } from '@web/spaces/canvas/generate/gateway-params';

/**
 * Whether any step the card runs would send relaxed moderation from mainland China. A new node runs with the card's
 * params. A node already on the canvas runs as the Agent read it (`before`, which the press finds unchanged or stops
 * on): on the same model with the card's changes laid over its params, on another model with the card's params alone,
 * as placement lands them and the server judges them. Each goes through {@link withGatewayParams} as the panel's run does.
 * @param proposal - The card's group.
 * @param catalog - The model catalog.
 * @param plan - The Project's key plan; undefined until it is read.
 * @returns True when the Run is stopped here.
 */
export function proposalRefusedHere(proposal: CanvasProposal, catalog: ModelCatalog, plan: KeyPlan | undefined): boolean {
  if (plan?.inMainlandChina !== true) return false;
  return proposal.nodes.filter(runsOnRun).some((node) => {
    const read = node.before?.generation;
    const model = node.model ?? read?.model;
    if (model === undefined) return false;
    const params = read !== undefined && model === read.model ? { ...read.params, ...node.params } : (node.params ?? {});
    return relaxedRefusedHere(withGatewayParams(catalogEntryOf(catalog, model), params, plan), plan);
  });
}
