// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * What stops a card's Run once it is pressed, with the card and the canvas both mounted: a model that has left the
 * catalog, whose nodes land and are not run (inner#2478), and relaxed moderation from mainland China (inner#2429),
 * described next.
 *
 * The canvas judges the region at the moment the card's group lands, in the same tick as the press check and before
 * anything is written, and only for Run: each step that runs is judged by the request the run sends for it, built on
 * the canvas as the landing leaves it. A node the card lands on takes the mode, model and records placement writes; a
 * node the card landed on an earlier press is read as the user has left it. So relaxed moderation the node holds is
 * caught even though the Agent's read of the node never carries it, and a record the model no longer declares is
 * dropped as the run drops it. A refused press shows the warning, writes nothing, sends no run and frees the card.
 */

import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import * as Y from 'yjs';
import type * as React from 'react';
import { t, type CanvasProposal, type ModelCatalog } from '@breatic/shared';

vi.mock('@web/data/yjs/collab-failure-report', () => ({ reportCollabFailure: vi.fn() }));
vi.mock('@web/lib/toast', () => ({
  toast: { warning: vi.fn(), error: vi.fn(), success: vi.fn(), info: vi.fn(), loading: vi.fn(), dismiss: vi.fn() },
  muteToasts: vi.fn(),
  _unmuteToastsForTests: vi.fn(),
}));
vi.mock('@web/data/yjs/canvas-space', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@web/data/yjs/canvas-space')>();
  return { ...actual, useCanvasSpace: vi.fn() };
});
vi.mock('@web/data/yjs/use-socket', () => ({
  useSocket: vi.fn((): ReturnType<typeof import('@web/data/yjs/use-socket').useSocket> => ({
    provider: null,
    synced: false,
    hasEverSynced: false,
    status: 'connecting',
    writeAccess: 'unknown',
    authFailedReason: null,
  })),
}));
vi.mock('@web/data/yjs/space-connection', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@web/data/yjs/space-connection')>();
  const { useSocket } = await import('@web/data/yjs/use-socket');
  return { ...actual, useSpaceConnection: () => useSocket({ name: '', doc: undefined as never }) };
});
vi.mock('@web/spaces/canvas/generate/GeneratePanelContainer', () => ({ GeneratePanelContainer: (): null => null }));
vi.mock('@web/spaces/canvas/generate/VideoGeneratePanelContainer', () => ({ VideoGeneratePanelContainer: (): null => null }));
vi.mock('@web/spaces/canvas/generate/AudioGeneratePanelContainer', () => ({ AudioGeneratePanelContainer: (): null => null }));

import { toast } from '@web/lib/toast';
import { modelsApi } from '@web/data/api';
import { byokApi, type KeyPlan } from '@web/data/api/byok';
import { canvasApi } from '@web/data/api/canvas';
import * as canvasSpace from '@web/data/yjs/canvas-space';
import { docName, getDoc, _resetForTests } from '@web/data/yjs/manager';
import { TooltipProvider } from '@web/components/ui/tooltip';
import { keyPlanKey } from '@web/features/byok/byok-query';
import { ProposalCard } from '@web/pages/project/chat/ProposalCard';
import { ProposalSurroundingsContext } from '@web/pages/project/chat/proposal-surroundings';
import { CanvasSpace } from '@web/spaces/canvas/CanvasSpace';
import { createEmptyNode } from '@web/spaces/canvas/node-factory';
import { mockSpace, type Nodes } from '@web/spaces/canvas/__tests__/canvas-harness';
import { useSocket } from '@web/data/yjs/use-socket';
import { useCanvasStore } from '@web/stores';
import { resetRunOnceForTests } from '@web/stores/task-actions-in-flight';
import { useSpaceOpenRequestStore } from '@web/stores/space-open-request';
import { useCurrentUserStore } from '@web/stores/current-user';

const PID = 'p-region';
const SID = 's-region';
const NAME = docName.canvasSpace(PID, SID);
const REFUSED = 'canvas.task.failure.relaxed_moderation_region';
const MODEL_GONE = 'canvas.generatePanel.modelUnavailable';
const SWITCH = { description: '', label: 'Relaxed Moderation', values: [true, false], default: false, fill: 'panel' as const };

/** A proposal node. */
type Node = CanvasProposal['nodes'][number];

/**
 * An image model on our gateway, with the relaxed moderation switch as its only param.
 * @param name - The model.
 * @returns Its catalog entry.
 */
function gatewayModel(name: string): Record<string, unknown> {
  return {
    name, display_name: name, modality: 'image', mode: ['t2i'], description: '', guide: '', tier: 'optional',
    generation_time: 10, takes_prompt: true, params: { relaxed_moderation: SWITCH },
    availability: { upstreams: [{ upstream: 'orime', weight: 0, configured: true, envVar: 'ORIME_API_KEY' }], exclusive: 'orime' },
  };
}

/** Two image models on our gateway with the relaxed moderation switch, and one whose switch was taken off. */
const CATALOG = {
  image: [gatewayModel('loose'), gatewayModel('loose-two'), { ...gatewayModel('strict'), params: {} }],
  video: [], audio: [], tts: [], three_d: [], total: 3, credit_multiplier: 1,
} as unknown as ModelCatalog;

/**
 * A key plan for a payer with an enterprise agreement.
 * @param over - What it says besides.
 * @returns It.
 */
function plan(over: Partial<KeyPlan> & { inMainlandChina: boolean }): KeyPlan {
  return { payer: 'self', payerUserId: 'u-9', llm: { usesAccountKey: false }, relaxedModeration: true, models: {}, upstreamNames: {}, ...over };
}

/**
 * Put an image node on the canvas on a model, with its per-model params records.
 * @param model - The model it runs.
 * @param paramsByModel - Its params records.
 * @returns Its id.
 */
function seed(model: string, paramsByModel: Record<string, Record<string, unknown>>): string {
  const node = createEmptyNode('image', { x: 0, y: 0 }, 'u-9');
  canvasSpace.addNode(PID, SID, { ...node, data: { ...node.data, name: 'Hero' } });
  canvasSpace.setNodeMode(PID, SID, node.id, 't2i', model, paramsByModel);
  return node.id;
}

/**
 * A card that runs the canvas node `id`, read by the Agent on `readModel` with no relaxed moderation (the Agent's read
 * never carries it).
 * @param id - The node.
 * @param readModel - The model the Agent read it on.
 * @param node - The card's node fields besides.
 * @returns The card.
 */
function onExisting(id: string, readModel: string, node: Record<string, unknown>): CanvasProposal {
  return {
    nodes: [{
      existing: id, role: 'generate', type: 'image', name: 'Hero', mode: 't2i', model: 'loose', takesPrompt: true,
      before: { name: 'Hero', generation: { mode: 't2i', model: readModel, params: {} } },
      ...node,
    } as Node],
    edges: [],
    rationale: 'Run the hero shot',
    spaceId: SID,
    spaceName: 'Board',
  } as CanvasProposal;
}

/**
 * Mount the canvas, mirroring what its document holds, beside the card, with the key plan read.
 * @param proposal - The card's proposal.
 * @param keyPlan - The Project's key plan.
 */
function mount(proposal: CanvasProposal, keyPlan: KeyPlan): void {
  vi.spyOn(byokApi, 'keyPlan').mockResolvedValue(keyPlan);
  vi.mocked(canvasSpace.useCanvasSpace).mockReturnValue(mockSpace(canvasSpace.readCanvasGraph(PID, SID).nodes as unknown as Nodes, true));
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(keyPlanKey(PID), keyPlan);
  const tree: React.ReactElement = (
    <QueryClientProvider client={client}>
      <TooltipProvider>
        <ProposalSurroundingsContext.Provider value={{ projectId: PID, spaces: [{ id: SID, name: 'Board', type: 'canvas', createdAt: 1 }], activeSpaceId: SID }}>
          <ProposalCard proposal={proposal} toolCallId='call-1' />
        </ProposalSurroundingsContext.Provider>
        <CanvasSpace projectId={PID} spaceId={SID} readOnly={false} />
      </TooltipProvider>
    </QueryClientProvider>
  );
  render(tree);
}

/** The card's press has ended: its buttons are free again. */
async function expectFreed(): Promise<void> {
  await waitFor(() => expect(screen.getByTestId('proposal-apply-run').getAttribute('aria-busy')).toBeNull());
  expect(screen.getByTestId<HTMLButtonElement>('proposal-apply-run').disabled).toBe(false);
}

/**
 * The node's model as the canvas holds it.
 * @param id - The node.
 * @returns Its model.
 */
function modelOf(id: string): unknown {
  return (canvasSpace.readCanvasGraph(PID, SID).nodes.find((n) => n.id === id)?.data as { model?: unknown }).model;
}

/**
 * Whether any step of the one run sent carries relaxed moderation.
 * @returns True when a step's params ask it.
 */
function runSentRelaxed(): boolean {
  expect(createRun).toHaveBeenCalledTimes(1);
  return createRun.mock.calls[0][0].steps.some((step) => step.request.params.relaxed_moderation === true);
}

/**
 * Press Apply, which runs nothing, and wait until the card's group has landed on the node and the button is free.
 * @param id - The node the card runs.
 */
async function applyFirst(id: string): Promise<void> {
  fireEvent.click(screen.getByTestId('proposal-apply'));
  await waitFor(() => expect((canvasSpace.readCanvasGraph(PID, SID).nodes.find((n) => n.id === id)?.data as { name?: string }).name).toBe('Hero night'));
  await waitFor(() => expect(screen.getByTestId('proposal-apply').getAttribute('aria-busy')).toBeNull());
}

let createRun: MockInstance<typeof canvasApi.createRun>;

beforeEach(() => {
  _resetForTests();
  getDoc(NAME);
  useCurrentUserStore.getState().setUser({ id: 'u-9', name: 'Ada', email: 'ada@example.com', personalStudio: null, membershipTier: 'base' });
  useCanvasStore.setState({ pendingProposalPlacement: null });
  useSpaceOpenRequestStore.setState({ state: { status: 'none' } });
  vi.mocked(useSocket).mockReturnValue({ provider: null, synced: true, hasEverSynced: true, status: 'connected', writeAccess: 'granted', authFailedReason: null });
  vi.spyOn(modelsApi, 'list').mockResolvedValue(CATALOG);
  vi.spyOn(canvasApi, 'ingestUrl').mockResolvedValue(undefined as never);
  createRun = vi.spyOn(canvasApi, 'createRun').mockResolvedValue({} as never);
});

afterEach(() => {
  _resetForTests();
  canvasSpace._resetCanvasUndoCacheForTests();
  resetRunOnceForTests();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

describe('Run on a card naming a model that has left the catalog (inner#2478)', () => {
  it('places a new node and sends nothing, says so, and frees the card', async () => {
    const added = { role: 'generate', type: 'image', name: 'Sky', mode: 't2i', model: 'gone', takesPrompt: true, params: {} } as Node;
    mount({ nodes: [added], edges: [], rationale: '' } as CanvasProposal, plan({ inMainlandChina: false }));

    fireEvent.click(screen.getByTestId('proposal-run'));
    fireEvent.click(await screen.findByTestId(`proposal-canvas-${SID}`));

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(t(MODEL_GONE)));
    expect(canvasSpace.readCanvasGraph(PID, SID).nodes.map((n) => (n.data as { model?: unknown }).model)).toEqual(['gone']);
    expect(createRun).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.getByTestId('proposal-run').getAttribute('aria-busy')).toBeNull());
  });

  it('changes the node it is about and sends nothing, and runs it once the user picks another', async () => {
    const hero = seed('loose', { loose: {} });
    mount(onExisting(hero, 'loose', { model: 'gone', params: {} }), plan({ inMainlandChina: false }));

    fireEvent.click(screen.getByTestId('proposal-apply-run'));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(t(MODEL_GONE)));
    expect(modelOf(hero)).toBe('gone');
    expect(createRun).not.toHaveBeenCalled();
    await expectFreed();

    canvasSpace.setNodeModel(PID, SID, hero, 't2i', 'loose-two', {});
    fireEvent.click(screen.getByTestId('proposal-apply-run'));
    await waitFor(() => expect(createRun).toHaveBeenCalledTimes(1));
    expect(createRun.mock.calls[0][0].steps.map((step) => step.request.model)).toEqual(['loose-two']);
  });

  it('runs a new node made from one on that model, which the card does not run', async () => {
    const hero = seed('gone', { gone: {} });
    mount({
      nodes: [
        { existing: hero, role: 'source', type: 'image', name: 'Hero' } as Node,
        { role: 'generate', type: 'image', name: 'Sky', mode: 't2i', model: 'loose', takesPrompt: true, params: {} } as Node,
      ],
      edges: [{ fromIndex: 0, toIndex: 1 }],
      rationale: 'Build on the hero shot',
      spaceId: SID,
      spaceName: 'Board',
    } as CanvasProposal, plan({ inMainlandChina: false }));

    fireEvent.click(screen.getByTestId('proposal-apply-run'));
    await waitFor(() => expect(createRun).toHaveBeenCalledTimes(1));
    expect(toast.error).not.toHaveBeenCalled();
  });
});

describe('Apply and run from mainland China on a node whose canvas record has relaxed moderation on', () => {
  it('is refused when the card runs the node again on the same model: warns, writes nothing, sends no run, frees the card', async () => {
    const hero = seed('loose', { loose: { relaxed_moderation: true } });
    const doc = getDoc(NAME);
    const state = Y.encodeStateVector(doc);
    const data = structuredClone(canvasSpace.readCanvasGraph(PID, SID).nodes.find((n) => n.id === hero)?.data);
    mount(onExisting(hero, 'loose', { rerun: true }), plan({ inMainlandChina: true }));

    fireEvent.click(screen.getByTestId('proposal-apply-run'));

    await waitFor(() => expect(toast.warning).toHaveBeenCalledWith(t(REFUSED)));
    expect(Y.encodeStateVector(doc)).toEqual(state);
    expect(canvasSpace.readCanvasGraph(PID, SID).nodes.find((n) => n.id === hero)?.data).toEqual(data);
    expect(createRun).not.toHaveBeenCalled();
    expect(toast.error).not.toHaveBeenCalled();
    await expectFreed();
  });

  it('is refused when the card also rewrites its prompt, and the node keeps its prompt', async () => {
    const hero = seed('loose', { loose: { relaxed_moderation: true } });
    const prompt = canvasSpace.getPromptFragment(PID, SID, hero, 't2i')?.toString();
    const doc = getDoc(NAME);
    const state = Y.encodeStateVector(doc);
    mount(onExisting(hero, 'loose', { prompt: [{ text: 'A hero at night.' }] }), plan({ inMainlandChina: true }));

    fireEvent.click(screen.getByTestId('proposal-apply-run'));

    await waitFor(() => expect(toast.warning).toHaveBeenCalledWith(t(REFUSED)));
    expect(canvasSpace.getPromptFragment(PID, SID, hero, 't2i')?.toString()).toBe(prompt);
    expect(Y.encodeStateVector(doc)).toEqual(state);
    expect(createRun).not.toHaveBeenCalled();
    await expectFreed();
  });

  it('runs when the card switches the node to a model whose old canvas record had relaxed moderation on, with params of its own', async () => {
    const hero = seed('loose-two', { loose: { relaxed_moderation: true }, 'loose-two': {} });
    mount(onExisting(hero, 'loose-two', { params: {} }), plan({ inMainlandChina: true }));

    fireEvent.click(screen.getByTestId('proposal-apply-run'));

    await waitFor(() => expect(createRun).toHaveBeenCalledTimes(1));
    expect(modelOf(hero)).toBe('loose');
    expect(toast.warning).not.toHaveBeenCalledWith(t(REFUSED));
  });

  it('runs when the card moves a node running with relaxed moderation on to a model whose record has it off', async () => {
    const hero = seed('loose-two', { 'loose-two': { relaxed_moderation: true } });
    mount(onExisting(hero, 'loose-two', { params: {} }), plan({ inMainlandChina: true }));

    fireEvent.click(screen.getByTestId('proposal-apply-run'));

    await waitFor(() => expect(createRun).toHaveBeenCalledTimes(1));
    expect(modelOf(hero)).toBe('loose');
    expect(toast.warning).not.toHaveBeenCalledWith(t(REFUSED));
  });

  it('lands on Apply, which runs nothing, without the region warning', async () => {
    const hero = seed('loose', { loose: { relaxed_moderation: true } });
    mount(onExisting(hero, 'loose', { rerun: true, name: 'Hero night' }), plan({ inMainlandChina: true }));

    fireEvent.click(screen.getByTestId('proposal-apply'));

    await waitFor(() => expect((canvasSpace.readCanvasGraph(PID, SID).nodes.find((n) => n.id === hero)?.data as { name?: string }).name).toBe('Hero night'));
    await waitFor(() => expect(screen.getByTestId('proposal-apply').getAttribute('aria-busy')).toBeNull());
    expect(toast.warning).not.toHaveBeenCalled();
    expect(createRun).not.toHaveBeenCalled();
  });
});

describe('Apply and run on a node whose canvas record has relaxed moderation on, where it may run', () => {
  it('runs outside mainland China', async () => {
    const hero = seed('loose', { loose: { relaxed_moderation: true } });
    mount(onExisting(hero, 'loose', { rerun: true }), plan({ inMainlandChina: false }));

    fireEvent.click(screen.getByTestId('proposal-apply-run'));

    await waitFor(() => expect(createRun).toHaveBeenCalledTimes(1));
    expect(toast.warning).not.toHaveBeenCalled();
  });

  it('runs in mainland China for a payer without an enterprise agreement, whose relaxed moderation is turned off before sending', async () => {
    const hero = seed('loose', { loose: { relaxed_moderation: true } });
    mount(onExisting(hero, 'loose', { rerun: true }), plan({ inMainlandChina: true, relaxedModeration: false }));

    fireEvent.click(screen.getByTestId('proposal-apply-run'));

    await waitFor(() => expect(createRun).toHaveBeenCalledTimes(1));
    expect(toast.warning).not.toHaveBeenCalled();
  });
});

describe('Apply and run from mainland China is judged by the requests the run would send from the node as it stands', () => {
  it('is refused when, after Apply, the user moves the node to another model with relaxed moderation on', async () => {
    const hero = seed('loose', { loose: {} });
    mount(onExisting(hero, 'loose', { rerun: true, name: 'Hero night' }), plan({ inMainlandChina: true }));
    await applyFirst(hero);
    canvasSpace.setNodeMode(PID, SID, hero, 't2i', 'loose-two', { loose: {}, 'loose-two': { relaxed_moderation: true } });

    fireEvent.click(screen.getByTestId('proposal-apply-run'));

    await waitFor(() => expect(toast.warning).toHaveBeenCalledWith(t(REFUSED)));
    expect(createRun).not.toHaveBeenCalled();
    await expectFreed();
  });

  it('runs when, after Apply, the user moves the node to another model with relaxed moderation off', async () => {
    const hero = seed('loose', { loose: { relaxed_moderation: true } });
    mount(onExisting(hero, 'loose', { rerun: true, name: 'Hero night' }), plan({ inMainlandChina: true }));
    await applyFirst(hero);
    canvasSpace.setNodeMode(PID, SID, hero, 't2i', 'loose-two', { loose: { relaxed_moderation: true }, 'loose-two': {} });

    fireEvent.click(screen.getByTestId('proposal-apply-run'));

    await waitFor(() => expect(createRun).toHaveBeenCalledTimes(1));
    expect(runSentRelaxed()).toBe(false);
    expect(toast.warning).not.toHaveBeenCalledWith(t(REFUSED));
  });

  it('runs a node whose model no longer offers relaxed moderation though its record still holds it on', async () => {
    const hero = seed('strict', { strict: { relaxed_moderation: true } });
    mount(onExisting(hero, 'strict', { rerun: true, model: 'strict' }), plan({ inMainlandChina: true }));

    fireEvent.click(screen.getByTestId('proposal-apply-run'));

    await waitFor(() => expect(createRun).toHaveBeenCalledTimes(1));
    expect(runSentRelaxed()).toBe(false);
    expect(toast.warning).not.toHaveBeenCalledWith(t(REFUSED));
  });
});

describe('Apply and run from mainland China on a card that also places new nodes', () => {
  it('is refused when, after Apply, the user turns relaxed moderation on for the new node the card placed', async () => {
    const hero = seed('loose', { loose: {} });
    const card = onExisting(hero, 'loose', { rerun: true, name: 'Hero night' });
    const added = { role: 'generate', type: 'image', name: 'Sky', mode: 't2i', model: 'loose', takesPrompt: true, params: {} } as Node;
    mount({ ...card, nodes: [...card.nodes, added] }, plan({ inMainlandChina: true }));
    await applyFirst(hero);
    const sky = canvasSpace.nodesLandedBy(PID, SID, 'call-1').get(1)?.nodeId;
    expect(sky).toBeDefined();
    expect(sky).not.toBe(hero);
    canvasSpace.setNodeMode(PID, SID, sky as string, 't2i', 'loose', { loose: { relaxed_moderation: true } });

    fireEvent.click(screen.getByTestId('proposal-apply-run'));

    await waitFor(() => expect(toast.warning).toHaveBeenCalledWith(t(REFUSED)));
    expect(createRun).not.toHaveBeenCalled();
    await expectFreed();
  });

  it('runs when a node with relaxed moderation on is only the source of a new node the card generates', async () => {
    const hero = seed('loose', { loose: { relaxed_moderation: true } });
    const proposal: CanvasProposal = {
      nodes: [
        { existing: hero, role: 'source', type: 'image', name: 'Hero' } as Node,
        { role: 'generate', type: 'image', name: 'Sky', mode: 't2i', model: 'loose', takesPrompt: true, params: {} } as Node,
      ],
      edges: [{ fromIndex: 0, toIndex: 1 }],
      rationale: 'Build on the hero shot',
      spaceId: SID,
      spaceName: 'Board',
    } as CanvasProposal;
    mount(proposal, plan({ inMainlandChina: true }));

    fireEvent.click(screen.getByTestId('proposal-apply-run'));

    await waitFor(() => expect(createRun).toHaveBeenCalledTimes(1));
    expect(runSentRelaxed()).toBe(false);
    expect(toast.warning).not.toHaveBeenCalledWith(t(REFUSED));
  });
});
