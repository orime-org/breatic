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
import { modelByModeWith, readCanvasGraph, type CanvasNodeView } from '@web/data/yjs/canvas-space';
import type { ContentNodeView } from '@web/data/yjs/node-view';
import { relaxedRefusedHere, withGatewayParams } from '@web/spaces/canvas/generate/gateway-params';
import { taskRequestForNode, type FirstVoiceOf } from '@web/spaces/canvas/generate/node-task-request';
import { landedGeneration, namedExisting, withCurrentProposalModels } from '@web/spaces/canvas/use-node-creation';

/** The card's canvas and what the run's requests are built with. */
export interface LandingTarget {
  projectId: string;
  spaceId: string;
  catalog: ModelCatalog;
  keyPlan: KeyPlan | undefined;
  firstVoiceOf?: FirstVoiceOf;
}

/**
 * Whether any step the card runs would send relaxed moderation from mainland China, judged by the very request the
 * run sends for it (`runStepsFor` builds each with {@link taskRequestForNode}) on the canvas as this landing leaves
 * it: a node the card has already landed as it stands now, which a press again does not write; a node already on the
 * canvas with the mode, model and records placement writes on it. A new node has no record but the card's params,
 * which go through {@link withGatewayParams} as its request's do.
 * @param asked - The card's group.
 * @param target - The canvas and what requests are built with.
 * @param landed - The card's steps already on the canvas from an earlier press, by index.
 * @returns True when the Run is stopped here.
 * @throws {Error} When a running step's node on the canvas is not an image, video or audio node.
 */
export function landingRefusedHere(asked: CanvasProposal, target: LandingTarget, landed: ReadonlyMap<number, { nodeId: string }>): boolean {
  const { projectId, spaceId, catalog, keyPlan } = target;
  if (keyPlan?.inMainlandChina !== true) return false;
  const proposal = withCurrentProposalModels(asked);
  const live = readCanvasGraph(projectId, spaceId);
  const named = namedExisting(proposal, live.nodes, catalog);
  const written = new Map(proposal.nodes.flatMap((node, i) => {
    const settled = named.get(i);
    if (landed.has(i) || settled === undefined) return [];
    const generation = landedGeneration(node, settled, catalog);
    return generation === undefined ? [] : [[settled.nodeId, generation] as const];
  }));
  const nodes = live.nodes.map((view): CanvasNodeView => {
    const generation = written.get(view.id);
    if (generation === undefined) return view;
    const { mode, model, paramsByModel } = generation;
    const data = view.data as ContentNodeView;
    return { ...view, data: { ...data, mode, model, paramsByModel, modelByMode: modelByModeWith(data.modelByMode, mode, model) } } as CanvasNodeView;
  });
  return proposal.nodes.some((node, i) => {
    if (!runsOnRun(node)) return false;
    const nodeId = landed.get(i)?.nodeId ?? named.get(i)?.nodeId;
    const params = nodeId === undefined
      ? node.model === undefined ? {} : withGatewayParams(catalogEntryOf(catalog, node.model), node.params ?? {}, keyPlan)
      : taskRequestForNode({ ...target, nodeId }, { nodes, edges: live.edges }).params ?? {};
    return relaxedRefusedHere(params, keyPlan);
  });
}
