// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Whether a proposal card's Run asks relaxed moderation from mainland China
 * (inner#2429), decided before anything is placed.
 */

import { runsOnRun, type CanvasProposal, type ModelCatalog } from '@breatic/shared';
import { catalogEntryOf } from '@breatic/shared/mini-tools';
import type { KeyPlan } from '@web/data/api/byok';
import { readCanvasGraph } from '@web/data/yjs/canvas-space';
import { relaxedRefusedHere, withGatewayParams } from '@web/spaces/canvas/generate/gateway-params';

/** A canvas node's generation fields, as the card overlays its changes on them. */
interface NodeGeneration {
  model?: string;
  paramsByModel?: Record<string, Record<string, unknown> | undefined>;
}

/**
 * Whether any step the card runs would send relaxed moderation from mainland China. A new node runs with the card's
 * params; an existing node runs with its params on the canvas now, the card's changes laid over them (a card lists
 * only what it changes, inner#2039). Each goes through {@link withGatewayParams} as the panel's run does.
 * @param proposal - The card's group.
 * @param projectId - The Project.
 * @param catalog - The model catalog.
 * @param plan - The Project's key plan; undefined until it is read.
 * @returns True when the Run is stopped here.
 */
export function proposalRefusedHere(proposal: CanvasProposal, projectId: string, catalog: ModelCatalog, plan: KeyPlan | undefined): boolean {
  if (plan?.inMainlandChina !== true) return false;
  const canvas = proposal.spaceId === undefined ? [] : readCanvasGraph(projectId, proposal.spaceId).nodes;
  return proposal.nodes.filter(runsOnRun).some((node) => {
    const onCanvas = node.existing === undefined ? undefined : (canvas.find((n) => n.id === node.existing)?.data as NodeGeneration | undefined);
    const model = node.model ?? onCanvas?.model;
    if (model === undefined) return false;
    const params = { ...onCanvas?.paramsByModel?.[model], ...node.params };
    return relaxedRefusedHere(withGatewayParams(catalogEntryOf(catalog, model), params, plan), plan);
  });
}
