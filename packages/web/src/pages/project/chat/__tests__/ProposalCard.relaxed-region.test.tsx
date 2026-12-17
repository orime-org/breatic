// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * A proposal card's Run is stopped before anything is placed when any step would send relaxed moderation from
 * mainland China (inner#2429 design 3.5): a warning says relaxed moderation is not available there, the card places
 * nothing and sends nothing. Each step is judged by what it would really send: a new node by the card's params, a
 * node already on the canvas as the Agent read it (the press lands only while the canvas still reads the same), with
 * the card's changes laid over its params on the same model and the card's params alone on another, a node run again
 * by its params as read; each through the gateway filter, so a payer without an enterprise agreement, whose relaxed
 * moderation is turned off before sending, is never stopped.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { setLocaleMessages, t, type CanvasNodeFields, type CanvasProposal, type ModelCatalog } from '@breatic/shared';
import en from '@locales/en.json';

import type { KeyPlan } from '@web/data/api/byok';
import { addNode, readCanvasGraph } from '@web/data/yjs/canvas-space';
import { _resetForTests } from '@web/data/yjs/manager';
import { modelCatalogQuery } from '@web/data/model-catalog-query';
import { keyPlanKey } from '@web/features/byok/byok-query';
import type { ProjectSpace } from '@web/data/yjs/project-meta';
import { ProposalCard } from '@web/pages/project/chat/ProposalCard';
import { ProposalSurroundingsContext } from '@web/pages/project/chat/proposal-surroundings';
import { resetRunOnceForTests } from '@web/stores/task-actions-in-flight';
import { useCanvasStore } from '@web/stores/canvas';
import { useSpaceOpenRequestStore } from '@web/stores/space-open-request';
import { useCurrentUserStore } from '@web/stores/current-user';

const listModels = vi.fn();
const createRun = vi.fn();
vi.mock('@web/data/api', () => ({
  modelsApi: { list: () => listModels() },
  canvasApi: { createRun: (...args: unknown[]) => createRun(...args) },
}));
vi.mock('@web/data/api/voices', () => ({ voicesApi: { list: vi.fn(async () => ({ voices: [] })), get: vi.fn() } }));
const runStepsFor = vi.fn();
vi.mock('@web/spaces/canvas/generate/node-task-request', () => ({
  runStepsFor: (...args: unknown[]) => runStepsFor(...args),
}));
const warn = vi.fn();
const fail = vi.fn();
vi.mock('@web/lib/toast', () => ({
  toast: { warning: (line: string) => warn(line), error: (line: string) => fail(line) },
}));

const PID = 'p1';
const CANVAS = 'c1';
const REFUSED = 'canvas.task.failure.relaxed_moderation_region';
const SWITCH = { description: '', label: 'Relaxed Moderation', values: [true, false], default: false, fill: 'panel' as const };

/**
 * An image model on our gateway, with the relaxed moderation switch.
 * @param name - The model.
 * @returns Its catalog entry.
 */
function gatewayModel(name: string): Record<string, unknown> {
  return {
    name, display_name: name, modality: 'image', mode: 't2i', description: '', guide: '', tier: 'optional',
    generation_time: 10, takes_prompt: true, params: { relaxed_moderation: SWITCH, aspect_ratio: { description: '', values: ['1:1', '16:9'], default: '1:1' } },
    availability: { upstreams: [{ upstream: 'orime', weight: 0, configured: true, envVar: 'ORIME_API_KEY' }], exclusive: 'orime' },
    pricing: { base_price: 40_000, formula: '', discount_rate: 100 },
  };
}

/** Two image models on our gateway, each with the relaxed moderation switch. */
const CATALOG = {
  image: [gatewayModel('loose'), gatewayModel('loose-two')],
  video: [], audio: [], tts: [], three_d: [], total: 2, credit_multiplier: 1,
} as unknown as ModelCatalog;

const SPACES: ProjectSpace[] = [{ id: CANVAS, name: 'Storyboard', type: 'canvas', createdAt: 10 }];

/**
 * A key plan.
 * @param over - What it says besides.
 * @returns It.
 */
function plan(over: Partial<KeyPlan> & { inMainlandChina: boolean }): KeyPlan {
  return { payer: 'self', payerUserId: 'u1', llm: { usesAccountKey: false }, relaxedModeration: true, models: {}, upstreamNames: {}, ...over };
}

/**
 * Put an image node on the canvas, its params for the gateway model as given.
 * @param id - The node.
 * @param params - Its current params for `loose`.
 */
function seedNode(id: string, params: Record<string, unknown>): void {
  addNode(PID, CANVAS, {
    id,
    type: 'image',
    position: { x: 0, y: 0 },
    data: { name: 'Hero', createdAt: 1000, createdBy: 'u1', locked: false, attachments: [], model: 'loose', paramsByModel: { loose: params } },
  } as unknown as CanvasNodeFields);
  // The node is on the canvas with these params, as the card will read it.
  expect(readCanvasGraph(PID, CANVAS).nodes.find((n) => n.id === id)?.data).toMatchObject({ model: 'loose', paramsByModel: { loose: params } });
}

/**
 * Render a card with the catalog and key plan read.
 * @param proposal - The card's group.
 * @param keyPlan - The Project's key plan.
 * @returns Once the catalog is in the cache.
 */
async function renderCard(proposal: CanvasProposal, keyPlan: KeyPlan): Promise<void> {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(keyPlanKey(PID), keyPlan);
  render(
    <QueryClientProvider client={client}>
      <ProposalSurroundingsContext.Provider value={{ projectId: PID, spaces: SPACES, activeSpaceId: CANVAS }}>
        <ProposalCard proposal={proposal} toolCallId='call-1' />
      </ProposalSurroundingsContext.Provider>
    </QueryClientProvider>,
  );
  await waitFor(() => expect(client.getQueryData(modelCatalogQuery().queryKey)).toBeDefined());
}

/** The card ran nothing: a warning, no placement, no request. */
async function expectStopped(): Promise<void> {
  await waitFor(() => expect(warn).toHaveBeenCalledWith(t(REFUSED)));
  expect(useCanvasStore.getState().pendingProposalPlacement).toBeNull();
  expect(createRun).not.toHaveBeenCalled();
  expect(fail).not.toHaveBeenCalled();
}

/**
 * The card went on: its group is posted to the canvas, and once placed every step is sent.
 * @param nodeIds - What the canvas placed.
 */
async function expectRun(nodeIds: string[]): Promise<void> {
  await waitFor(() => expect(useCanvasStore.getState().pendingProposalPlacement).not.toBeNull());
  const posted = useCanvasStore.getState().pendingProposalPlacement;
  act(() => posted!.settle({ placed: nodeIds }));
  await waitFor(() => expect(createRun).toHaveBeenCalledTimes(1));
  expect(warn).not.toHaveBeenCalledWith(t(REFUSED));
}

/**
 * A card that changes the canvas's node n-hero.
 * @param node - The card's node fields besides those every such card carries.
 * @param before - The node as the Agent read it.
 * @returns The card.
 */
function onExisting(node: Record<string, unknown>, before: Record<string, unknown> = { relaxed_moderation: true }): CanvasProposal {
  return {
    nodes: [{
      existing: 'n-hero', role: 'generate', type: 'image', name: 'Hero', mode: 't2i', model: 'loose', takesPrompt: true,
      before: { name: 'Hero', generation: { mode: 't2i', model: 'loose', params: before, promptsByMode: { t2i: 'a seaside town at morning' } } },
      ...node,
    }],
    edges: [],
    rationale: 'Change the hero shot',
    spaceId: CANVAS,
    spaceName: 'Storyboard',
  } as unknown as CanvasProposal;
}

/** Press Apply and run on a card bound to its canvas. */
async function applyAndRun(): Promise<void> {
  await userEvent.click(screen.getByTestId('proposal-apply-run'));
}

beforeEach(() => {
  _resetForTests();
  useCanvasStore.setState({ pendingProposalPlacement: null });
  useSpaceOpenRequestStore.setState({ state: { status: 'none' } });
  useCurrentUserStore.getState().setUser({ id: 'u1', name: 'Ada', email: 'ada@example.com', personalStudio: null, membershipTier: 'base' });
  listModels.mockResolvedValue(CATALOG);
  runStepsFor.mockReturnValue([{ step: 0, node_id: 'n-hero', request: { task_type: 'image' } }]);
  createRun.mockResolvedValue({ steps: [] });
});

afterEach(() => {
  setLocaleMessages('en', en);
  cleanup();
  resetRunOnceForTests();
  listModels.mockReset();
  createRun.mockReset();
  runStepsFor.mockReset();
  warn.mockReset();
  fail.mockReset();
});

describe('Run on a card whose new node sends relaxed moderation', () => {
  /** A new image node with relaxed moderation on. */
  const NEW: CanvasProposal = {
    nodes: [{ role: 'generate', type: 'image', name: 'Fox', mode: 't2i', model: 'loose', takesPrompt: true, params: { relaxed_moderation: true }, prompt: [{ text: 'a fox' }] }],
    edges: [],
    rationale: 'A fox',
  } as unknown as CanvasProposal;

  it('is stopped in mainland China, placing and sending nothing', async () => {
    await renderCard(NEW, plan({ inMainlandChina: true }));
    await userEvent.click(screen.getByTestId('proposal-run'));
    await userEvent.click(await screen.findByTestId(`proposal-canvas-${CANVAS}`));
    await expectStopped();
  });

  it('runs elsewhere', async () => {
    await renderCard(NEW, plan({ inMainlandChina: false }));
    await userEvent.click(screen.getByTestId('proposal-run'));
    await userEvent.click(await screen.findByTestId(`proposal-canvas-${CANVAS}`));
    await expectRun(['n-fox']);
  });
});

describe('Apply and run on a node already on the canvas with relaxed moderation on', () => {
  it('is stopped in mainland China when the node is only run again', async () => {
    seedNode('n-hero', { relaxed_moderation: true });
    await renderCard(onExisting({ rerun: true }), plan({ inMainlandChina: true }));
    await applyAndRun();
    await expectStopped();
  });

  it('is stopped in mainland China when the card changes only its prompt', async () => {
    seedNode('n-hero', { relaxed_moderation: true });
    await renderCard(onExisting({ prompt: [{ text: 'a seaside town at night' }] }), plan({ inMainlandChina: true }));
    await applyAndRun();
    await expectStopped();
  });

  it('is judged by the node as the Agent read it; a canvas changed since is left to the edit check, not this warning', async () => {
    seedNode('n-hero', { relaxed_moderation: true });
    await renderCard(onExisting({ prompt: [{ text: 'a seaside town at night' }] }, {}), plan({ inMainlandChina: true }));
    await applyAndRun();
    // The press has settled one way or another: a warning, a failure, or the group posted for placement.
    await waitFor(() => expect(
      warn.mock.calls.length + fail.mock.calls.length + (useCanvasStore.getState().pendingProposalPlacement === null ? 0 : 1),
    ).toBeGreaterThan(0));
    expect(warn).not.toHaveBeenCalledWith(t(REFUSED));
  });

  it('runs when the card itself turns relaxed moderation off', async () => {
    seedNode('n-hero', { relaxed_moderation: true });
    await renderCard(onExisting({ params: { relaxed_moderation: false } }), plan({ inMainlandChina: true }));
    await applyAndRun();
    await expectRun(['n-hero']);
  });

  it('runs for a payer without an enterprise agreement, whose relaxed moderation is turned off before sending', async () => {
    seedNode('n-hero', { relaxed_moderation: true });
    await renderCard(onExisting({ rerun: true }), plan({ inMainlandChina: true, relaxedModeration: false }));
    await applyAndRun();
    await expectRun(['n-hero']);
  });

  it('runs outside mainland China', async () => {
    seedNode('n-hero', { relaxed_moderation: true });
    await renderCard(onExisting({ rerun: true }), plan({ inMainlandChina: false }));
    await applyAndRun();
    await expectRun(['n-hero']);
  });
});

describe('Apply and run on a node already on the canvas, judged by the node as the Agent read it', () => {
  it('runs when the card switches the node to a model whose old stored params had relaxed moderation on', async () => {
    addNode(PID, CANVAS, {
      id: 'n-hero',
      type: 'image',
      position: { x: 0, y: 0 },
      data: {
        name: 'Hero', createdAt: 1000, createdBy: 'u1', locked: false, attachments: [], model: 'loose-two',
        paramsByModel: { loose: { relaxed_moderation: true }, 'loose-two': { aspect_ratio: '1:1' } },
      },
    } as unknown as CanvasNodeFields);
    const card = onExisting({
      model: 'loose',
      params: { aspect_ratio: '16:9' },
      before: { name: 'Hero', generation: { mode: 't2i', model: 'loose-two', params: { aspect_ratio: '1:1' }, promptsByMode: { t2i: 'a seaside town at morning' } } },
    });
    await renderCard(card, plan({ inMainlandChina: true }));
    await applyAndRun();
    // The press has settled one way or another: a warning, a failure, or the group posted for placement.
    await waitFor(() => expect(
      warn.mock.calls.length + fail.mock.calls.length + (useCanvasStore.getState().pendingProposalPlacement === null ? 0 : 1),
    ).toBeGreaterThan(0));
    expect(warn).not.toHaveBeenCalledWith(t(REFUSED));
  });

  it('is stopped in mainland China when a node with no stored model is run again with relaxed moderation on', async () => {
    addNode(PID, CANVAS, {
      id: 'n-hero',
      type: 'image',
      position: { x: 0, y: 0 },
      data: { name: 'Hero', createdAt: 1000, createdBy: 'u1', locked: false, attachments: [], paramsByModel: { loose: { relaxed_moderation: true } } },
    } as unknown as CanvasNodeFields);
    expect(readCanvasGraph(PID, CANVAS).nodes.find((n) => n.id === 'n-hero')?.data).toMatchObject({ model: undefined, paramsByModel: { loose: { relaxed_moderation: true } } });
    await renderCard(onExisting({ rerun: true, model: undefined }), plan({ inMainlandChina: true }));
    await applyAndRun();
    await expectStopped();
  });

  it('is stopped in mainland China when the canvas is not loaded and the node as the Agent read it has relaxed moderation on', async () => {
    expect(readCanvasGraph(PID, CANVAS).nodes).toEqual([]);
    await renderCard(onExisting({ rerun: true }), plan({ inMainlandChina: true }));
    await applyAndRun();
    await expectStopped();
  });
});
