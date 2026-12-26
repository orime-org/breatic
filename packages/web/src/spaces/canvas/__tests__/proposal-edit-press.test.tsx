// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Pressing Apply on a card that changes nodes already on a canvas, with the
 * card and the canvas both mounted (inner#2039 design 5.5 and 6; acceptance
 * 1 and 3).
 *
 * The canvas takes the card's intent once synced and checks it first: a node
 * the proposal changes that is now locked stops the whole press with one
 * warning naming it, nothing is written, and the card can be pressed again.
 * A press that passes writes onto the node itself. A locked node the
 * proposal only refers to does not stop it.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import * as Y from 'yjs';
import type * as React from 'react';
import { t, type CanvasProposal } from '@breatic/shared';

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
vi.mock('@web/spaces/canvas/record/RecordPanelContainer', () => ({ RecordPanelContainer: (): null => null }));

import { toast } from '@web/lib/toast';
import { modelsApi } from '@web/data/api';
import { canvasApi } from '@web/data/api/canvas';
import * as canvasSpace from '@web/data/yjs/canvas-space';
import { docName, getDoc, _resetForTests } from '@web/data/yjs/manager';
import { TooltipProvider } from '@web/components/ui/tooltip';
import { ProposalCard } from '@web/pages/project/chat/ProposalCard';
import { ProposalSurroundingsContext } from '@web/pages/project/chat/proposal-surroundings';
import { CanvasSpace } from '@web/spaces/canvas/CanvasSpace';
import { createEmptyNode, type CreatableNodeType } from '@web/spaces/canvas/node-factory';
import { mockSpace, type Nodes } from '@web/spaces/canvas/__tests__/canvas-harness';
import { useSocket } from '@web/data/yjs/use-socket';
import { useCanvasStore } from '@web/stores';
import { canvasSessions } from '@web/stores/canvas-session';
import { useSpaceOpenRequestStore } from '@web/stores/space-open-request';
import { useSpaceOperationsStore } from '@web/stores/space-operations';
import { useCurrentUserStore } from '@web/stores/current-user';
import { voicesApi } from '@web/data/api/voices';
import { plainWords } from '@web/lib/slotted-text';

const PID = 'p-edit';
const SID = 's-edit';
const NAME = docName.canvasSpace(PID, SID);
const PHOTO_URL = 'https://ours.example/image/photo.png';

/** A proposal node, with the fields this change adds to it. */
type Node = CanvasProposal['nodes'][number];

/**
 * Put a node on the canvas the way the canvas creates one.
 * @param type - Its type.
 * @param data - Data written over the empty node's.
 * @returns Its id.
 */
function seed(type: CreatableNodeType, data: Record<string, unknown>): string {
  const node = createEmptyNode(type, { x: 0, y: 0 }, 'u-9');
  canvasSpace.addNode(PID, SID, { ...node, data: { ...node.data, ...data } });
  return node.id;
}

/**
 * A proposal on this canvas.
 * @param nodes - Its nodes.
 * @param extra - Its edges and the rest.
 * @returns The proposal.
 */
function proposalOf(nodes: Node[], extra: Record<string, unknown> = {}): CanvasProposal {
  return { nodes, edges: [], rationale: 'Change the canvas', spaceId: SID, spaceName: 'Board', ...extra } as CanvasProposal;
}

/**
 * Mount the canvas, mirroring what its document holds, beside the card.
 * @param proposal - The card's proposal.
 */
function mount(proposal: CanvasProposal): void {
  vi.mocked(canvasSpace.useCanvasSpace).mockReturnValue(mockSpace(canvasSpace.readCanvasGraph(PID, SID).nodes as unknown as Nodes, true));
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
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

/**
 * Press Apply and wait for the canvas to take the intent.
 */
async function pressApply(): Promise<void> {
  fireEvent.click(screen.getByTestId('proposal-apply'));
  await waitFor(() => expect(useCanvasStore.getState().pendingProposalPlacement).toBeNull());
}

beforeEach(() => {
  _resetForTests();
  getDoc(NAME);
  useCurrentUserStore.getState().setUser({ id: 'u-9', name: 'Ada', email: 'ada@example.com', personalStudio: null, membershipTier: 'base' });
  useCanvasStore.setState({ pendingProposalPlacement: null });
  useSpaceOpenRequestStore.setState({ state: { status: 'none' } });
  vi.mocked(useSocket).mockReturnValue({ provider: null, synced: true, hasEverSynced: true, status: 'connected', writeAccess: 'granted', authFailedReason: null });
  vi.spyOn(modelsApi, 'list').mockResolvedValue({ image: [], video: [], audio: [], tts: [], three_d: [], total: 0, credit_multiplier: 1 });
  vi.spyOn(canvasApi, 'ingestUrl').mockResolvedValue(undefined as never);
});

afterEach(() => {
  _resetForTests();
  canvasSpace._resetCanvasUndoCacheForTests();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

describe('Apply on a card that changes a node already on the canvas (inner#2039 design 5.5)', () => {
  it('writes onto the node itself and places nothing new (acceptance 1)', async () => {
    const hero = seed('image', { name: 'Hero', content: PHOTO_URL });
    mount(proposalOf([{ existing: hero, role: 'generate', type: 'image', name: 'Hero night', before: { name: 'Hero', content: PHOTO_URL } } as Node]));

    await pressApply();

    await waitFor(() => expect((canvasSpace.readCanvasGraph(PID, SID).nodes.find((n) => n.id === hero)?.data as { name?: string }).name).toBe('Hero night'));
    expect(canvasSpace.readCanvasGraph(PID, SID).nodes.map((n) => n.id)).toEqual([hero]);
    expect(toast.warning).not.toHaveBeenCalled();
    expect(toast.error).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.getByTestId('proposal-apply').getAttribute('aria-busy')).toBeNull());
  });

  it('leaves a held recording its panel, asking nothing (inner#1697 §6)', async () => {
    const recorded = seed('audio', { name: 'Voice' });
    mount(proposalOf([{ role: 'generate', type: 'image', name: 'Poster', mode: 't2i', model: 'paint', takesPrompt: true, prompt: [{ text: 'A poster.' }] }]));
    const session = canvasSessions.of(SID).getState;
    act(() => { session().openRecordPanel(recorded); session().setRecordingHold('unsaved'); });

    await pressApply();

    await waitFor(() => expect(canvasSpace.readCanvasGraph(PID, SID).nodes).toHaveLength(2));
    expect(session()).toMatchObject({ panelKind: 'record', panelHostId: recorded, recordingAsk: null });
    act(() => session().forceClosePanel());
  });

  it.each([
    ['is recorded into', 'has a recording you haven\'t used yet', 'unsaved'],
    ['has its recording being put in', 'is generating and cannot be deleted', 'using'],
    ['has a file on its way', 'is generating and cannot be deleted', 'none'],
  ] as const)('writes nothing when a node it deletes %s, and says so (inner#1697)', async (_name, said, hold) => {
    const voice = seed('audio', { name: 'Voice' });
    const hero = seed('image', { name: 'Hero', content: PHOTO_URL });
    mount(proposalOf([
      { existing: hero, role: 'source', type: 'image', name: 'Hero night', before: { name: 'Hero', content: PHOTO_URL } } as Node,
      { existing: voice, role: 'source', type: 'audio', name: 'Voice', remove: true, before: { name: 'Voice' } } as Node,
    ]));
    const session = canvasSessions.of(SID).getState;
    const operations = useSpaceOperationsStore.getState();
    act(() => {
      operations.register(SID, voice);
      if (hold === 'none') return;
      session().openRecordPanel(voice);
      session().setRecordingHold(hold);
    });

    await pressApply();

    await waitFor(() => expect(toast.warning).toHaveBeenCalledTimes(1));
    expect(plainWords(vi.mocked(toast.warning).mock.calls[0]![0] as React.ReactNode)).toContain(`“Voice” ${said}`);
    expect(canvasSpace.readCanvasGraph(PID, SID).nodes.map((n) => [n.id, (n.data as { name?: string }).name])).toEqual([[voice, 'Voice'], [hero, 'Hero']]);
    act(() => {
      operations.unregister(SID, voice);
      session().forceClosePanel();
    });
  });

  it('deletes a node whose record panel is open with nothing recorded (inner#1697)', async () => {
    const voice = seed('audio', { name: 'Voice' });
    mount(proposalOf([{ existing: voice, role: 'source', type: 'audio', name: 'Voice', remove: true, before: { name: 'Voice' } } as Node]));
    const session = canvasSessions.of(SID).getState;
    act(() => session().openRecordPanel(voice));

    await pressApply();

    await waitFor(() => expect(canvasSpace.readCanvasGraph(PID, SID).nodes).toEqual([]));
    expect(toast.warning).not.toHaveBeenCalled();
    act(() => session().forceClosePanel());
  });

  it('runs what it landed when pressed again after Apply, writing nothing twice, and stops once a node it runs is gone or another card changed one', async () => {
    const paint = { name: 'paint', display_name: 'Paint', modality: 'image', mode: ['t2i'], description: '', guide: '', tier: 'optional', generation_time: 5, takes_prompt: true, params: {}, availability: { upstreams: [] } };
    vi.spyOn(modelsApi, 'list').mockResolvedValue({ image: [paint, { ...paint, name: 'sketch', display_name: 'Sketch' }], video: [], audio: [], tts: [], three_d: [], total: 1, credit_multiplier: 1 } as never);
    const createRun = vi.spyOn(canvasApi, 'createRun').mockResolvedValue({} as never);
    const hero = seed('image', { name: 'Hero', content: PHOTO_URL });
    const photo = seed('image', { name: 'Photo', content: PHOTO_URL });
    const before = { name: 'Hero', content: PHOTO_URL, generation: { mode: 't2i', model: 'sketch', params: {} } };
    canvasSpace.setNodeMode(PID, SID, hero, 't2i', 'sketch', {});
    canvasSpace.setNodeMode(PID, SID, photo, 't2i', 'sketch', {});
    mount(proposalOf([
      { existing: hero, role: 'generate', type: 'image', name: 'Hero', mode: 't2i', model: 'paint', takesPrompt: true, prompt: [{ text: 'A hero at night.' }], before } as Node,
      { existing: photo, role: 'generate', type: 'image', name: 'Photo', remove: true, before: { ...before, name: 'Photo' } } as Node,
      { role: 'generate', type: 'image', name: 'Poster', mode: 't2i', model: 'paint', takesPrompt: true, prompt: [{ text: 'A poster.' }] },
    ]));
    await pressApply();
    await waitFor(() => expect(canvasSpace.getPromptFragment(PID, SID, hero, 't2i')?.toString()).toContain('A hero at night.'));
    await waitFor(() => expect(screen.getByTestId('proposal-apply').getAttribute('aria-busy')).toBeNull());
    const landed = canvasSpace.readCanvasGraph(PID, SID).nodes.map((n) => n.id);
    const poster = landed.find((id) => id !== hero)!;
    const words = canvasSpace.getPromptFragment(PID, SID, hero, 't2i')!;
    words.doc!.transact(() => (words.get(0) as Y.XmlElement).insert(0, [new Y.XmlText('Mine: ')]));

    fireEvent.click(screen.getByTestId('proposal-apply-run'));

    await waitFor(() => expect(createRun).toHaveBeenCalledTimes(1));
    expect((createRun.mock.calls[0]![0].steps as Array<{ node_id: string }>).map((step) => step.node_id).sort()).toEqual([hero, poster].sort());
    expect(canvasSpace.readCanvasGraph(PID, SID).nodes.map((n) => n.id)).toEqual(landed);
    expect(canvasSpace.getPromptFragment(PID, SID, hero, 't2i')?.toString()).toContain('Mine: ');
    expect(toast.warning).not.toHaveBeenCalled();

    // Another card that changes the node this one placed leaves this one to run it.
    canvasSpace.setNodeLandedBy(PID, SID, poster, { card: 'call-2', at: 0 });
    await waitFor(() => expect(screen.getByTestId('proposal-apply').getAttribute('aria-busy')).toBeNull());
    fireEvent.click(screen.getByTestId('proposal-apply-run'));
    await waitFor(() => expect(createRun).toHaveBeenCalledTimes(2));
    expect(createRun.mock.calls[1]![0].steps).toHaveLength(2);

    canvasSpace.removeElements(PID, SID, [poster], []);
    await waitFor(() => expect(screen.getByTestId('proposal-apply').getAttribute('aria-busy')).toBeNull());
    fireEvent.click(screen.getByTestId('proposal-apply-run'));
    await waitFor(() => expect(toast.warning).toHaveBeenCalledTimes(1));
    expect(plainWords(vi.mocked(toast.warning).mock.calls[0]![0] as React.ReactNode)).toContain(t('chat.proposal.conflict.gone', { name: 'Poster' }));
    expect(createRun).toHaveBeenCalledTimes(2);

    canvasSpace.setNodeLandedBy(PID, SID, hero, { card: 'call-2', at: 0 });
    await waitFor(() => expect(screen.getByTestId('proposal-apply').getAttribute('aria-busy')).toBeNull());
    await pressApply();
    await waitFor(() => expect(toast.warning).toHaveBeenCalledTimes(2));
    expect(plainWords(vi.mocked(toast.warning).mock.calls[1]![0] as React.ReactNode)).toContain(t('chat.proposal.conflict.model', { name: 'Hero' }));
  });

  it('writes nothing when a node it changes was locked since, says so once naming it, and frees the card (acceptance 3)', async () => {
    const hero = seed('image', { name: 'Hero', content: PHOTO_URL });
    canvasSpace.setNodeLocked(PID, SID, hero, true);
    const doc = getDoc(NAME);
    const before = Y.encodeStateVector(doc);
    mount(proposalOf([{ existing: hero, role: 'generate', type: 'image', name: 'Hero night', before: { name: 'Hero', content: PHOTO_URL } } as Node]));

    await pressApply();

    await waitFor(() => expect(toast.warning).toHaveBeenCalledTimes(1));
    expect(plainWords(vi.mocked(toast.warning).mock.calls[0]![0] as React.ReactNode)).toContain('Hero');
    expect(toast.error).not.toHaveBeenCalled();
    expect(Y.encodeStateVector(doc)).toEqual(before);
    await waitFor(() => expect(screen.getByTestId('proposal-apply').getAttribute('aria-busy')).toBeNull());
    expect(screen.getByTestId<HTMLButtonElement>('proposal-apply').disabled).toBe(false);
  });

  it('checks an audio node against its first voice even when no panel has read it yet (round 1, G1)', async () => {
    const speech = {
      name: 'speech', display_name: 'Speech', modality: 'audio', mode: ['tts'], description: '', guide: '', tier: 'optional',
      generation_time: 10, takes_prompt: true, params: { voice_id: { description: '', default: null, remote_source: 'voices' } },
      availability: { upstreams: [] },
    };
    vi.spyOn(modelsApi, 'list').mockResolvedValue({ image: [], video: [], audio: [speech], tts: [], three_d: [], total: 1, credit_multiplier: 1 } as never);
    vi.spyOn(voicesApi, 'list').mockResolvedValue({ voices: [{ id: 'first', name: 'First' }] } as never);
    const voice = seed('audio', { name: 'Voice' });
    canvasSpace.setNodeMode(PID, SID, voice, 'tts', 'speech', {});
    mount(proposalOf([{ existing: voice, role: 'generate', type: 'audio', name: 'Voice over', before: { name: 'Voice', generation: { mode: 'tts', model: 'speech', params: { voice_id: 'first' } } } } as Node]));

    await pressApply();

    await waitFor(() => expect((canvasSpace.readCanvasGraph(PID, SID).nodes.find((n) => n.id === voice)?.data as { name?: string }).name).toBe('Voice over'));
    expect(toast.warning).not.toHaveBeenCalled();
  });

  it('lands a new node wired from a locked node it only refers to', async () => {
    const photo = seed('image', { name: 'Portrait', content: PHOTO_URL });
    canvasSpace.setNodeLocked(PID, SID, photo, true);
    mount(proposalOf([
      { existing: photo, role: 'source', type: 'image', name: 'Portrait' } as Node,
      { role: 'generate', type: 'image', name: 'Watercolour', mode: 'i2i', model: 'some-model', takesPrompt: true, params: {}, prompt: [{ text: 'watercolour of ' }, { ref: 0 }] },
    ], { edges: [{ fromIndex: 0, toIndex: 1 }] }));

    await pressApply();

    await waitFor(() => expect(canvasSpace.readCanvasGraph(PID, SID).nodes).toHaveLength(2));
    const made = canvasSpace.readCanvasGraph(PID, SID).nodes.find((n) => n.id !== photo)!;
    expect(canvasSpace.readCanvasGraph(PID, SID).edges.map((e) => [e.source, e.target])).toEqual([[photo, made.id]]);
    expect(toast.warning).not.toHaveBeenCalled();
  });
});
