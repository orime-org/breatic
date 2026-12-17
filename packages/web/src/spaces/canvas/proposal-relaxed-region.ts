// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Whether a proposal card's Run asks relaxed moderation from mainland China
 * (inner#2429), decided on the canvas as the group lands, before anything is
 * written.
 */

import { runsOnRun, type CanvasProposal, type ModelCatalog } from '@breatic/shared';
import { catalogEntryOf } from '@breatic/shared/mini-tools';
import type { KeyPlan } from '@web/data/api/byok';
import type { CanvasNodeView } from '@web/data/yjs/canvas-space';
import { relaxedRefusedHere, withGatewayParams } from '@web/spaces/canvas/generate/gateway-params';
import { namedExisting, withCurrentProposalModels } from '@web/spaces/canvas/use-node-creation';

/**
 * Whether any step the card runs would send relaxed moderation from mainland China, judged by what lands: a new node
 * runs with the card's params, a node already on the canvas with the record placement writes for it. The Agent's
 * read of a node never holds relaxed moderation, so the canvas's record is what carries it. Each goes through
 * {@link withGatewayParams} as the panel's run does.
 * @param asked - The card's group.
 * @param views - The canvas's nodes now.
 * @param catalog - The model catalog.
 * @param plan - The Project's key plan; undefined until it is read.
 * @returns True when the Run is stopped here.
 */
export function landingRefusedHere(asked: CanvasProposal, views: readonly CanvasNodeView[], catalog: ModelCatalog, plan: KeyPlan | undefined): boolean {
  if (plan?.inMainlandChina !== true) return false;
  const proposal = withCurrentProposalModels(asked);
  const named = namedExisting(proposal, views, catalog);
  return proposal.nodes.some((node, i) => {
    if (!runsOnRun(node) || node.model === undefined) return false;
    const params = named.get(i)?.paramsByModel?.[node.model] ?? node.params ?? {};
    return relaxedRefusedHere(withGatewayParams(catalogEntryOf(catalog, node.model), params, plan), plan);
  });
}
