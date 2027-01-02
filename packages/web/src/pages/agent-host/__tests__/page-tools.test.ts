// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * What a local Agent's tools do to the Spaces (inner#2487, acceptance 7):
 * a checked proposal is on the canvas or in the document by the time the
 * program is answered, a refused one leaves nothing, and an Agent takes back
 * its own last step and nobody else's.
 */

import { QueryClient } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fc from 'fast-check';
import * as Y from 'yjs';
import { documentBodyFragment, newId, readRecordOf, t, type CanvasProposal, type DocumentProposal } from '@breatic/shared';

vi.mock('@web/data/yjs/collab-socket', async (importOriginal) => {
  const actual = (await import('@web/data/yjs/__tests__/helpers/fake-collab')).withFakeCollab(await importOriginal<typeof import('@web/data/yjs/collab-socket')>());
  const { getDoc } = await import('@web/data/yjs/manager');
  return { ...actual, readDocConnection: (name: string) => ({ document: getDoc(name), provider: null, writeAccess: 'granted', hasEverSynced: true }) };
});
vi.mock('@web/data/upload/media-upload', async (importOriginal) => ({ ...(await importOriginal<object>()), uploadMedia: vi.fn() }));
vi.mock('@web/pages/project/chat/space-request-read', async (importOriginal) => ({ ...(await importOriginal<object>()), readRequestedSpaces: vi.fn() }));
vi.mock('@web/data/yjs/space-rpc-client', async (importOriginal) => ({ ...(await importOriginal<object>()), sendSpaceRpc: vi.fn() }));

import { byokApi, type KeyPlan } from '@web/data/api/byok';
import { canvasApi } from '@web/data/api/canvas';
import { modelsApi } from '@web/data/api';
import { uploadMedia, UploadFailedError } from '@web/data/upload/media-upload';
import { fakeCollab } from '@web/data/yjs/__tests__/helpers/fake-collab';
import * as canvasSpace from '@web/data/yjs/canvas-space';
import { destroyDoc, docName, getDoc, _resetForTests } from '@web/data/yjs/manager';
import { sendSpaceRpc } from '@web/data/yjs/space-rpc-client';
import { keyPlanKey } from '@web/features/byok/byok-query';
import { asAgentStep } from '@web/pages/agent-host/agent-steps';
import type { PageToolDeps } from '@web/pages/agent-host/page-tool';
import { callAgentTool, PAGE_LENT_TOOLS } from '@web/pages/agent-host/page-tools';
import { ToolRefusal, type SpaceHold } from '@web/pages/agent-host/space-hold';
import { readRequestedSpaces } from '@web/pages/project/chat/space-request-read';
import { snapshotOfPick } from '@web/spaces/canvas/attach-nodes';
import { pickReaders } from '@web/spaces/canvas/pick-for-agent';
import { nodeFieldsOf } from '@web/spaces/canvas/canvas-node-fields';
import { createVideoToolDraft } from '@web/spaces/canvas/mini-tool/video/video-tool-edit';
import { createEmptyNode } from '@web/spaces/canvas/node-factory';
import { placeBesideNode } from '@web/spaces/canvas/place-beside-node';
import { buildDocumentEditor } from '@web/spaces/document/build-document-editor';
import * as documentMedia from '@web/spaces/document/document-external-media';
import * as documentEditors from '@web/spaces/document/document-editor-cache';
import { peekDocumentEditor, _resetDocumentEditorCacheForTests } from '@web/spaces/document/document-editor-cache';
import { resetRunOnceForTests } from '@web/stores/task-actions-in-flight';

const PID = 'p1';
const CANVAS = '11111111-1111-4111-8111-111111111111';
const DOCUMENT = '22222222-2222-4222-8222-222222222222';
const CATALOG = {
  image: [{
    name: 'painter', display_name: 'Painter', modality: 'image', mode: ['t2i'], description: '', guide: '', tier: 'optional',
    generation_time: 10, takes_prompt: true, params: {}, availability: { upstreams: [{ upstream: 'x', weight: 1, configured: true, envVar: 'X' }] },
  }],
  video: [], audio: [], tts: [], three_d: [], total: 1, credit_multiplier: 1,
};

type Node = CanvasProposal['nodes'][number];

const callTool = vi.fn();
const fillFileInput = vi.fn();
const saved = vi.fn(async () => undefined);
const hold: SpaceHold = {
  open: async (name) => ({ name, doc: getDoc(name), provider: fakeCollab.providerFor(name) as never }),
  saved,
  release: () => undefined,
};

/** An Agent that has done nothing yet. */
function agent(): PageToolDeps {
  return {
    conversationId: newId(), runId: 'r1', userId: 'u-9', projectId: PID, hold, url: 'ws://collab', limits: { spaceReadMaxChars: 100_000, spaceReadTimeoutMs: 1000 },
    queryClient: new QueryClient({ defaultOptions: { queries: { retry: false } } }),
    api: { callTool }, host: { fillFileInput },
  };
}

/** Call a tool as the program does. */
function call(deps: PageToolDeps, name: string, input: unknown, signal = new AbortController().signal): ReturnType<typeof callAgentTool> {
  return callAgentTool(deps, name, input, signal);
}

/** What the server prices a proposal at. */
const PRICES = [{ index: 0, estimate: { credits: 3, bound: 'exact' } }];

/** Have the server pass a canvas proposal, and call the tool. */
function propose(deps: PageToolDeps, nodes: Node[], generate = false, signal?: AbortSignal): ReturnType<typeof callAgentTool> {
  const existing = nodes.some((node) => node.existing !== undefined);
  callTool.mockResolvedValueOnce({
    output: 'It is on the canvas.',
    proposal: { placed: true, nodes, edges: [], rationale: 'why', prices: PRICES, ...(existing ? { spaceId: CANVAS, spaceName: 'Board' } : {}) },
  });
  return call(deps, 'propose_canvas_action', { space_id: CANVAS, generate, nodes, edges: [], rationale: 'why' }, signal);
}

/** Have the server pass a document proposal, and call the tool. */
function insert(deps: PageToolDeps, body: string, signal?: AbortSignal): ReturnType<typeof callAgentTool> {
  const proposal: DocumentProposal = {
    proposalId: newId(), spaceId: DOCUMENT, spaceName: 'Script', kind: 'insert', blockId: null, body, title: 'Scene', heading: '', original: '', blockType: null, lossy: false,
  };
  callTool.mockResolvedValueOnce({ output: 'It is in the document.', proposal: { placed: true, ...proposal } });
  return call(deps, 'propose_document_edit', { space_id: DOCUMENT }, signal);
}

const added = { role: 'generate', type: 'image', name: 'Sky', mode: 't2i', model: 'painter', takesPrompt: true, params: {}, prompt: [{ text: 'a sky' }] } as Node;

/** The canvas's nodes now: id, name, position and group. */
function nodesNow(): { id: string; name: unknown; position: unknown; parentId: unknown }[] {
  return canvasSpace.readCanvasGraph(PID, CANVAS).nodes.map((node) => ({ id: node.id, name: (node.data as { name?: string }).name, position: node.position, parentId: node.parentId }));
}

/** A node's record as reading the canvas now would keep it. */
function readNow(id: string): NonNullable<Node['before']> {
  const readers = pickReaders(CATALOG as never, getDoc(docName.canvasSpace(PID, CANVAS)), () => undefined);
  const [entry] = snapshotOfPick(canvasSpace.readCanvasGraph(PID, CANVAS), [id], readers)!.nodes;
  return readRecordOf(nodeFieldsOf(entry!));
}

/** Put a node on the canvas, as a collaborator would. */
function seed(over: Record<string, unknown> = {}, data: Record<string, unknown> = {}, type = 'image'): string {
  const node = createEmptyNode('image', { x: 0, y: 0 }, 'u-1');
  canvasSpace.addNode(PID, CANVAS, { ...node, type, ...over, data: { name: 'Hero', content: 'https://cdn/hero.png', ...data } } as never);
  canvasSpace.getCanvasUndoManager(getDoc(docName.canvasSpace(PID, CANVAS)), docName.canvasSpace(PID, CANVAS)).clear();
  return node.id;
}

/** Give the Project its two Spaces. */
function openProject(): void {
  const spaces = getDoc(docName.projectMeta(PID)).getMap<Y.Map<unknown>>('spaces');
  for (const [id, type, name] of [[CANVAS, 'canvas', 'Board'], [DOCUMENT, 'document', 'Script']] as const) {
    spaces.set(id, new Y.Map(Object.entries({ id, type, name })));
  }
}

beforeEach(() => {
  openProject();
  fakeCollab.caller.userId = 'u-9';
  vi.spyOn(modelsApi, 'list').mockResolvedValue(CATALOG as never);
  vi.spyOn(byokApi, 'keyPlan').mockResolvedValue({ payer: 'self', payerUserId: 'u-9', llm: { usesAccountKey: false }, relaxedModeration: false, inMainlandChina: false, models: {}, upstreamNames: {} } as never);
  vi.spyOn(canvasApi, 'createRun').mockResolvedValue({ steps: [] });
  vi.spyOn(canvasApi, 'paste').mockResolvedValue({ map: {}, media: {} } as never);
});

afterEach(() => {
  _resetDocumentEditorCacheForTests();
  canvasSpace._resetCanvasUndoCacheForTests();
  _resetForTests();
  resetRunOnceForTests();
  fakeCollab.reset();
  vi.restoreAllMocks();
  callTool.mockReset();
  document.body.innerHTML = '';
});

describe('a canvas proposal', () => {
  it('is on the canvas and saved when the program is answered, with the ids of its nodes, and generates nothing unasked', async () => {
    const answer = await propose(agent(), [added]);
    const [node] = nodesNow();
    expect(node?.name).toBe('Sky');
    expect(answer).toEqual({ text: expect.stringContaining(node!.id) as string, shown: { landed: { spaceId: CANVAS, nodeIds: [node!.id], placed: 1 } } });
    expect(saved).toHaveBeenCalled();
    expect(canvasApi.createRun).not.toHaveBeenCalled();
  });

  it('generates what it places when asked to, and shows what that costs', async () => {
    const answer = await propose(agent(), [added], true);
    expect(answer.shown).toMatchObject({ landed: { generating: PRICES } });
    const [node] = nodesNow();
    expect(vi.mocked(canvasApi.createRun).mock.calls[0]?.[0]).toMatchObject({ project_id: PID, space_id: CANVAS, steps: [{ node_id: node!.id }] });
  });

  it('puts nothing there once the call is given up', async () => {
    const control = new AbortController();
    vi.mocked(modelsApi.list).mockImplementation(async () => {
      control.abort();
      return CATALOG as never;
    });
    await expect(propose(agent(), [added], true, control.signal)).rejects.toThrow();
    expect(nodesNow()).toEqual([]);
    expect(canvasApi.createRun).not.toHaveBeenCalled();
  });

  it('keeps what is there and generates nothing when it is given up after placing', async () => {
    const control = new AbortController();
    saved.mockImplementationOnce(async () => { control.abort(); });
    await expect(propose(agent(), [added], true, control.signal)).rejects.toThrow();
    expect(nodesNow()).toHaveLength(1);
    expect(canvasApi.createRun).not.toHaveBeenCalled();
  });

  it('stays on the canvas and says why when it cannot generate', async () => {
    const answer = await propose(agent(), [{ ...added, model: 'gone' } as Node], true);
    expect(nodesNow()).toHaveLength(1);
    expect(answer.text).toContain(t('canvas.generatePanel.modelUnavailable'));
    expect(answer.shown).not.toHaveProperty('landed.generating');
    expect(canvasApi.createRun).not.toHaveBeenCalled();
  });

  it('writes nothing when a node it changes is no longer as read, and names it', async () => {
    const hero = seed({}, { name: 'Renamed' });
    const before = { ...readNow(hero), name: 'Hero' };
    const answer = await propose(agent(), [{ existing: hero, role: 'source', type: 'image', name: 'Hero night', before } as Node]);
    expect(answer).toEqual({ text: expect.stringContaining(hero) as string, error: true });
    expect(nodesNow()[0]?.name).toBe('Renamed');
  });

  it('is refused for a Space that is not a canvas, naming the canvases there are', async () => {
    callTool.mockResolvedValueOnce({ output: 'It is on the canvas.', proposal: { placed: true, nodes: [added], edges: [], rationale: 'why' } });
    const answer = await call(agent(), 'propose_canvas_action', { space_id: DOCUMENT, generate: false, nodes: [added] });
    expect(answer).toEqual({ text: expect.stringContaining(CANVAS) as string, error: true });
  });

  it('hands back what the server refuses, untouched', async () => {
    callTool.mockResolvedValueOnce({ output: 'That was refused.' });
    expect(await call(agent(), 'propose_canvas_action', { space_id: CANVAS })).toEqual({ text: 'That was refused.' });
    callTool.mockResolvedValueOnce({ error: 'No credits left.' });
    expect(await call(agent(), 'understand_media', {})).toEqual({ text: 'No credits left.', error: true });
    callTool.mockResolvedValueOnce({ error: 'No answer came.', credits: 2 });
    expect(await call(agent(), 'understand_media', {})).toEqual({ text: 'No answer came.', error: true, credits: 2 });
  });
});

describe('a document proposal', () => {
  it('is in the document when the program is answered, and the Agent can take it back', async () => {
    const deps = agent();
    const answer = await insert(deps, 'A new scene.');
    const editor = peekDocumentEditor(docName.documentSpace(PID, DOCUMENT))!.editor;
    /** The words of the body. */
    const words = (): string => editor.prosemirrorState.doc.textContent;
    expect(answer).toEqual({ text: 'It is in the document.', shown: { landed: { spaceId: DOCUMENT } } });
    expect(words()).toContain('A new scene.');
    expect((await call(deps, 'undo_last_step', {})).error).toBeUndefined();
    expect(words()).not.toContain('A new scene.');
  });

  it('is not written once the call is given up', async () => {
    const control = new AbortController();
    const deps = agent();
    deps.hold = { ...hold, open: async (name) => {
      if (name === docName.documentSpace(PID, DOCUMENT)) control.abort();
      return hold.open(name);
    } };
    await expect(insert(deps, 'A new scene.', control.signal)).rejects.toThrow();
    expect(peekDocumentEditor(docName.documentSpace(PID, DOCUMENT))!.editor.prosemirrorState.doc.textContent).not.toContain('A new scene.');
  });

  it('is not written when the call is given up while it is being made ready', async () => {
    const control = new AbortController();
    const prepare = vi.spyOn(documentMedia, 'ourMediaPrefixReady').mockImplementationOnce(async () => {
      control.abort();
      return null;
    });
    await insert(agent(), 'A new scene.', control.signal).catch(() => undefined);
    expect(prepare).toHaveBeenCalled();
    expect(peekDocumentEditor(docName.documentSpace(PID, DOCUMENT))!.editor.prosemirrorState.doc.textContent).not.toContain('A new scene.');
  });

  it('is written through one editor however often the Agent writes', async () => {
    const deps = agent();
    const built = vi.spyOn(documentEditors, 'getDocumentEditor');
    await insert(deps, 'One.');
    await insert(deps, 'Two.');
    expect(built).toHaveBeenCalledTimes(1);
  });
});

describe('reading Spaces', () => {
  // A node read without the plan reads as relaxed where its payer may not have it, and the check then refuses what runs (inner#2512).
  it('reads a Space on the key plan as it is now, and reads it still when the plan cannot be had', async () => {
    const deps = agent();
    const plans: unknown[] = [];
    vi.mocked(readRequestedSpaces).mockImplementation(async ({ queryClient }) => {
      plans.push(queryClient.getQueryData<KeyPlan>(keyPlanKey(PID))?.relaxedModeration);
      return [];
    });
    const read = (one: PageToolDeps): ReturnType<typeof callAgentTool> => call(one, 'request_space_content', { spaces: [{ id: CANVAS }] });
    await read(deps);
    vi.mocked(byokApi.keyPlan).mockResolvedValueOnce({ relaxedModeration: true, models: {} } as never);
    await read(deps);
    vi.mocked(byokApi.keyPlan).mockRejectedValueOnce(new Error('offline'));
    await expect(read(agent())).resolves.not.toMatchObject({ error: true });
    expect(plans).toEqual([false, true, undefined]);
  });

  it('gives the program the content alone, and sends what was read with the proposals on it until they change it', async () => {
    const deps = agent();
    const hero = seed();
    const canvas = { spaceId: CANVAS, spaceName: 'Board', nodes: [{ id: hero, type: 'image', name: 'Hero', locked: false, partial: false, cut: [] }], edges: [] };
    const blocks = [{ id: 'b1', type: 'paragraph', text: 'A line.', heading: '', lossy: false }];
    vi.mocked(readRequestedSpaces).mockResolvedValue([
      { id: CANVAS, name: 'Board', kind: 'canvas', state: 'read', content: 'nodes', total_chars: 5, detail: 'full', canvas },
      { id: DOCUMENT, name: 'Script', kind: 'document', state: 'read', content: 'A line.', total_chars: 7, blocks_total: 1, blocks },
    ] as never);
    const read = await call(deps, 'request_space_content', { spaces: [{ id: CANVAS }, { id: DOCUMENT }] });
    expect(read.text).toContain('A line.');
    expect(read.text).not.toContain('"blocks":');
    expect(read.shown).toEqual({ spaces: [{ id: CANVAS, name: 'Board', kind: 'canvas', state: 'read' }, { id: DOCUMENT, name: 'Script', kind: 'document', state: 'read' }] });

    const change = { existing: hero, role: 'source', type: 'image', name: 'Hero night', before: readNow(hero) } as Node;
    expect(await propose(deps, [change])).toMatchObject({ shown: { landed: { spaceId: CANVAS } } });
    expect(callTool.mock.lastCall?.[2]).toMatchObject({ read_canvases: [canvas], read_documents: [] });
    await propose(deps, [change]);
    expect(callTool.mock.lastCall?.[2]).toMatchObject({ read_canvases: [{ ...canvas, nodes: [] }] });
    await insert(deps, 'More.');
    expect(callTool.mock.lastCall?.[2]).toMatchObject({ read_canvases: [], read_documents: [{ spaceId: DOCUMENT, blocks, blocksTotal: 1 }] });
  });
});

describe('move_or_rename_nodes', () => {
  it('moves and renames as one step the Agent can take back', async () => {
    const deps = agent();
    const id = seed();
    await call(deps, 'move_or_rename_nodes', { space_id: CANVAS, nodes: [{ id, position: { x: 300, y: 40 }, name: 'Lead' }] });
    expect(nodesNow()).toEqual([{ id, name: 'Lead', position: { x: 300, y: 40 }, parentId: undefined }]);
    await call(deps, 'undo_last_step', {});
    expect(nodesNow()).toEqual([{ id, name: 'Hero', position: { x: 0, y: 0 }, parentId: undefined }]);
  });

  it('changes nothing when one of the nodes is locked or gone, and says which', async () => {
    const [free, locked] = [seed(), seed({}, { locked: true })];
    const answer = await call(agent(), 'move_or_rename_nodes', { space_id: CANVAS, nodes: [{ id: free, name: 'A' }, { id: locked, name: 'B' }, { id: 'nobody', name: 'C' }] });
    expect(answer).toEqual({ text: `Nothing was changed: ${locked} is locked; nobody is not on the canvas.`, error: true });
    expect(nodesNow().map((node) => node.name)).toEqual(['Hero', 'Hero']);
  });
});

describe('undo_last_step', () => {
  it('takes back the Agent\'s own step alone, whatever another Agent changed on the same canvas since', async () => {
    const [one, other] = [agent(), agent()];
    await propose(one, [added]);
    await propose(other, [{ ...added, name: 'Sea' } as Node]);
    expect((await call(one, 'undo_last_step', {})).error).toBeUndefined();
    expect(nodesNow().map((node) => node.name)).toEqual(['Sea']);
    expect(await call(one, 'undo_last_step', {})).toEqual({ text: expect.stringContaining('nothing of yours') as string, error: true });
    expect((await call(other, 'undo_last_step', {})).error).toBeUndefined();
    expect(nodesNow()).toEqual([]);
  });

  it('takes back the Agent\'s own words in a document another Agent wrote in since', async () => {
    const [one, other] = [agent(), agent()];
    await insert(one, 'One.');
    await insert(other, 'Two.');
    expect((await call(one, 'undo_last_step', {})).error).toBeUndefined();
    expect(words()).toBe('Two.');
  });

  it('never takes a step for that of an Agent whose write was going on meanwhile', async () => {
    const [one, other] = [agent(), agent()];
    await insert(other, 'First.');
    await insert(other, 'Second.');
    let answer: (() => void) | undefined;
    // As an annotation waits for collab.
    const comment = asAgentStep(one.conversationId, await hold.open(docName.documentSpace(PID, DOCUMENT)), () => new Promise<void>((resolve) => { answer = resolve; }));
    await vi.waitFor(() => expect(answer).toBeDefined());
    expect((await call(other, 'undo_last_step', {})).error).toBeUndefined();
    answer!();
    await comment;
    expect(await call(one, 'undo_last_step', {})).toEqual({ text: expect.stringContaining('nothing of yours') as string, error: true });
    expect(words()).toBe('First.');
    expect((await call(other, 'undo_last_step', {})).error).toBeUndefined();
    expect(words()).toBe('');
  });

  it('takes back two steps when it is called twice at once', async () => {
    const deps = agent();
    await propose(deps, [added]);
    await propose(deps, [{ ...added, name: 'Sea' } as Node]);
    const answers = await Promise.all([call(deps, 'undo_last_step', {}), call(deps, 'undo_last_step', {})]);
    expect(answers.map((answer) => answer.error)).toEqual([undefined, undefined]);
    expect(nodesNow()).toEqual([]);
  });

  /** The words of the document's body. */
  const words = (): string => peekDocumentEditor(docName.documentSpace(PID, DOCUMENT))!.editor.prosemirrorState.doc.textContent;

  it('takes back the step before one that the Space turned away', async () => {
    const deps = agent();
    await insert(deps, 'A new scene.');
    // The Space is rebuilt from what collab holds, as after a refused write.
    saved.mockImplementationOnce(async () => {
      destroyDoc(docName.canvasSpace(PID, CANVAS));
      throw new ToolRefusal('no room');
    });
    expect(await propose(deps, [added])).toEqual({ text: 'no room', error: true });
    expect((await call(deps, 'undo_last_step', {})).shown).toEqual({ landed: { spaceId: DOCUMENT } });
    expect(words()).not.toContain('A new scene.');
  });

  it('never takes back an older step in place of one whose history is gone', async () => {
    const deps = agent();
    await insert(deps, 'A new scene.');
    await propose(deps, [added]);
    destroyDoc(docName.canvasSpace(PID, CANVAS));
    for (let i = 0; i < 2; i++) expect(await call(deps, 'undo_last_step', {})).toEqual({ text: expect.stringContaining(CANVAS) as string, error: true });
    expect(words()).toContain('A new scene.');
  });

  it('takes back that step alone: of one whose content the user removed since nothing is left, and what lies before it stays', async () => {
    const [one, other] = [agent(), agent()];
    await propose(other, [{ ...added, name: 'Sea' } as Node]);
    await propose(one, [added]);
    // As a collaborator's change arrives, outside the history.
    const doc = getDoc(docName.canvasSpace(PID, CANVAS));
    const nodes = doc.getMap<Y.Map<unknown>>('nodesMap');
    doc.transact(() => { nodes.delete(nodesNow().find((node) => node.name === 'Sky')!.id); }, 'remote');
    expect(await call(one, 'undo_last_step', {})).toEqual({ text: expect.stringContaining('nothing changed') as string, error: true });
    expect(nodesNow().map((node) => node.name)).toEqual(['Sea']);
    expect(await call(one, 'undo_last_step', {})).toEqual({ text: expect.stringContaining('nothing of yours') as string, error: true });
    expect((await call(other, 'undo_last_step', {})).error).toBeUndefined();
    expect(nodesNow()).toEqual([]);
  });

  /** Join a document as a collaborator, whose changes arrive as they are made. */
  function joinAs(name: string): Y.Doc {
    const doc = getDoc(name);
    const peer = new Y.Doc();
    Y.applyUpdate(peer, Y.encodeStateAsUpdate(doc));
    doc.on('update', (update, origin) => { if (origin !== 'peer') Y.applyUpdate(peer, update, 'main'); });
    peer.on('update', (update, origin) => { if (origin !== 'main') Y.applyUpdate(doc, update, 'peer'); });
    return peer;
  }

  /** A field of a node's data, as the collaborator has it. */
  const dataOf = (peer: Y.Doc, id: string): Y.Map<unknown> => peer.getMap<Y.Map<Y.Map<unknown>>>('nodesMap').get(id)!.get('data')!;

  /** Name a node, as an Agent. */
  const rename = (deps: PageToolDeps, id: string, name: string): ReturnType<typeof callAgentTool> => call(deps, 'move_or_rename_nodes', { space_id: CANVAS, nodes: [{ id, name }] });

  /** The document's first block. */
  const firstBlock = (): { id: string; type: string } => peekDocumentEditor(docName.documentSpace(PID, DOCUMENT))!.editor.document[0]!;

  /** Have the server pass a rewrite of the document's first block, and call the tool. */
  async function rewrite(deps: PageToolDeps, body: string): Promise<void> {
    const block = firstBlock() as { id: string; type: string; content?: { text: string }[] };
    callTool.mockResolvedValueOnce({ output: 'It is in the document.', proposal: { placed: true, proposalId: newId(), spaceId: DOCUMENT, spaceName: 'Script', kind: 'rewrite', blockId: block.id, body, title: 'Scene', heading: '', original: block.content!.map((run) => run.text).join(''), blockType: block.type, lossy: false } });
    expect((await call(deps, 'propose_document_edit', { space_id: DOCUMENT })).error).toBeUndefined();
  }

  /** Where the refusal of a step somebody has changed since names what they changed. */
  const changedSince = (id: string): unknown => ({ text: expect.stringMatching(new RegExp(`${id}.*nothing changed`)) as string, error: true });

  it.each(['## Alpha words.', '- Alpha words.', 'Alpha words.'])('leaves a block rewritten as "%s" once somebody wrote in it, and says so', async (body) => {
    const [one, other] = [agent(), agent()];
    await insert(other, 'Zero words.\n\nTail.');
    await rewrite(one, body);
    await insert(other, 'Elsewhere.');
    expect((await call(one, 'undo_last_step', {})).error).toBeUndefined();
    expect(words()).toBe('Zero words.Tail.Elsewhere.');

    await rewrite(one, body);
    const peer = joinAs(docName.documentSpace(PID, DOCUMENT));
    const texts = [...documentBodyFragment(peer).createTreeWalker((node) => node instanceof Y.XmlText)] as unknown as Y.XmlText[];
    texts.find((text) => text.toString().includes('Alpha'))!.insert(5, ' USER');
    expect(await call(one, 'undo_last_step', {})).toEqual(changedSince(firstBlock().id));
    expect(words()).toBe('Alpha USER words.Tail.Elsewhere.');
    expect(documentBodyFragment(peer).toString()).toBe(documentBodyFragment(getDoc(docName.documentSpace(PID, DOCUMENT))).toString());
  });

  it('leaves blocks it wrote once somebody moved one of them', async () => {
    const [one, other] = [agent(), agent()];
    await insert(other, 'Tail.');
    await insert(one, 'Zero words.\n\nMore words.');
    const { editor } = peekDocumentEditor(docName.documentSpace(PID, DOCUMENT))!;
    const { id } = editor.document.at(-1)! as { id: string };
    const peer = joinAs(docName.documentSpace(PID, DOCUMENT));
    // As a collaborator's editor moves a block: deleted, and written anew where it goes.
    const group = documentBodyFragment(peer).get(0) as Y.XmlElement;
    const last = group.length - 1;
    peer.transact(() => {
      const again = (group.get(last) as Y.XmlElement).clone();
      group.delete(last, 1);
      group.insert(0, [again]);
    });
    expect(words()).toBe('More words.Tail.Zero words.');
    expect(await call(one, 'undo_last_step', {})).toEqual(changedSince(id));
    expect(words()).toBe('More words.Tail.Zero words.');
  });

  it('leaves a block it wrote once somebody wrote in it', async () => {
    const deps = agent();
    await insert(deps, 'Zero words.');
    const texts = [...documentBodyFragment(joinAs(docName.documentSpace(PID, DOCUMENT))).createTreeWalker((node) => node instanceof Y.XmlText)] as unknown as Y.XmlText[];
    texts.find((text) => text.toString().includes('Zero'))!.insert(4, ' USER');
    expect((await call(deps, 'undo_last_step', {})).error).toBe(true);
    expect(words()).toBe('Zero USER words.');
  });

  it('never writes an older value over what somebody set in between', async () => {
    const [one, other] = [agent(), agent()];
    const id = seed();
    const peer = joinAs(docName.canvasSpace(PID, CANVAS));
    await rename(one, id, 'A1');
    dataOf(peer, id).set('name', 'USER');
    await rename(one, id, 'A2');
    expect((await call(one, 'undo_last_step', {})).error).toBeUndefined();
    expect(nodesNow()[0]!.name).toBe('USER');
    expect(await call(one, 'undo_last_step', {})).toEqual(changedSince(id));
    expect(nodesNow()[0]!.name).toBe('USER');

    await rename(one, id, 'A3');
    await rename(other, id, 'B1');
    expect((await call(one, 'undo_last_step', {})).error).toBe(true);
    expect(nodesNow()[0]!.name).toBe('B1');
    // A field somebody emptied is changed as well.
    await rename(one, id, 'A4');
    dataOf(peer, id).delete('name');
    expect((await call(one, 'undo_last_step', {})).error).toBe(true);
    expect(nodesNow()[0]!.name).toBeUndefined();
  });

  it('takes back a change whatever somebody changed elsewhere on the same node', async () => {
    const deps = agent();
    const id = seed();
    const peer = joinAs(docName.canvasSpace(PID, CANVAS));
    await rename(deps, id, 'A1');
    dataOf(peer, id).set('content', 'https://cdn/new.png');
    expect((await call(deps, 'undo_last_step', {})).error).toBeUndefined();
    expect(nodesNow()[0]!.name).toBe('Hero');
    expect(dataOf(peer, id).get('content')).toBe('https://cdn/new.png');
  });

  it('takes back a node it placed that was generated on or moved since, and leaves one somebody worked on', async () => {
    const deps = agent();
    const peer = joinAs(docName.canvasSpace(PID, CANVAS));
    await propose(deps, [added]);
    const made = nodesNow()[0]!.id;
    // What collab writes once a run of it is done.
    const done = { content: 'https://cdn/r.png', taskCounts: { done: 1 }, mediaWidth: 1024, mediaHeight: 1024, mimeType: 'image/png', size: 9, coverUrl: 'https://cdn/c.webp', results: [{ status: 'done' }], selectedResult: 0, draft: { taskId: 't1' }, taskResultEventId: '1-0', miniToolResultOrigin: { taskId: 't1' } };
    // What the page writes when a Motion video takes its content's place, and when a video tool opens on it.
    const opened = { sourceAnimation: { nodeId: 'm1' }, 'miniToolDraft:video.split': splitDraft(), 'miniToolAnalysis:a1': { toolId: 'video.split' } };
    for (const [key, value] of Object.entries({ ...done, ...opened })) dataOf(peer, made).set(key, value);
    dataOf(peer, made).set('locked', true);
    dataOf(peer, made).delete('locked');
    peer.getMap<Y.Map<unknown>>('nodesMap').get(made)!.set('position', { x: 9, y: 9 });
    expect((await call(deps, 'undo_last_step', {})).error).toBeUndefined();
    expect(nodesNow()).toEqual([]);

    await propose(deps, [added]);
    const again = nodesNow()[0]!.id;
    dataOf(peer, again).set('name', 'My sky');
    expect(await call(deps, 'undo_last_step', {})).toEqual(changedSince(again));
    expect(nodesNow().map((node) => node.name)).toEqual(['My sky']);
  });

  it('leaves what somebody has locked since, itself or the group around it, and says which', async () => {
    const [one, other] = [agent(), agent()];
    const peer = joinAs(docName.canvasSpace(PID, CANVAS));
    const id = seed();
    await rename(one, id, 'A1');
    dataOf(peer, id).set('locked', true);
    expect(await call(one, 'undo_last_step', {})).toEqual(changedSince(id));
    expect(nodesNow()[0]!.name).toBe('A1');
    dataOf(peer, id).delete('locked');

    await propose(other, [added, { ...added, name: 'Two' } as Node]);
    const two = nodesNow().find((node) => node.name === 'Two')!;
    const group = nodesNow().find((node) => node.id === two.parentId)!;
    const [inGroup, groupAt] = [two.position, group.position] as { x: number; y: number }[];
    const move = (x: number): ReturnType<typeof callAgentTool> =>
      call(one, 'move_or_rename_nodes', { space_id: CANVAS, nodes: [{ id: two.id, position: { x, y: groupAt!.y + inGroup!.y } }] });
    // Moved inside the group, then taken out of it.
    for (const x of [groupAt!.x + inGroup!.x + 4, 9000]) {
      expect((await move(x)).error).toBeUndefined();
      expect(nodesNow().find((node) => node.id === two.id)!.parentId).toBe(x === 9000 ? undefined : group.id);
      dataOf(peer, group.id as string).set('locked', true);
      const left = nodesNow();
      const refused = await call(one, 'undo_last_step', {});
      expect(refused.error).toBe(true);
      expect(nodesNow()).toEqual(left);
      dataOf(peer, group.id as string).delete('locked');
    }
  });

  it('takes back a move that shifted what had been locked before it', async () => {
    const one = agent();
    const peer = joinAs(docName.canvasSpace(PID, CANVAS));
    await propose(agent(), [added, { ...added, name: 'Two' } as Node]);
    const [moved, locked] = nodesNow().filter((node) => node.parentId !== undefined);
    const group = nodesNow().find((node) => node.id === locked!.parentId)!;
    dataOf(peer, locked!.id).set('locked', true);
    const before = nodesNow();
    const { x, y } = group.position as { x: number; y: number };
    expect((await call(one, 'move_or_rename_nodes', { space_id: CANVAS, nodes: [{ id: moved!.id, position: { x: x - 10, y: y - 10 } }] })).error).toBeUndefined();
    expect(nodesNow().find(({ id }) => id === locked!.id)!.position).not.toEqual(locked!.position);
    expect((await call(one, 'undo_last_step', {})).error).toBeUndefined();
    expect(nodesNow()).toEqual(before);
  });

  it('takes away a group it made with the nodes in it, one that was taken out and put back included', async () => {
    const one = agent();
    const peer = joinAs(docName.canvasSpace(PID, CANVAS));
    await propose(one, [added, { ...added, name: 'Two' } as Node]);
    const two = nodesNow().find((node) => node.name === 'Two')!;
    const node = peer.getMap<Y.Map<unknown>>('nodesMap').get(two.id)!;
    peer.transact(() => { node.delete('parentId'); node.set('position', { x: 5000, y: 5000 }); });
    peer.transact(() => { node.set('parentId', two.parentId); node.set('position', two.position); });
    expect((await call(one, 'undo_last_step', {})).error).toBeUndefined();
    expect(nodesNow()).toEqual([]);
  });

  it.each(['moved out of', 'removed from'])('puts nothing it %s a group back once the group is gone, and says which', async (how) => {
    const one = agent();
    const peer = joinAs(docName.canvasSpace(PID, CANVAS));
    await propose(agent(), [added, { ...added, name: 'Two' } as Node]);
    const two = nodesNow().find((node) => node.name === 'Two')!;
    const answer = how === 'moved out of'
      ? await call(one, 'move_or_rename_nodes', { space_id: CANVAS, nodes: [{ id: two.id, position: { x: 9000, y: 9000 } }] })
      : await propose(one, [{ existing: two.id, role: 'generate', type: 'image', name: 'Two', remove: true, before: readNow(two.id) } as Node]);
    expect(answer.error).toBeUndefined();
    const nodes = peer.getMap<Y.Map<unknown>>('nodesMap');
    peer.transact(() => {
      for (const node of nodes.values()) if (node.get('parentId') === two.parentId) node.delete('parentId');
      nodes.delete(two.parentId as string);
    });
    const left = nodesNow();
    expect(await call(one, 'undo_last_step', {})).toEqual({ text: expect.stringContaining(two.parentId as string) as string, error: true });
    expect(nodesNow()).toEqual(left);
    expect(await call(one, 'undo_last_step', {})).toEqual({ text: expect.stringContaining('nothing of yours') as string, error: true });
  });

  it('takes back a new name in a group locked since, which holds places alone', async () => {
    const one = agent();
    const peer = joinAs(docName.canvasSpace(PID, CANVAS));
    await propose(agent(), [added, { ...added, name: 'Two' } as Node]);
    const two = nodesNow().find((node) => node.name === 'Two')!;
    await rename(one, two.id, 'Named');
    dataOf(peer, two.parentId as string).set('locked', true);
    expect((await call(one, 'undo_last_step', {})).error).toBeUndefined();
    expect(nodesNow().find((node) => node.id === two.id)!.name).toBe('Two');
  });

  type Point = { x: number; y: number };

  /** Put a node somewhere on the canvas, as an Agent: written as a user's drag is. */
  const move = (deps: PageToolDeps, id: string, x: number, y: number): ReturnType<typeof callAgentTool> =>
    call(deps, 'move_or_rename_nodes', { space_id: CANVAS, nodes: [{ id, position: { x, y } }] });

  /** The draft Split opens with. */
  const splitDraft = (): ReturnType<typeof createVideoToolDraft<'video.split'>> =>
    createVideoToolDraft('video.split', { nodeId: newId(), canonicalURL: 'https://cdn/r.mp4', mediaInfo: { width: 960, height: 540, duration: 5, mimeType: 'video/mp4' } });

  /** Where a node stands on the canvas. */
  const standsAt = (id: string): Point => {
    const all = nodesNow();
    const node = all.find((one) => one.id === id)!;
    const [at, corner] = [node.position, all.find((one) => one.id === node.parentId)?.position ?? { x: 0, y: 0 }] as [Point, Point];
    return { x: at.x + corner.x, y: at.y + corner.y };
  };

  /** Two nodes in a group, which another Agent placed. */
  const pairInGroup = async (): Promise<{ a: string; b: string; group: string }> => {
    await propose(agent(), [added, { ...added, name: 'Two' } as Node]);
    const [a, b] = ['Sky', 'Two'].map((name) => nodesNow().find((node) => node.name === name)!) as [ReturnType<typeof nodesNow>[number], ReturnType<typeof nodesNow>[number]];
    return { a: a.id, b: b.id, group: a.parentId as string };
  };

  it.each<[string, Partial<Node>]>([
    ['prompt', { prompt: [{ text: 'like ' }, { ref: 0 }] }],
    ['shot', { type: 'video', mode: 't2v', shots: [{ duration: 3, prompt: [{ text: 'like ' }, { ref: 0 }] }, { duration: 2, prompt: [{ text: 'end' }] }] } as unknown as Partial<Node>],
  ])('takes back a node whose %s names another that was generated or renamed since, and leaves one whose words somebody wrote in', async (_what, words) => {
    const mention = (peer: Y.Doc, change: (chip: Y.XmlElement) => void): void => {
      const walk = (held: unknown): void => {
        if (held instanceof Y.Map) held.forEach(walk);
        else if (held instanceof Y.XmlElement && held.nodeName === 'referenceMention') change(held);
        else if (held instanceof Y.XmlFragment || held instanceof Y.Array) held.toArray().forEach(walk);
      };
      walk(peer.getMap('nodesMap'));
    };
    const poster = { ...added, name: 'Poster', ...words } as Node;
    const peer = joinAs(docName.canvasSpace(PID, CANVAS));
    const one = agent();
    await propose(one, [added, poster]);
    // As the prompt editor does when its panel opens.
    const written = vi.fn((chip: Y.XmlElement) => { chip.setAttribute('thumbnail', 'https://cdn/r.png'); chip.setAttribute('label', 'Dusk'); });
    mention(peer, written);
    expect(written).toHaveBeenCalledOnce();
    expect((await call(one, 'undo_last_step', {})).error).toBeUndefined();
    expect(nodesNow()).toEqual([]);

    await propose(one, [added, poster]);
    const left = nodesNow();
    mention(peer, (chip) => chip.setAttribute('sourceNodeId', 'another'));
    expect(await call(one, 'undo_last_step', {})).toEqual(changedSince(left.find((node) => node.name === 'Poster')!.id));
    expect(nodesNow()).toEqual(left);
  });

  it('leaves a node it placed once somebody put another note in its prompt', async () => {
    const one = agent();
    await propose(one, [{ ...added, prompt: [{ slot: { kind: 'note', label: 'Add a photo' } }, { text: 'a sky' }] } as Node]);
    const { id } = nodesNow()[0]!;
    const prompts = dataOf(joinAs(docName.canvasSpace(PID, CANVAS)), id).get('prompts') as Y.Map<Y.XmlFragment>;
    (prompts.get('t2i')!.get(0) as Y.XmlElement).setAttribute('label', 'Add two photos');
    expect(await call(one, 'undo_last_step', {})).toEqual(changedSince(id));
    expect(nodesNow()).toHaveLength(1);
  });

  it.each<[string,(data: Y.Map<unknown>) => void]>([
    ['an annotation', (data) => (data.get('annotationThreads') as Y.Map<unknown>).set('t1', new Y.Map([['comments', Y.Array.from(['Please make it darker'])]]))],
    ['another count', (data) => data.set('outputCount', 4)],
    ['a picture to follow', (data) => data.set('styleImageUrls', ['https://cdn/mine.png'])],
    ['cuts in a video tool', (data) => data.set('miniToolDraft:video.split', { ...splitDraft(), revision: newId(), params: { cuts: [12] } })],
  ])('leaves a node it placed once somebody gave it %s', async (_what, give) => {
    const one = agent();
    await propose(one, [added]);
    const { id } = nodesNow()[0]!;
    const data = dataOf(joinAs(docName.canvasSpace(PID, CANVAS)), id);
    give(data);
    const left = JSON.stringify(data.toJSON());
    expect(await call(one, 'undo_last_step', {})).toEqual(changedSince(id));
    expect(JSON.stringify(data.toJSON())).toBe(left);
  });

  it('takes back a picture it placed that somebody generated on since', async () => {
    const one = agent();
    await propose(one, [{ role: 'source', type: 'image', name: 'Sky', material: 'https://cdn/sky.png', materialMedia: { coverUrl: null, width: 8, height: 8, duration: null, mimeType: 'image/png', size: 9 } } as unknown as Node]);
    const data = dataOf(joinAs(docName.canvasSpace(PID, CANVAS)), nodesNow()[0]!.id);
    expect(data.get('content')).toBe('https://cdn/sky.png');
    for (const [key, value] of Object.entries({ content: 'https://cdn/r.png', mediaWidth: 1024, size: 10 })) data.set(key, value);
    expect((await call(one, 'undo_last_step', {})).error).toBeUndefined();
    expect(nodesNow()).toEqual([]);
  });

  it('takes back a node whose slot was given the cover and length of its file since, and leaves one given another file', async () => {
    const peer = joinAs(docName.canvasSpace(PID, CANVAS));
    const media = { coverUrl: null, width: null, height: null, duration: null, mimeType: 'video/mp4', size: 9 };
    const nodes = [{ role: 'source', type: 'video', name: 'Dance', material: 'https://cdn/d.mp4', materialMedia: media }, { ...added, type: 'video', mode: 'animate', name: 'Clip', fills: { video: [0] } }] as unknown as Node[];
    const one = agent();
    const slot = async (): Promise<{ id: string; data: Y.Map<unknown> }> => {
      await propose(one, nodes);
      const { id } = nodesNow().find((node) => node.name === 'Clip')!;
      expect(dataOf(peer, id).get('drivingVideo')).toEqual({ url: 'https://cdn/d.mp4' });
      return { id, data: dataOf(peer, id) };
    };
    // As collab does once a read that had failed comes through.
    (await slot()).data.set('drivingVideo', { url: 'https://cdn/d.mp4', cover: 'https://cdn/c.webp', duration: 5 });
    expect((await call(one, 'undo_last_step', {})).error).toBeUndefined();
    expect(nodesNow()).toEqual([]);

    const { id, data } = await slot();
    data.set('drivingVideo', { url: 'https://cdn/mine.mp4' });
    expect(await call(one, 'undo_last_step', {})).toEqual(changedSince(id));
  });

  it.each([['from', undefined], ['to', undefined], ['to', 'video.split']])('minds a connection somebody drew %s their node since, unless a tool drew it (%s)', async (way, toolId) => {
    const one = agent();
    const mine = seed();
    await propose(one, [added]);
    const { id } = nodesNow().find((node) => node.name === 'Sky')!;
    const [source, target] = way === 'from' ? [mine, id] : [id, mine];
    canvasSpace.addEdge(PID, CANVAS, { id: `${source}->${target}`, source, target, ...(toolId === undefined ? {} : { toolId }) });
    const undone = await call(one, 'undo_last_step', {});
    if (toolId === undefined) expect(undone).toEqual(changedSince(id));
    else expect(undone.error).toBeUndefined();
    expect(nodesNow()).toHaveLength(toolId === undefined ? 2 : 1);
  });

  it('takes back a node whose results somebody put in nodes of their own since', async () => {
    const one = agent();
    await propose(one, [added]);
    placeBesideNode(PID, CANVAS, nodesNow()[0]!.id, 'u-1', { type: 'image', prefix: 'VIEW', cols: 1, tiles: [{ size: undefined, data: {} }] });
    expect((await call(one, 'undo_last_step', {})).error).toBeUndefined();
    expect(nodesNow().map((node) => node.name)).toEqual(['VIEW-Sky']);
  });

  it('takes back a name it gave a node that somebody has connected since', async () => {
    const one = agent();
    const [source, target] = [seed(), seed()];
    await rename(one, target, 'Wall');
    canvasSpace.addEdge(PID, CANVAS, { id: `${source}->${target}`, source, target });
    expect((await call(one, 'undo_last_step', {})).error).toBeUndefined();
    expect(nodesNow().map((node) => node.name)).toEqual(['Hero', 'Hero']);
    expect(canvasSpace.readCanvasGraph(PID, CANVAS).edges).toHaveLength(1);
  });

  it('takes back a group it placed that somebody made larger since', async () => {
    const one = agent();
    await propose(one, [added, { ...added, name: 'Two' } as Node]);
    canvasSpace.resizeGroup(PID, CANVAS, nodesNow().find((node) => node.parentId)!.parentId as string, { x: 0, y: 0 }, 5000, 5000);
    expect((await call(one, 'undo_last_step', {})).error).toBeUndefined();
    expect(nodesNow()).toEqual([]);
  });

  it('takes back a move of a node whose group is long gone', async () => {
    const one = agent();
    const id = seed({ parentId: 'nobody' });
    await move(one, id, 500, 0);
    expect((await call(one, 'undo_last_step', {})).error).toBeUndefined();
    expect(nodesNow()[0]!.position).toEqual({ x: 0, y: 0 });
  });

  it('takes back a prompt whose node somebody gave another setting since, and keeps the setting', async () => {
    const one = agent();
    const peer = joinAs(docName.canvasSpace(PID, CANVAS));
    await propose(agent(), [added]);
    const { id } = nodesNow()[0]!;
    const before = readNow(id);
    await propose(one, [{ ...added, existing: id, prompt: [{ text: 'a storm' }], before } as Node]);
    expect(JSON.stringify(readNow(id))).toContain('a storm');
    dataOf(peer, id).set('paramsByModel', { painter: { ratio: '16:9' } });
    expect((await call(one, 'undo_last_step', {})).error).toBeUndefined();
    expect(JSON.stringify(readNow(id))).toContain('a sky');
    expect(dataOf(peer, id).get('paramsByModel')).toEqual({ painter: { ratio: '16:9' } });
  });

  it.each<[string, Node]>([
    ['a prompt', added],
    ['the words of a text', { role: 'written', type: 'text', name: 'Script', prompt: [{ text: 'a sky' }] } as unknown as Node],
  ])('leaves a step that wrote %s again as it was, once somebody wrote in it', async (_what, node) => {
    const one = agent();
    await propose(agent(), [node]);
    const { id } = nodesNow()[0]!;
    const rename = (): ReturnType<typeof propose> => propose(one, [{ ...node, name: 'Storm', existing: id, before: readNow(id) } as Node]);
    await rename();
    expect((await call(one, 'undo_last_step', {})).error).toBeUndefined();
    expect(nodesNow()[0]!.name).toBe(node.name);

    await rename();
    const wordsIn = (held: unknown): Y.XmlText[] => {
      if (held instanceof Y.XmlText) return [held];
      if (held instanceof Y.Map) return [...held.values()].flatMap(wordsIn);
      return held instanceof Y.XmlFragment ? held.toArray().flatMap(wordsIn) : [];
    };
    const peer = joinAs(docName.canvasSpace(PID, CANVAS));
    wordsIn(peer.getMap('nodesMap').get(id)).find((words) => words.toString() === 'a sky')!.insert(1, ' deep');
    const left = readNow(id);
    expect(JSON.stringify(left)).toContain('a deep sky');
    expect(await call(one, 'undo_last_step', {})).toEqual({ text: expect.stringContaining(id) as string, error: true });
    expect(readNow(id)).toEqual(left);
  });

  it.each(['moved', 'widened'])('leaves a group it %s once that grew, and takes back its name alone', async (how) => {
    const one = agent();
    const { b, group } = await pairInGroup();
    const [was, at] = [standsAt(group), standsAt(b)];
    if (how === 'moved') await move(one, group, was.x + 600, was.y);
    else await move(one, b, at.x + 60, at.y);
    // As the canvas does by itself once a picture in the group is larger.
    const grow = (): void => {
      const { width, height } = canvasSpace.readCanvasGraph(PID, CANVAS).nodes.find((node) => node.id === group)!.data as { width: number; height: number };
      canvasSpace.expandGroup(PID, CANVAS, group, standsAt(group), width, height + 60);
    };
    grow();
    const left = canvasSpace.readCanvasGraph(PID, CANVAS).nodes;
    expect(await call(one, 'undo_last_step', {})).toEqual({ text: expect.stringContaining(group) as string, error: true });
    expect(canvasSpace.readCanvasGraph(PID, CANVAS).nodes).toEqual(left);

    const { name } = nodesNow().find((node) => node.id === group)!;
    await call(one, 'move_or_rename_nodes', { space_id: CANVAS, nodes: [{ id: group, name: 'Act 1' }] });
    grow();
    expect((await call(one, 'undo_last_step', {})).error).toBeUndefined();
    expect(nodesNow().find((node) => node.id === group)!.name).toEqual(name);
  });

  it('takes back a move in a group it widened and somebody dragged since, and leaves the group there', async () => {
    const one = agent();
    const { b, group } = await pairInGroup();
    const inGroup = nodesNow().find((node) => node.id === b)!.position;
    const at = standsAt(b);
    await move(one, b, at.x + 60, at.y);
    await move(agent(), group, 4000, 300);
    expect((await call(one, 'undo_last_step', {})).error).toBeUndefined();
    expect(nodesNow().find((node) => node.id === b)!.position).toEqual(inGroup);
    expect(standsAt(group)).toEqual({ x: 4000, y: 300 });
  });

  it.each(['dragged that', 'made it wider'])('puts a node back into its group where somebody %s', async (how) => {
    const one = agent();
    const { a, b, group } = await pairInGroup();
    const was = nodesNow().find((node) => node.id === a)!;
    await move(one, a, 9000, 9000);
    if (how === 'dragged that') await move(agent(), group, 4000, 300);
    else await move(agent(), b, standsAt(b).x + 120, standsAt(b).y);
    expect((await call(one, 'undo_last_step', {})).error).toBeUndefined();
    expect(nodesNow().find((node) => node.id === a)).toEqual(was);
  });

  it.each([['left', -120, 0], ['top', 0, -290]])('leaves a node out of its group once that grew over its %s edge', async (_edge, x, y) => {
    const one = agent();
    const { a, b, group } = await pairInGroup();
    await move(one, a, 9000, 9000);
    const at = standsAt(b);
    await move(agent(), b, at.x + x, at.y + y);
    const left = nodesNow();
    expect(await call(one, 'undo_last_step', {})).toEqual({ text: expect.stringContaining(group) as string, error: true });
    expect(nodesNow()).toEqual(left);
  });

  it('leaves a node somebody has put into a group since, whose place was not counted from it', async () => {
    const one = agent();
    const { a, group } = await pairInGroup();
    const node = joinAs(docName.canvasSpace(PID, CANVAS)).getMap<Y.Map<unknown>>('nodesMap').get(a)!;
    node.delete('parentId');
    await move(one, a, 2000, 50);
    node.set('parentId', group);
    const left = nodesNow();
    expect(await call(one, 'undo_last_step', {})).toEqual(changedSince(a));
    expect(nodesNow()).toEqual(left);
  });

  it('takes back the rest of a step once somebody deleted part of it', async () => {
    const [one, a, b] = [agent(), seed(), seed()];
    await call(one, 'move_or_rename_nodes', { space_id: CANVAS, nodes: [{ id: a, name: 'A1' }, { id: b, name: 'B1' }] });
    joinAs(docName.canvasSpace(PID, CANVAS)).getMap('nodesMap').delete(a);
    expect((await call(one, 'undo_last_step', {})).error).toBeUndefined();
    expect(nodesNow().map(({ name }) => name)).toEqual(['Hero']);
  });

  it('takes a step back whole or changes nothing, and refuses only where somebody changed what it changed', async () => {
    type Entry = { name: unknown; position: unknown; parentId: unknown; width: unknown; height: unknown; locked: unknown };
    const all = (): Record<string, Entry> => Object.fromEntries(canvasSpace.readCanvasGraph(PID, CANVAS).nodes.map((node) => {
      const { name, width, height, locked } = node.data as Record<string, unknown>;
      return [node.id, { name, position: node.position, parentId: node.parentId, width, height, locked: locked === true }];
    }));
    const same = (one: unknown, other: unknown): boolean => JSON.stringify(one) === JSON.stringify(other);
    const which = fc.integer({ min: 0, max: 3 });
    const by = fc.record({ x: fc.constantFrom(-400, -60, 0, 60, 3000), y: fc.constantFrom(-60, 0, 60) });
    const moved = fc.record({ type: fc.constant('move' as const), which, by });
    const named = fc.record({ type: fc.constant('name' as const), which, name: fc.constantFrom('X', 'Y') });
    // What a member writes differs from what the step left: one who sets the same on purpose has set it all the same.
    const members = fc.oneof(moved.filter(({ by: { x, y } }) => x !== 0 || y !== 0), named.map((did) => ({ ...did, name: `${did.name}2` })), fc.record({ type: fc.constantFrom('lock' as const, 'unlock' as const, 'delete' as const, 'undo' as const, 'grow' as const), which }));
    let [undone, refused] = [0, 0];
    await fc.assert(fc.asyncProperty(fc.array(fc.oneof(moved, named), { minLength: 1, maxLength: 3 }), fc.array(members, { maxLength: 5 }), async (changes, since) => {
      canvasSpace._resetCanvasUndoCacheForTests();
      _resetForTests();
      openProject();
      const { a, b, group } = await pairInGroup();
      const ids = [a, b, group, seed({ position: { x: 1500, y: 0 } })];
      const nodes = getDoc(docName.canvasSpace(PID, CANVAS)).getMap<Y.Map<Y.Map<unknown>>>('nodesMap');
      const act = (deps: PageToolDeps, did: { which: number; by?: Point; name?: string }): { id: string; name?: string; position?: Point } => {
        const id = ids[did.which]!;
        if (did.by === undefined) return { id, name: did.name! };
        const at = standsAt(id);
        return { id, position: { x: at.x + did.by.x, y: at.y + did.by.y } };
      };
      const [one, member] = [agent(), agent()];
      const before = all();
      const asked = new Map(changes.map((change) => [`${change.which}`, act(one, change)]));
      if ((await call(one, 'move_or_rename_nodes', { space_id: CANVAS, nodes: [...asked.values()] })).error) return;
      const left = all();
      if (same(left, before)) return;
      const states: Record<string, Entry>[] = [];
      for (const did of since) {
        const id = ids[did.which]!;
        if (did.type === 'undo') await call(member, 'undo_last_step', {});
        else if (!nodes.has(id)) continue;
        else if (did.type === 'move' || did.type === 'name') await call(member, 'move_or_rename_nodes', { space_id: CANVAS, nodes: [act(member, did)] });
        else if (did.type === 'delete') {
          if (id !== group) nodes.delete(id);
        } else if (did.type === 'grow') {
          // As the canvas does by itself once a picture in the group is larger.
          const { position, width, height } = all()[group]!;
          canvasSpace.expandGroup(PID, CANVAS, group, position as Point, width as number, height as number + 40);
        } else getDoc(docName.canvasSpace(PID, CANVAS)).transact(() => nodes.get(id)!.get('data')!.set('locked', did.type === 'lock'), 'peer');
        states.push(all());
      }
      const now = all();
      const answer = await call(one, 'undo_last_step', {});
      const after = all();
      const placed = (id: string): boolean => !same([before[id]!.position, before[id]!.parentId], [left[id]!.position, left[id]!.parentId]);
      const wrote = (id: string): ('name' | 'width' | 'height')[] => (['name', 'width', 'height'] as const).filter((field) => before[id]![field] !== left[id]![field]);
      const changed = ids.filter((id) => placed(id) || wrote(id).length > 0);
      if (answer.error) {
        refused += 1;
        expect(after).toEqual(now);
        const reason = changed.every((id) => now[id] === undefined) || changed.some((id) => states.some((state) => {
          const [is, was] = [state[id], left[id]!];
          if (is === undefined) return false;
          const around = [before[id]!.parentId, was.parentId].filter((one) => one !== undefined) as string[];
          // A group's place and size are one frame.
          const framed = id === group && (placed(id) || wrote(id).some((field) => field !== 'name'));
          return is.locked !== was.locked
            || (framed && !same([is.position, is.width, is.height], [was.position, was.width, was.height]))
            || wrote(id).some((field) => is[field] !== was[field])
            || (placed(id) && (!same([is.position, is.parentId], [was.position, was.parentId]) || around.some((one) => !same(state[one], left[one]))));
        }));
        expect(reason, answer.text).toBe(true);
        return;
      }
      undone += 1;
      for (const id of ids) {
        const [was, is, got] = [before[id]!, now[id], after[id]];
        if (is === undefined) { expect(got).toBeUndefined(); continue; }
        expect(got).toEqual({
          ...is,
          ...Object.fromEntries(wrote(id).map((field) => [field, was[field]])),
          ...(placed(id) ? { position: was.position, parentId: was.parentId } : {}),
        });
        if (is.locked) expect(got).toEqual(is);
        const around = placed(id) && typeof was.parentId === 'string' ? [before[was.parentId]!, after[was.parentId]!] as const : undefined;
        if (around) expect(same(around[0].position, around[1].position) || same([around[0].width, around[0].height], [around[1].width, around[1].height])).toBe(true);
      }
    }), { numRuns: 60 });
    expect(Math.min(undone, refused)).toBeGreaterThan(5);
  });

  /** An editor a collaborator has open on the document. */
  function editorAs(peer: Y.Doc): ReturnType<typeof buildDocumentEditor> {
    const editor = buildDocumentEditor({ fragment: documentBodyFragment(peer) });
    editor.mount(document.body.appendChild(document.createElement('div')));
    return editor;
  }

  /** A block of a collaborator's, by how its words begin. */
  const blockOf = (editor: ReturnType<typeof buildDocumentEditor>, start: string): string =>
    (editor.document as unknown as { id: string; content?: { text: string }[] }[]).find((block) => block.content?.[0]?.text.startsWith(start))!.id;

  /** Each block now: its type and words, with those nested in it. */
  const blocks = (): string[] => {
    type Block = { type: string; content?: { text: string }[]; children: Block[] };
    const read = ({ type, content, children }: Block): string => `${type}: ${(content ?? []).map((run) => run.text).join('')}${children.length === 0 ? '' : ` [${children.map(read).join(', ')}]`}`;
    return (peekDocumentEditor(docName.documentSpace(PID, DOCUMENT))!.editor.document as unknown as Block[]).map(read);
  };

  it('takes back each of the rewrites it made of one block, one after another', async () => {
    const [one, other] = [agent(), agent()];
    await insert(other, 'Zero words.\n\nTail.');
    const states = [blocks()];
    for (const body of ['## Alpha words.', '- Beta words.', 'Beta more words.']) {
      await rewrite(one, body);
      states.push(blocks());
    }
    for (const state of states.slice(0, -1).reverse()) {
      expect((await call(one, 'undo_last_step', {})).error).toBeUndefined();
      expect(blocks()).toEqual(state);
    }
  });

  it('takes back what somebody only commented on', async () => {
    const [one, other] = [agent(), agent()];
    await insert(other, 'Tail.');
    await insert(one, 'Agent words.');
    const { prosemirrorView: view } = editorAs(joinAs(docName.documentSpace(PID, DOCUMENT)));
    view!.state.doc.descendants((node, pos) => {
      if (node.text === 'Agent words.') view!.dispatch(view!.state.tr.addMark(pos, pos + 5, view!.state.schema.marks['comment']!.create({ threadId: 't1', orphan: false })));
    });
    expect((await call(one, 'undo_last_step', {})).error).toBeUndefined();
    expect(blocks()).toEqual(['paragraph: Tail.']);
  });

  it.each<[string,(editor: ReturnType<typeof buildDocumentEditor>) => void]>([
    ['moved its block', (editor) => { editor.setTextCursorPosition(blockOf(editor, 'Agent')); editor.moveBlocksUp(); }],
    ['moved a block past its block', (editor) => { editor.setTextCursorPosition(blockOf(editor, 'User')); editor.moveBlocksDown(); }],
    ['nested a block in its block', (editor) => {
      editor.insertBlocks([{ type: 'paragraph', content: 'Theirs.' }] as never, blockOf(editor, 'Agent'), 'after');
      editor.setTextCursorPosition(blockOf(editor, 'Theirs'));
      editor.nestBlock();
    }],
    ['made words of its block bold', (editor) => {
      const view = editor.prosemirrorView!;
      view.state.doc.descendants((node, pos) => { if (node.text === 'Agent words.') view.dispatch(view.state.tr.addMark(pos, pos + 5, view.state.schema.marks['bold']!.create())); });
    }],
  ])('leaves all of it, or takes back only its own, once somebody %s', async (_what, change) => {
    const [one, other] = [agent(), agent()];
    await insert(other, 'User closing words.');
    await insert(one, 'Agent words.');
    change(editorAs(joinAs(docName.documentSpace(PID, DOCUMENT))));
    const left = blocks();
    const refused = (await call(one, 'undo_last_step', {})).error;
    expect(blocks()).toEqual(refused ? left : left.filter((block) => block !== 'paragraph: Agent words.'));
    expect(blocks().join()).toContain('User closing words.');
  });

  it('takes back a group it made after somebody moved a node of it, and leaves one that holds a node of somebody else', async () => {
    const [one, other] = [agent(), agent()];
    const theirs = seed({ position: { x: 3000, y: 3000 } });
    const pair = [added, { ...added, name: 'Two' } as Node];
    const named = (name: string): { id: string; position: { x: number; y: number } } => nodesNow().find((node) => node.name === name) as never;
    await propose(one, pair);
    expect((await call(other, 'move_or_rename_nodes', { space_id: CANVAS, nodes: [{ id: named('Two').id, position: { x: 100, y: 200 } }] })).error).toBeUndefined();
    expect((await call(one, 'undo_last_step', {})).error).toBeUndefined();
    expect(nodesNow().map((node) => node.id)).toEqual([theirs]);

    await propose(one, pair);
    const group = nodesNow().find((node) => node.id !== theirs && node.parentId === undefined)!;
    const { x, y } = group.position as { x: number; y: number };
    expect((await call(other, 'move_or_rename_nodes', { space_id: CANVAS, nodes: [{ id: theirs, position: { x: x + 24, y: y + 100 } }] })).error).toBeUndefined();
    expect(nodesNow().find((node) => node.id === theirs)!.parentId).toBe(group.id);
    const left = nodesNow();
    expect(await call(one, 'undo_last_step', {})).toEqual(changedSince(group.id));
    expect(nodesNow()).toEqual(left);
  });

  it('changes nothing once the user stopped the run', async () => {
    const deps = agent();
    await propose(deps, [added]);
    const control = new AbortController();
    const opening: PageToolDeps = { ...deps, hold: { ...hold, open: async (name) => { control.abort(); return hold.open(name); } } };
    await call(opening, 'undo_last_step', {}, control.signal).catch(() => undefined);
    expect(nodesNow()).toHaveLength(1);
    expect((await call(deps, 'undo_last_step', {})).error).toBeUndefined();
    expect(nodesNow()).toEqual([]);
  });

  it('keeps a step whose undoing the Space turned away', async () => {
    const deps = agent();
    await insert(deps, 'A new scene.');
    await propose(deps, [added]);
    saved.mockImplementationOnce(async () => {
      destroyDoc(docName.canvasSpace(PID, CANVAS));
      throw new ToolRefusal('no room');
    });
    for (let i = 0; i < 2; i++) expect((await call(deps, 'undo_last_step', {})).error).toBe(true);
    expect(words()).toContain('A new scene.');
  });
});

describe('the other tools of the page', () => {
  it('uploads a file of the folder and answers its address', async () => {
    vi.mocked(uploadMedia).mockResolvedValue({ fileUrl: 'https://cdn/x.png' } as never);
    const file = new File(['x'], 'x.png', { type: 'image/png' });
    fillFileInput.mockImplementationOnce(async (_run: string, _path: string, id: string) => {
      Object.defineProperty(document.getElementById(id), 'files', { value: [file] });
      return true;
    });
    expect(JSON.parse((await call(agent(), 'upload_file', { path: 'out/x.png' })).text)).toEqual({ url: 'https://cdn/x.png', name: 'x.png' });
    expect(vi.mocked(uploadMedia).mock.calls[0]?.slice(0, 2)).toEqual([file, { projectId: PID, derived: true }]);
    fillFileInput.mockResolvedValueOnce(false);
    expect((await call(agent(), 'upload_file', { path: '../secret' })).error).toBe(true);
    expect(document.querySelector('input')).toBeNull();
  });

  it.each([['storage', 'Studio storage is full'], ['unsupportedType', 'x.png isn’t a supported format. Images take ']] as const)('says why a file was not stored: %s', async (reason, sentence) => {
    vi.mocked(uploadMedia).mockRejectedValueOnce(new UploadFailedError(reason));
    fillFileInput.mockImplementationOnce(async (_run: string, _path: string, id: string) => {
      Object.defineProperty(document.getElementById(id), 'files', { value: [new File(['x'], 'x.png', { type: 'image/png' })] });
      return true;
    });
    expect(await call(agent(), 'upload_file', { path: 'x.png' })).toEqual({ text: expect.stringContaining(sentence) as string, error: true });
  });

  it('holds the Project document, which tells how the upload ended, before it uploads', async () => {
    const opened: string[] = [];
    const deps: PageToolDeps = { ...agent(), hold: { ...hold, open: async (name, writes) => {
      opened.push(name);
      return hold.open(name, writes);
    } } };
    vi.mocked(uploadMedia).mockImplementationOnce(async () => {
      expect(opened).toEqual([docName.projectMeta(PID)]);
      return { fileUrl: 'https://cdn/k.png' } as never;
    });
    fillFileInput.mockImplementationOnce(async (_run: string, _path: string, id: string) => {
      Object.defineProperty(document.getElementById(id), 'files', { value: [new File(['x'], 'k.png')] });
      return true;
    });
    expect((await call(deps, 'upload_file', { path: 'k.png' })).text).toContain('https://cdn/k.png');
  });

  it('replies to a sticky note', async () => {
    const note = seed({}, { content: 'Fix the sky' }, 'annotation');
    await call(agent(), 'reply_to_annotation', { space_id: CANVAS, node_id: note, text: 'Done' });
    expect(fakeCollab.requests.at(-1)).toMatchObject({ type: 'annotation:sticky:reply', payload: { nodeId: note, body: 'Done' } });
  });

  it('makes a Space and answers its id', async () => {
    vi.mocked(sendSpaceRpc).mockResolvedValue({ id: 'x', ok: true, result: { spaceId: 's9', type: 'canvas', name: 'Shots' } });
    const answer = await call(agent(), 'create_space', { type: 'canvas', name: 'Shots' });
    expect(answer).toEqual({ text: JSON.stringify({ space_id: 's9', type: 'canvas', name: 'Shots' }), shown: { landed: { spaceId: 's9' } } });
  });

  it('says what is wrong with arguments that do not fit, and describes each tool by its schema', async () => {
    expect(await call(agent(), 'create_space', { type: 'timeline', name: 'x' })).toEqual({ text: expect.stringContaining('do not fit') as string, error: true });
    expect(PAGE_LENT_TOOLS.map((tool) => [tool.name, (tool.inputSchema as { type?: string }).type])).toEqual(
      ['request_space_content', 'upload_file', 'move_or_rename_nodes', 'reply_to_annotation', 'create_space', 'read_scene', 'edit_scene', 'import_model', 'view_scene', 'undo_last_step'].map((name) => [name, 'object']));
  });
});

describe('the schemas a program is sent', () => {
  it('say what a list of a set length holds in words every program reads', () => {
    for (const { name, inputSchema } of PAGE_LENT_TOOLS) expect(JSON.stringify(inputSchema), name).not.toContain('prefixItems');
    const { properties } = PAGE_LENT_TOOLS.find(({ name }) => name === 'view_scene')!.inputSchema as { properties: { position: object } };
    expect(properties.position).toMatchObject({ type: 'array', items: { type: 'number' }, minItems: 3, maxItems: 3 });
  });
});

describe('a tool of the server', () => {
  it('watches one batch at a time for a run, and says to wait for it', async () => {
    let answer: (value: unknown) => void = () => undefined;
    callTool.mockReturnValueOnce(new Promise((resolve) => { answer = resolve; }));
    const first = call(agent(), 'understand_media', {});
    const refused = await call(agent(), 'understand_media', {});
    expect(refused).toEqual({ text: expect.stringMatching(/wait/i) as string, error: true });
    expect(callTool).toHaveBeenCalledTimes(1);
    // Another Agent's run watches beside it.
    callTool.mockResolvedValueOnce({ output: 'A dog.' });
    expect(await call({ ...agent(), runId: 'r2' }, 'understand_media', {})).toEqual({ text: 'A dog.' });
    answer({ output: 'A cat.', credits: 2 });
    expect(await first).toEqual({ text: 'A cat.', credits: 2 });
    callTool.mockResolvedValueOnce({ output: 'A bird.' });
    expect(await call(agent(), 'understand_media', {})).toEqual({ text: 'A bird.' });
  });

  it('holds the Project document before it works on a Space, since what it read may go up as a file', async () => {
    const opened: string[] = [];
    const deps: PageToolDeps = { ...agent(), hold: { ...hold, open: async (name, writes) => {
      opened.push(name);
      return hold.open(name, writes);
    } } };
    callTool.mockImplementationOnce(async () => {
      expect(opened).toEqual([docName.projectMeta(PID)]);
      return { output: 'That was refused.' };
    });
    await call(deps, 'propose_canvas_action', { space_id: CANVAS });
    expect(callTool.mock.calls[0]?.[0]).toEqual({ runId: 'r1', projectId: PID });
  });
});
