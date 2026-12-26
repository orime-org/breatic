// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Putting a local Agent's canvas proposal on its canvas (inner#2487, design
 * 4.3): checked against the nodes as they are now and written in one tick, as
 * a card's press is (`CanvasSpace.tsx`), then generated when it says so, as
 * the card's Run is (`ProposalCard.tsx`).
 */

import { newId, t, type CanvasProposal, type ModelCatalog } from '@breatic/shared';
import type { QueryClient } from '@tanstack/react-query';

import { byokApi, type KeyPlan } from '@web/data/api/byok';
import { canvasApi } from '@web/data/api/canvas';
import { modelCatalogQuery } from '@web/data/model-catalog-query';
import { readCanvasGraph, readNodePlacements } from '@web/data/yjs/canvas-space';
import { docName } from '@web/data/yjs/manager';
import { keyPlanKey } from '@web/features/byok/byok-query';
import { asAgentStep } from '@web/pages/agent-host/agent-steps';
import { ToolRefusal, type SpaceHold } from '@web/pages/agent-host/space-hold';
import { editConflicts, type EditConflict } from '@web/spaces/canvas/edit-conflicts';
import { executeFailureMessage } from '@web/spaces/canvas/generate/execute-error-message';
import { cachedFirstVoiceOf, withFirstVoices } from '@web/spaces/canvas/generate/first-voice-query';
import { runsOnGoneModel, runStepsFor, type FirstVoiceOf } from '@web/spaces/canvas/generate/node-task-request';
import { occupiedRects } from '@web/spaces/canvas/lib/place-flow';
import { withOwnMaterial } from '@web/spaces/canvas/own-material';
import { pickReaders } from '@web/spaces/canvas/pick-for-agent';
import { canvasOrigin } from '@web/spaces/canvas/place-on-canvas';
import { landingRefusedHere } from '@web/spaces/canvas/proposal-relaxed-region';
import { placeProposal } from '@web/spaces/canvas/use-node-creation';
import { runOnce } from '@web/stores/task-actions-in-flight';

/** Whose hand a tool works by, and with what. */
export interface AgentHand {
  conversationId: string;
  userId: string;
  projectId: string;
  queryClient: QueryClient;
  hold: SpaceHold;
}

/** What became of a canvas proposal. */
export interface CanvasLanding {
  /** The node at each place in the proposal. */
  nodeIds: string[];
  /** Why it is on the canvas and not generating, when it was to generate. */
  notRunning?: string;
}

/**
 * Say what stops a proposal on nodes already there.
 * @param conflicts - The conflicts.
 * @throws {ToolRefusal} When there is one.
 */
function refuseConflicts(conflicts: readonly EditConflict[]): void {
  if (conflicts.length === 0) return;
  const list = conflicts.map(({ nodeId, name, reason }) => `${t(`chat.proposal.conflict.${reason}`, { name })} (${nodeId})`).join('; ');
  throw new ToolRefusal(`Nothing was put on the canvas: ${list}. Read those nodes again, then go by what they are now.`);
}

/**
 * Whose key the Project's runs use, read now.
 * @param hand - The hand it is for.
 * @returns It, or undefined when it cannot be read, as a panel has it before it arrives.
 */
function keyPlanOf(hand: AgentHand): Promise<KeyPlan | undefined> {
  const { projectId, queryClient } = hand;
  return queryClient.fetchQuery({ queryKey: keyPlanKey(projectId), queryFn: () => byokApi.keyPlan(projectId) }).catch(() => undefined);
}

/**
 * Generate what a placed proposal generates.
 * @param hand - Whose hand it is.
 * @param spaceId - The canvas.
 * @param proposal - The proposal.
 * @param nodeIds - Its nodes there.
 * @param catalog - The model catalog.
 * @param keyPlan - The Project's key plan.
 * @returns Why it does not, or undefined once it does.
 */
async function generate(hand: AgentHand, spaceId: string, proposal: CanvasProposal, nodeIds: string[], catalog: ModelCatalog, keyPlan: KeyPlan | undefined): Promise<string | undefined> {
  const { projectId, queryClient } = hand;
  if (runsOnGoneModel({ projectId, spaceId, proposal, nodeIds, catalog })) return t('canvas.generatePanel.modelUnavailable');
  const ended = await runOnce(`agent-run:${newId()}`, {
    scope: 'generate',
    prepare: async () => ({
      project_id: projectId,
      space_id: spaceId,
      steps: await withFirstVoices(queryClient, (firstVoiceOf) => runStepsFor({ projectId, spaceId, proposal, nodeIds, catalog, firstVoiceOf, keyPlan })),
    }),
    send: (key, body: Parameters<typeof canvasApi.createRun>[0]) => canvasApi.createRun(body, key),
  });
  if (ended.kind === 'done') return undefined;
  return ended.kind === 'failed' ? executeFailureMessage(ended.error, t) : t('common.runOnce.unknownResult');
}

/**
 * Put a proposal on a canvas, and generate what it generates when asked to.
 * @param hand - Whose hand it is.
 * @param spaceId - The canvas.
 * @param posted - The proposal, as the server checked it.
 * @param runs - Whether to generate.
 * @param signal - Raised once the call is given up; nothing is placed or generated from then on.
 * @returns What became of it.
 * @throws {ToolRefusal} When nothing was put there; its message says why.
 */
export async function landOnCanvas(hand: AgentHand, spaceId: string, posted: CanvasProposal, runs: boolean, signal: AbortSignal): Promise<CanvasLanding> {
  const { conversationId, userId, projectId, queryClient, hold } = hand;
  const name = docName.canvasSpace(projectId, spaceId);
  const [held, catalog, keyPlan, proposal] = await Promise.all([
    hold.open(name),
    queryClient.ensureQueryData(modelCatalogQuery()),
    runs ? keyPlanOf(hand) : undefined,
    withOwnMaterial(projectId, posted),
  ]);
  /**
   * What stands in the proposal's way on the canvas now.
   * @param firstVoiceOf - Reads each model's first voice.
   * @returns The conflicts.
   */
  const conflictsNow = (firstVoiceOf: FirstVoiceOf): EditConflict[] => editConflicts(proposal, {
    graph: readCanvasGraph(projectId, spaceId),
    readers: pickReaders(catalog, held.doc, firstVoiceOf),
    busy: new Set(),
    recording: null,
  });
  // The voices are fetched first, so the check and the write run in one tick on the ones now cached.
  await withFirstVoices(queryClient, conflictsNow);
  const nodeIds = await asAgentStep(conversationId, held, () => {
    signal.throwIfAborted();
    const firstVoiceOf = cachedFirstVoiceOf(queryClient);
    refuseConflicts(conflictsNow(firstVoiceOf));
    if (runs && landingRefusedHere(proposal, { projectId, spaceId, catalog, keyPlan, firstVoiceOf }, new Map())) {
      throw new ToolRefusal(`Nothing was put on the canvas: ${t('canvas.task.failure.relaxed_moderation_region')}`);
    }
    // Nothing is drawn here, so sizes come from the document alone.
    const occupied = occupiedRects(readNodePlacements(projectId, spaceId), () => undefined);
    const placed = placeProposal({ projectId, spaceId, userId, catalog }, proposal, canvasOrigin(userId, projectId, spaceId), occupied, undefined, undefined, false);
    if ('ok' in placed) throw new ToolRefusal(t('spaces.sizeCap.proposal'));
    return placed.nodeIds;
  });
  await hold.saved(held);
  signal.throwIfAborted();
  const notRunning = runs ? await generate(hand, spaceId, proposal, nodeIds, catalog, keyPlan) : undefined;
  return { nodeIds, ...(notRunning === undefined ? {} : { notRunning }) };
}
