// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Reading the Spaces the Agent asked to read, which the page does by itself
 * (inner#1552, design 4.4, DD 5.3; inner#2258).
 *
 * Each requested Space ends in one of five states and the Agent is told each
 * one. A Space this tab already holds synced is read as it stands, with no
 * connection; any other is read over a socket of the read's own, one new
 * Y.Doc and provider per Space, never through the tab's registry, and every
 * one of them is destroyed however the read ends. A part of a Space is read
 * with the numbering the whole would have.
 *
 * The transport is a spy, as in `collab-socket.test.tsx`: the test plays the
 * server by filling a provider's document and emitting its events.
 */

import { QueryClient } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import { blocksToYXmlFragment } from '@blocknote/core/yjs';
import { documentBodyFragment, READ_ONLY_COLLAB_TOKEN, spaceRequestAnswerSchema } from '@breatic/shared';
import type { ModelCatalog } from '@breatic/shared';

import type { ProjectSpace } from '@web/data/yjs/project-meta';
import { MAIN, seededDoc, timeline as timelineOf, track } from '@web/data/yjs/__tests__/timeline-document-fixtures';
import type * as SpaceContextModule from '@web/pages/project/chat/space-context';

interface FakeSocket {
  destroy: ReturnType<typeof vi.fn>;
  config: Record<string, unknown>;
}

interface FakeProvider {
  destroy: ReturnType<typeof vi.fn>;
  attach: ReturnType<typeof vi.fn>;
  emit: (event: string, data?: unknown) => void;
  config: Record<string, unknown>;
}

const { wsInstances, providerInstances, destroyedDocs, editors, packs, peerStates } = vi.hoisted(() => ({
  /** What the other pages on a document say in awareness, as every connection hears it. */
  peerStates: new Map<number, Record<string, unknown>>(),
  wsInstances: [] as FakeSocket[],
  providerInstances: [] as FakeProvider[],
  destroyedDocs: new WeakSet<object>(),
  editors: new Map<string, unknown>(),
  /** Each canvas packing, and a failure to give the next one in place of packing. */
  packs: { count: 0, failNext: null as Error | null },
}));

vi.mock('@hocuspocus/provider', () => ({
  HocuspocusProviderWebsocket: class {
    destroy = vi.fn();
    receivedOnOpenPayload?: Event = undefined;
    listeners: Record<string, Array<(data?: unknown) => void>> = {};
    on(event: string, cb: (data?: unknown) => void): void {
      (this.listeners[event] ??= []).push(cb);
    }
    off(event: string, cb: (data?: unknown) => void): void {
      this.listeners[event] = (this.listeners[event] ?? []).filter((listener) => listener !== cb);
    }
    emit(event: string, data?: unknown): void {
      for (const cb of [...(this.listeners[event] ?? [])]) cb(data);
    }
    config: Record<string, unknown>;
    constructor(config: Record<string, unknown>) {
      this.config = config;
      wsInstances.push(this);
    }
  },
  HocuspocusProvider: class {
    destroy = vi.fn();
    attach = vi.fn();
    detach = vi.fn();
    onOpen = vi.fn();
    isAuthenticated = false;
    authorizedScope: string | undefined = undefined;
    awareness = { getStates: () => peerStates };
    listeners: Record<string, Array<(data?: unknown) => void>> = {};
    on = vi.fn((event: string, cb: (data?: unknown) => void) => {
      (this.listeners[event] ??= []).push(cb);
    });
    off = vi.fn((event: string, cb: (data?: unknown) => void) => {
      this.listeners[event] = (this.listeners[event] ?? []).filter((listener) => listener !== cb);
    });
    emit(event: string, data?: unknown): void {
      for (const cb of [...(this.listeners[event] ?? [])]) cb(data);
    }
    config: Record<string, unknown>;
    document: unknown;
    constructor(config: Record<string, unknown>) {
      this.config = config;
      this.document = config.document;
      const doc = config.document as { on?: (event: string, cb: () => void) => void } | undefined;
      doc?.on?.('destroy', () => destroyedDocs.add(doc));
      providerInstances.push(this);
    }
  },
}));
vi.mock('@web/data/yjs/collab-failure-report', () => ({ reportCollabFailure: vi.fn() }));
vi.mock('@web/pages/project/chat/space-context', async (importOriginal) => {
  const actual = await importOriginal<typeof SpaceContextModule>();
  return {
    ...actual,
    fitCanvasContent: (...args: Parameters<typeof actual.fitCanvasContent>) => {
      packs.count += 1;
      const failed = packs.failNext;
      packs.failNext = null;
      if (failed !== null) throw failed;
      return actual.fitCanvasContent(...args);
    },
  };
});
vi.mock('@web/spaces/document/document-editor-cache', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  peekDocumentEditor: (name: string, doc?: unknown) => {
    const handle = editors.get(name) as { undoManager: { doc: unknown } } | undefined;
    return doc === undefined || handle?.undoManager.doc === doc ? handle : undefined;
  },
}));

const { addNode, setNodeMode } = await import('@web/data/yjs/canvas-space');
const { _resetForTests, docName, getDoc, hasDoc } = await import('@web/data/yjs/manager');
const { _resetCollabSocketForTests, acquireDocProvider, readDocProvider } = await import('@web/data/yjs/collab-socket');
const { ChunkingWebSocket } = await import('@web/data/yjs/chunking-websocket');
const { modelCatalogQuery } = await import('@web/data/model-catalog-query');
const { buildDocumentEditor } = await import('@web/spaces/document/build-document-editor');
const { readRequestedSpaces } = await import('@web/pages/project/chat/space-request-read');
const { byokApi } = await import('@web/data/api/byok');
const { keyPlanKey } = await import('@web/features/byok/byok-query');
const { timelineApi } = await import('@web/data/api/timeline');
const { evictTimelineEditSession, getTimelineEditSession } = await import('@web/data/yjs/timeline-edit-session');

type Requested = Parameters<typeof readRequestedSpaces>[0]['requested'];
type Got = Awaited<ReturnType<typeof readRequestedSpaces>>;

const PID = 'p1';
const URL_PATH = '/ws';
const CATALOG = {
  image: [], video: [], audio: [], tts: [], three_d: [], total: 0, credit_multiplier: 1,
} as unknown as ModelCatalog;

const canvas: ProjectSpace = { id: 'c1', name: 'Cast', type: 'canvas', createdAt: 1 };
const doc: ProjectSpace = { id: 'd1', name: 'Storyboard', type: 'document', createdAt: 2 };
const timeline: ProjectSpace = { id: 't1', name: 'Edit', type: 'timeline', createdAt: 3 };
const doc2: ProjectSpace = { id: 'd2', name: 'Notes', type: 'document', createdAt: 4 };
const scene: ProjectSpace = { id: 'x1', name: 'Set', type: '3d', createdAt: 5 };
const spaces = [canvas, doc, timeline, doc2, scene];

/**
 * A client with the model catalog cached and never stale, as a canvas that
 * has drawn once holds it.
 * @returns The client.
 */
function warmClient(): QueryClient {
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } });
  client.setQueryData(modelCatalogQuery().queryKey, CATALOG);
  return client;
}

/**
 * Start a read with the defaults most cases share.
 * @param requested - The Spaces asked for, as the tool input carries them.
 * @param overrides - What this case changes.
 * @returns The read.
 */
function read(
  requested: Requested,
  overrides: Partial<Parameters<typeof readRequestedSpaces>[0]> = {},
): Promise<Got> {
  return readRequestedSpaces({
    projectId: PID,
    spaces,
    requested,
    queryClient: warmClient(),
    url: URL_PATH,
    limits: { spaceReadMaxChars: 100_000, spaceReadTimeoutMs: 5_000 },
    ...overrides,
  });
}

/**
 * Hold the read results to the answer contract: they parse as a shared
 * answer, each Space asked for is answered once in order, and each echoes the
 * part it was asked for.
 * @param requested - What was asked for.
 * @param got - What was read.
 */
function expectAnswerFor(requested: Requested, got: Got): void {
  expect(spaceRequestAnswerSchema.safeParse({ toolCallId: 'call-1', spaces: got }).success).toBe(true);
  expect(got.map((space) => space.id)).toEqual(requested.map((space) => space.id));
  requested.forEach((asked, i) => {
    const part = asked.blocks !== undefined ? { blocks: asked.blocks } : asked.node_ids !== undefined ? { node_ids: asked.node_ids } : undefined;
    expect((got[i] as { part?: unknown }).part).toEqual(part);
  });
}

/**
 * The state a canvas holding these text nodes encodes to.
 * @param ids - The nodes.
 * @returns The update.
 */
function canvasUpdate(ids: readonly string[]): Uint8Array {
  const seed = `seed-${Math.random().toString(36).slice(2)}`;
  for (const id of ids) {
    addNode(seed, 'src', {
      id,
      type: 'text',
      position: { x: 0, y: 0 },
      data: { name: `Node ${id}`, createdAt: 1, createdBy: 'u1', locked: false, attachments: [] },
    });
  }
  return Y.encodeStateAsUpdate(getDoc(docName.canvasSpace(seed, 'src')));
}

/** A document's content as the server would hand it, and an editor holding the same blocks. */
interface DocumentSeed {
  update: Uint8Array;
  editor: ReturnType<typeof buildDocumentEditor>;
}

/**
 * A document body holding this Markdown, as stored state and as an editor.
 * @param markdown - What it holds.
 * @param trailingEmpty - Whether it ends in an empty block.
 * @returns The seed.
 */
async function documentSeed(markdown: string, trailingEmpty = false): Promise<DocumentSeed> {
  const editor = buildDocumentEditor({ fragment: documentBodyFragment(new Y.Doc()), extensions: [] });
  const parsed = await editor.tryParseMarkdownToBlocks(markdown);
  editor.replaceBlocks(editor.document, trailingEmpty ? [...parsed, { type: 'paragraph' }] as never : parsed);
  const source = new Y.Doc();
  blocksToYXmlFragment(editor as never, editor.document as never, documentBodyFragment(source));
  return { update: Y.encodeStateAsUpdate(source), editor };
}

/**
 * Open a Space in this tab the way a tab does and hear the server sync it.
 * @param name - Its document name.
 * @param update - What the server holds for it.
 * @returns The tab's provider.
 */
function holdSynced(name: string, update: Uint8Array): FakeProvider {
  const tabDoc = getDoc(name);
  Y.applyUpdate(tabDoc, update);
  const provider = acquireDocProvider(name, tabDoc, URL_PATH) as unknown as FakeProvider;
  provider.emit('synced', { state: true });
  return provider;
}

/**
 * The provider the read opened for a document, once it has.
 * @param name - The document name.
 * @param tab - Providers the tab opened, which are not the read's.
 * @returns It.
 */
async function readerFor(name: string, tab: readonly FakeProvider[] = []): Promise<FakeProvider> {
  let found: FakeProvider | undefined;
  await vi.waitFor(() => {
    found = providerInstances.find((p) => p.config.name === name && !tab.includes(p));
    expect(found).toBeDefined();
  });
  return found!;
}

/**
 * Play the server syncing a read's document.
 * @param provider - The read's provider.
 * @param update - What the server holds.
 */
function serve(provider: FakeProvider, update: Uint8Array): void {
  Y.applyUpdate(provider.config.document as Y.Doc, update);
  provider.emit('synced', { state: true });
}

/**
 * Whether a read's provider, its Y.Doc and its socket were all destroyed.
 * @param provider - The read's provider.
 * @returns True when all three were.
 */
function torndown(provider: FakeProvider): boolean {
  const socket = provider.config.websocketProvider as FakeSocket;
  return (
    provider.destroy.mock.calls.length > 0 &&
    destroyedDocs.has(provider.config.document as object) &&
    socket.destroy.mock.calls.length > 0
  );
}

beforeEach(() => {
  _resetCollabSocketForTests();
  _resetForTests();
  editors.clear();
  wsInstances.length = 0;
  providerInstances.length = 0;
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('a Space that cannot be read over a connection', () => {
  it('is gone, with no name and no kind, when the project no longer lists it', async () => {
    const got = await read([{ id: 'missing' }]);

    expect(got).toEqual([{ id: 'missing', state: 'gone' }]);
    expect(wsInstances).toHaveLength(0);
    expect(providerInstances).toHaveLength(0);
  });

  it('is unreadable when its kind holds nothing the Agent can be given', async () => {
    const got = await read([{ id: 'x1' }]);

    expect(got).toEqual([{ id: 'x1', name: 'Set', kind: '3d', state: 'unreadable' }]);
    expect(wsInstances).toHaveLength(0);
    expect(providerInstances).toHaveLength(0);
  });
});

describe('a Timeline (inner#1451)', () => {
  it('keeps what an open Timeline shows of its web copies when resolving them again fails (implementation adversary round 2)', async () => {
    const result = '40000000-0000-4000-8000-0000000000dd';
    const copy = {
      id: '30000000-0000-4000-8000-0000000000dd', trackId: MAIN, kind: 'web-animation', startFrame: 0, sourceInFrame: 0, durationFrames: 48,
      rate: { num: 1, den: 1 }, gain: 1, mute: false, transform: { frameX: 0, frameY: 0, scaleX: 1, scaleY: 1, rotation: 0 },
      contentBinding: { baseSourceResultId: result, operationId: null },
    };
    const name = docName.timelineSpace(PID, timeline.id);
    holdSynced(name, Y.encodeStateAsUpdate(seededDoc(timelineOf([copy as never], [track(MAIN, 0)]))));
    getTimelineEditSession(getDoc(name), name).setWebResolution({
      sources: { [result]: { executionId: 'e1', spaceId: 'm1', origin: 'web_animation_space', kind: 'web_animation_create', request: 'Logo slides in', durationFrames: 48, fps: { num: 24, den: 1 }, viewport: { width: 1920, height: 1080 } } },
      executions: {},
    } as never);
    const refused = vi.spyOn(timelineApi, 'resolveWebSources').mockRejectedValue(new Error('web-sources down'));
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      const got = (await read([{ id: 't1' }]))[0] as { state: string; content?: string };

      expect(got.state).toBe('read');
      const clips = (JSON.parse(got.content ?? '{}') as { tracks: Array<{ clips: Array<Record<string, unknown>> }> }).tracks.flatMap((t) => t.clips);
      expect(clips).toEqual([expect.objectContaining({ id: copy.id, name: 'Logo slides in' })]);
      expect(clips[0]).not.toHaveProperty('status');
    } finally {
      refused.mockRestore();
      quiet.mockRestore();
      evictTimelineEditSession(name);
    }
  });

  it('says a placeholder another page is uploading is uploading, read over the read\'s own connection (implementation adversary round 1)', async () => {
    const placeholder = {
      id: '30000000-0000-4000-8000-0000000000bb', trackId: MAIN, kind: 'upload', startFrame: 0, sourceInFrame: 0, durationFrames: 48,
      rate: { num: 1, den: 1 }, gain: 1, mute: false, transform: { frameX: 0, frameY: 0, scaleX: 1, scaleY: 1, rotation: 0 },
      upload: { uploadId: '50000000-0000-4000-8000-0000000000bb', name: 'sea.mp4', kind: 'video', durationSeconds: 2 },
    };
    peerStates.set(7, { uploads: { [placeholder.upload.uploadId]: 'uploading' } });
    try {
      const pending = read([{ id: 't1' }]);
      const reader = await readerFor(docName.timelineSpace(PID, timeline.id));
      serve(reader, Y.encodeStateAsUpdate(seededDoc(timelineOf([placeholder as never], [track(MAIN, 0)]))));
      const got = (await pending)[0] as { content?: string };

      const clips = (JSON.parse(got.content ?? '{}') as { tracks: Array<{ clips: Array<Record<string, unknown>> }> }).tracks.flatMap((t) => t.clips);
      expect(clips).toEqual([expect.objectContaining({ id: placeholder.id, status: 'uploading' })]);
    } finally {
      peerStates.clear();
    }
  });

  it('reads a placeholder as unfinished when the connection it is read over hears no pages (audit)', async () => {
    const placeholder = {
      id: '30000000-0000-4000-8000-0000000000ee', trackId: MAIN, kind: 'upload', startFrame: 0, sourceInFrame: 0, durationFrames: 48,
      rate: { num: 1, den: 1 }, gain: 1, mute: false, transform: { frameX: 0, frameY: 0, scaleX: 1, scaleY: 1, rotation: 0 },
      upload: { uploadId: '50000000-0000-4000-8000-0000000000ee', name: 'sea.mp4', kind: 'video', durationSeconds: 2 },
    };
    const name = docName.timelineSpace(PID, timeline.id);
    const tab = holdSynced(name, Y.encodeStateAsUpdate(seededDoc(timelineOf([placeholder as never], [track(MAIN, 0)]))));
    (tab as unknown as { awareness: null }).awareness = null;

    const got = (await read([{ id: 't1' }]))[0] as { state: string; content?: string };

    expect(got.state).toBe('read');
    const clips = (JSON.parse(got.content ?? '{}') as { tracks: Array<{ clips: Array<Record<string, unknown>> }> }).tracks.flatMap((t) => t.clips);
    expect(clips).toEqual([expect.objectContaining({ id: placeholder.id, status: 'unfinished' })]);
  });

  it('reads the rest of a Timeline when its web copies cannot be resolved, each copy unavailable (implementation adversary round 1)', async () => {
    const copy = {
      id: '30000000-0000-4000-8000-0000000000aa', trackId: MAIN, kind: 'web-animation', startFrame: 0, sourceInFrame: 0, durationFrames: 48,
      rate: { num: 1, den: 1 }, gain: 1, mute: false, transform: { frameX: 0, frameY: 0, scaleX: 1, scaleY: 1, rotation: 0 },
      contentBinding: { baseSourceResultId: '40000000-0000-4000-8000-0000000000aa', operationId: null },
    };
    const refused = vi.spyOn(timelineApi, 'resolveWebSources').mockRejectedValue(new Error('web-sources down'));
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      const pending = read([{ id: 't1' }]);
      const reader = await readerFor(docName.timelineSpace(PID, timeline.id));
      serve(reader, Y.encodeStateAsUpdate(seededDoc(timelineOf([copy as never], [track(MAIN, 0)]))));
      const got = (await pending)[0] as { state: string; content?: string };

      expect(got.state).toBe('read');
      const clips = (JSON.parse(got.content ?? '{}') as { tracks: Array<{ clips: Array<Record<string, unknown>> }> }).tracks.flatMap((t) => t.clips);
      expect(clips).toEqual([expect.objectContaining({ id: copy.id, status: 'unavailable' })]);
    } finally {
      refused.mockRestore();
      quiet.mockRestore();
    }
  });

  it('is read like a canvas or a document, never answered as unreadable', async () => {
    const pending = read([{ id: 't1' }]);
    const reader = await readerFor(docName.timelineSpace(PID, timeline.id));
    serve(reader, Y.encodeStateAsUpdate(seededDoc(timelineOf([], [track(MAIN, 0)]))));

    const got = await pending;

    expect(got[0]).toMatchObject({ id: 't1', name: 'Edit', kind: 'timeline', state: 'read', timeline: { detail: 'full', clips_total: 0, clips_listed: 0 } });
    expect(spaceRequestAnswerSchema.safeParse({ toolCallId: 'call-1', spaces: got }).success).toBe(true);
  });

  it('answers the span of seconds it was asked for', async () => {
    const pending = read([{ id: 't1', seconds: { from: 10 } }]);
    const reader = await readerFor(docName.timelineSpace(PID, timeline.id));
    serve(reader, Y.encodeStateAsUpdate(seededDoc(timelineOf([], [track(MAIN, 0)]))));

    expect((await pending)[0]).toMatchObject({ id: 't1', state: 'read', part: { seconds: { from: 10 } } });
  });
});

describe('a Space this tab already holds synced', () => {
  // Whose key pays decides whether a draft is one, so a read takes the plan the page holds, without waiting (inner#2496).
  // The plan here runs on our gateway: with no plan the draft would be turned off.
  it('is read with the run settings the key plan the page holds gives', async () => {
    const seed = 'seed-draft';
    addNode(seed, 'src', { id: 'v1', type: 'video', position: { x: 0, y: 0 }, data: { name: 'Shot', createdAt: 1, createdBy: 'u1', locked: false, attachments: [] } });
    setNodeMode(seed, 'src', 'v1', 't2v', 'drafting', { drafting: { draft: true } });
    holdSynced(docName.canvasSpace(PID, canvas.id), Y.encodeStateAsUpdate(getDoc(docName.canvasSpace(seed, 'src'))));
    const drafting = {
      name: 'drafting', display_name: 'Drafting', modality: 'video', mode: ['t2v'], description: '', guide: '', tier: 'optional', generation_time: 10, takes_prompt: true,
      params: { draft: { description: '', default: false, values: [true, false], fill: 'panel' } },
      availability: { upstreams: [], exclusive: 'orime' },
    };
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    queryClient.setQueryData(modelCatalogQuery().queryKey, { ...CATALOG, video: [drafting] });
    queryClient.setQueryData(keyPlanKey(PID), { relaxedModeration: false, models: {} }, { updatedAt: 1 });
    const keyPlan = vi.spyOn(byokApi, 'keyPlan').mockReturnValue(new Promise(() => undefined));

    const got = await read([{ id: 'c1' }], { queryClient });
    expect(keyPlan).not.toHaveBeenCalled();
    const node = (JSON.parse((got[0] as { content: string }).content) as { nodes: unknown[] }).nodes[0];
    expect(node).toMatchObject({ current: { model: 'drafting' } });
    expect(node).not.toHaveProperty('current.forced');
  });

  it('is read as it stands, without opening a connection', async () => {
    holdSynced(docName.canvasSpace(PID, canvas.id), canvasUpdate(['a', 'b']));
    const socketsBefore = wsInstances.length;
    const providersBefore = providerInstances.length;

    const got = await read([{ id: 'c1' }]);

    expect(got[0]).toMatchObject({ id: 'c1', name: 'Cast', kind: 'canvas', state: 'read' });
    expect((JSON.parse((got[0] as { content: string }).content) as { nodes: Array<{ id: string }> }).nodes.map((n) => n.id).sort()).toEqual(['a', 'b']);
    expect(wsInstances).toHaveLength(socketsBefore);
    expect(providerInstances).toHaveLength(providersBefore);
  });

  it('reads a held document from what the tab holds, without opening a connection', async () => {
    const name = docName.documentSpace(PID, doc.id);
    const seed = await documentSeed('One\n\nTwo');
    holdSynced(name, seed.update);
    editors.set(name, { editor: seed.editor, undoManager: { doc: getDoc(name) } });
    const providersBefore = providerInstances.length;

    const got = await read([{ id: 'd1' }]);

    expect(got).toEqual([
      {
        id: 'd1',
        name: 'Storyboard',
        kind: 'document',
        state: 'read',
        content: '<!-- b:1 -->\nOne\n\n<!-- b:2 -->\nTwo',
        total_chars: 34,
        blocks_total: 2,
        blocks: [
          { id: expect.any(String), type: 'paragraph', text: 'One', lossy: false, partial: false },
          { id: expect.any(String), type: 'paragraph', text: 'Two', lossy: false, partial: false },
        ],
      },
    ]);
    expect(providerInstances).toHaveLength(providersBefore);
  });

  it('reads the document itself when the editor left open is of one since replaced', async () => {
    const name = docName.documentSpace(PID, doc.id);
    holdSynced(name, (await documentSeed('Now')).update);
    editors.set(name, { editor: (await documentSeed('Before')).editor, undoManager: { doc: new Y.Doc() } });
    expect(await read([{ id: 'd1' }])).toMatchObject([{ content: expect.stringContaining('Now') }]);
  });
});

describe('a Space this tab does not hold', () => {
  it('is read over a socket of its own, built from the same address as the shared one', async () => {
    const pending = read([{ id: 'c1' }], { url: 'wss://collab.example/ws' });
    const reader = await readerFor(docName.canvasSpace(PID, canvas.id));
    const socket = reader.config.websocketProvider as FakeSocket;

    expect(wsInstances).toContain(socket);
    expect(socket.config.url).toBe('wss://collab.example/ws?size_ack=1');
    expect(socket.config.WebSocketPolyfill).toBe(ChunkingWebSocket);

    serve(reader, canvasUpdate(['a']));
    await pending;
  });

  it('builds a same-origin path into the address the shared socket dials', async () => {
    const pending = read([{ id: 'c1' }], { url: '/ws' });
    const reader = await readerFor(docName.canvasSpace(PID, canvas.id));
    const readSocket = reader.config.websocketProvider as FakeSocket;
    serve(reader, canvasUpdate(['a']));
    await pending;

    const tab = acquireDocProvider('project-p1/meta', getDoc('project-p1/meta'), '/ws') as unknown as FakeProvider;
    const sharedSocket = tab.config.websocketProvider as FakeSocket;

    expect(sharedSocket).not.toBe(readSocket);
    expect(readSocket.config.url).toBe(sharedSocket.config.url);
    expect(readSocket.config.url).toBe(`ws://${window.location.host}/ws?size_ack=1`);
  });

  it('connects read-only, attaches its provider, and stays out of the tab registry and document cache', async () => {
    const name = docName.canvasSpace(PID, canvas.id);
    const pending = read([{ id: 'c1' }]);
    const reader = await readerFor(name);
    expect(typeof READ_ONLY_COLLAB_TOKEN).toBe('string');
    expect(reader.config.token).toBe(READ_ONLY_COLLAB_TOKEN);
    expect(reader.attach).toHaveBeenCalled();
    expect(reader.config.document).toBeInstanceOf(Y.Doc);
    expect(readDocProvider(name)).toBeNull();
    expect(hasDoc(name)).toBe(false);

    serve(reader, canvasUpdate(['a']));
    await pending;
  });

  it('is read once synced, and its provider, Y.Doc and socket are destroyed', async () => {
    const requested = [{ id: 'c1' }];
    const pending = read(requested);
    const reader = await readerFor(docName.canvasSpace(PID, canvas.id));
    serve(reader, canvasUpdate(['a', 'b']));

    const got = await pending;

    expect(got[0]).toMatchObject({ id: 'c1', name: 'Cast', kind: 'canvas', state: 'read', detail: { slim: false } });
    expect(got[0]).not.toHaveProperty('nodes_missing');
    expect(got[0]).not.toHaveProperty('blocks_total');
    expect(torndown(reader)).toBe(true);
    expectAnswerFor(requested, got);
  });

  it('reads a closed document from its stored blocks', async () => {
    const pending = read([{ id: 'd1' }]);
    const reader = await readerFor(docName.documentSpace(PID, doc.id));
    serve(reader, (await documentSeed('# Scene 1\n\nThe hero walks.')).update);

    const got = await pending;

    expect(got).toEqual([
      {
        id: 'd1',
        name: 'Storyboard',
        kind: 'document',
        state: 'read',
        content: '<!-- b:1 -->\n# Scene 1\n\n<!-- b:2 -->\nThe hero walks.',
        total_chars: '<!-- b:1 -->\n# Scene 1\n\n<!-- b:2 -->\nThe hero walks.'.length,
        blocks_total: 2,
        blocks: [
          { id: expect.any(String), type: 'heading', text: 'Scene 1', lossy: false, partial: false },
          { id: expect.any(String), type: 'paragraph', text: 'The hero walks.', lossy: false, partial: false },
        ],
      },
    ]);
    expect(torndown(reader)).toBe(true);
  });

  it('opens one socket for the whole request, one provider and Y.Doc per Space', async () => {
    const pending = read([{ id: 'd1' }, { id: 'd2' }]);
    const first = await readerFor(docName.documentSpace(PID, doc.id));
    serve(first, (await documentSeed('One')).update);
    const second = await readerFor(docName.documentSpace(PID, doc2.id));
    serve(second, (await documentSeed('Two')).update);

    const got = await pending;

    expect(got.map((s) => [s.id, s.state])).toEqual([['d1', 'read'], ['d2', 'read']]);
    expect(first.config.websocketProvider).toBe(second.config.websocketProvider);
    expect(wsInstances).toHaveLength(1);
    expect(first.config.document).not.toBe(second.config.document);
    expect(torndown(first) && torndown(second)).toBe(true);
  });

  it('is gone, named and kinded, when the server refuses the connection', async () => {
    const pending = read([{ id: 'c1' }]);
    const reader = await readerFor(docName.canvasSpace(PID, canvas.id));
    reader.emit('authenticationFailed', { reason: 'Forbidden' });

    expect(await pending).toEqual([{ id: 'c1', name: 'Cast', kind: 'canvas', state: 'gone' }]);
    expect(torndown(reader)).toBe(true);
  });

  it('times out when it never syncs within the read timeout', async () => {
    const pending = read([{ id: 'c1' }], { limits: { spaceReadMaxChars: 100_000, spaceReadTimeoutMs: 30 } });
    const reader = await readerFor(docName.canvasSpace(PID, canvas.id));

    expect(await pending).toEqual([{ id: 'c1', name: 'Cast', kind: 'canvas', state: 'timed_out' }]);
    expect(torndown(reader)).toBe(true);
  });

  it('failed when it synced but could not be packed', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    vi.spyOn(client, 'fetchQuery').mockRejectedValue(new Error('catalog down'));
    vi.spyOn(client, 'ensureQueryData').mockRejectedValue(new Error('catalog down'));
    const pending = read([{ id: 'c1' }], { queryClient: client });
    const reader = await readerFor(docName.canvasSpace(PID, canvas.id));
    serve(reader, canvasUpdate(['a']));

    expect(await pending).toEqual([{ id: 'c1', name: 'Cast', kind: 'canvas', state: 'failed' }]);
    expect(torndown(reader)).toBe(true);
  });

  it('is packed once, when the request knows how much of its length is left for it', async () => {
    packs.count = 0;
    const pending = read([{ id: 'c1' }]);
    serve(await readerFor(docName.canvasSpace(PID, canvas.id)), canvasUpdate(['a']));

    expect((await pending)[0]).toMatchObject({ id: 'c1', state: 'read' });
    expect(packs.count).toBe(1);
  });

  it('failed when packing it threw, said as failed and written down', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    packs.failNext = new Error('packing broke');
    const pending = read([{ id: 'c1' }]);
    serve(await readerFor(docName.canvasSpace(PID, canvas.id)), canvasUpdate(['a']));

    expect(await pending).toEqual([{ id: 'c1', name: 'Cast', kind: 'canvas', state: 'failed' }]);
    expect(logged.mock.calls.some(([what]) => String(what).includes('could not be packed'))).toBe(true);
  });

  it('ignores a sync that arrives after it timed out', async () => {
    const pending = read([{ id: 'c1' }], { limits: { spaceReadMaxChars: 100_000, spaceReadTimeoutMs: 30 } });
    const reader = await readerFor(docName.canvasSpace(PID, canvas.id));
    const got = await pending;

    serve(reader, canvasUpdate(['a']));

    expect(got).toEqual([{ id: 'c1', name: 'Cast', kind: 'canvas', state: 'timed_out' }]);
  });

  it('destroys its provider, Y.Doc and socket when the read is voided', async () => {
    const stop = new AbortController();
    const pending = read([{ id: 'c1' }], { signal: stop.signal });
    const reader = await readerFor(docName.canvasSpace(PID, canvas.id));

    stop.abort();
    await pending.catch(() => undefined);

    expect(torndown(reader)).toBe(true);
  });

  it('leaves a tab that opens the same Space mid-read untouched', async () => {
    const name = docName.canvasSpace(PID, canvas.id);
    const pending = read([{ id: 'c1' }]);
    const reader = await readerFor(name);
    const tab = acquireDocProvider(name, getDoc(name), URL_PATH) as unknown as FakeProvider;
    const sharedSocket = tab.config.websocketProvider as FakeSocket;

    serve(reader, canvasUpdate(['a']));
    const got = await pending;

    expect(got[0]).toMatchObject({ state: 'read' });
    expect(sharedSocket).not.toBe(reader.config.websocketProvider);
    expect(reader.config.document).not.toBe(getDoc(name));
    expect(tab.destroy).not.toHaveBeenCalled();
    expect(sharedSocket.destroy).not.toHaveBeenCalled();
    expect(readDocProvider(name)).toBe(tab);
    expect(destroyedDocs.has(getDoc(name))).toBe(false);
  });

  it('gives every requested Space its own ending, in the order asked', async () => {
    const pending = read([{ id: 'missing' }, { id: 'x1' }, { id: 'c1' }]);
    const reader = await readerFor(docName.canvasSpace(PID, canvas.id));
    serve(reader, canvasUpdate(['a']));

    const got = await pending;

    expect(got.map((s) => [s.id, s.state])).toEqual([['missing', 'gone'], ['x1', 'unreadable'], ['c1', 'read']]);
  });
});

describe('a part of a document', () => {
  /**
   * Read a closed document holding these paragraphs, asking for some blocks.
   * @param blocks - The range asked for.
   * @param markdown - What it holds.
   * @param trailingEmpty - Whether it ends in an empty block.
   * @returns What was read for it.
   */
  const readRange = async (
    blocks: { from: number; to?: number },
    markdown = 'One\n\nTwo\n\nThree\n\nFour',
    trailingEmpty = false,
  ): Promise<Got[number] & { content?: string; blocks_total?: number; total_chars?: number }> => {
    const requested = [{ id: 'd1', blocks }];
    const pending = read(requested);
    const reader = await readerFor(docName.documentSpace(PID, doc.id));
    serve(reader, (await documentSeed(markdown, trailingEmpty)).update);
    const got = await pending;
    expectAnswerFor(requested, got);
    return got[0] as Got[number] & { content?: string; blocks_total?: number; total_chars?: number };
  };

  it('keeps the blocks their original numbers and says how many the document has', async () => {
    const got = await readRange({ from: 2, to: 3 });

    expect(got).toMatchObject({ id: 'd1', state: 'read', content: '<!-- b:2 -->\nTwo\n\n<!-- b:3 -->\nThree', blocks_total: 4 });
    expect(got.total_chars).toBe(got.content?.length);
  });

  it('reads from a block to the end when no end is given', async () => {
    const got = await readRange({ from: 3 });

    expect(got).toMatchObject({ content: '<!-- b:3 -->\nThree\n\n<!-- b:4 -->\nFour', blocks_total: 4 });
  });

  it('gives what there is when the range runs past the end', async () => {
    const got = await readRange({ from: 3, to: 10 });

    expect(got).toMatchObject({ content: '<!-- b:3 -->\nThree\n\n<!-- b:4 -->\nFour', blocks_total: 4 });
  });

  it('is empty, with the real block count, when the range lies wholly past the end', async () => {
    const got = await readRange({ from: 10, to: 12 });

    expect(got).toMatchObject({ state: 'read', content: '', total_chars: 0, blocks_total: 4 });
  });

  it('counts the blocks the way the markers number them when the document ends in an empty block', async () => {
    const got = await readRange({ from: 1 }, 'One\n\nTwo\n\nThree', true);
    const markers = [...(got.content ?? '').matchAll(/<!-- b:(\d+) -->/g)].map((m) => Number(m[1]));

    expect(Math.max(...markers)).toBe(3);
    expect(got.blocks_total).toBe(3);
  });

  it('cuts what one request reads to its length, each Space cut short saying how long it was (inner#2258)', async () => {
    const pending = read([{ id: 'd1' }, { id: 'd2' }], { limits: { spaceReadMaxChars: 20, spaceReadTimeoutMs: 5_000 } });
    const first = await readerFor(docName.documentSpace(PID, doc.id));
    serve(first, (await documentSeed('First paragraph here\n\nSecond paragraph here')).update);
    const second = await readerFor(docName.documentSpace(PID, doc2.id));
    serve(second, (await documentSeed('Another long paragraph\n\nAnd one more')).update);

    const got = (await pending) as Array<{ content: string; total_chars: number }>;

    expect(got.reduce((sum, space) => sum + space.content.length, 0)).toBeLessThanOrEqual(20);
    for (const space of got) expect(space.total_chars).toBeGreaterThan(space.content.length);
  });
});

describe('some nodes of a canvas', () => {
  /**
   * Read a closed canvas holding nodes a, b and c, asking for some of them.
   * @param nodeIds - The nodes asked for.
   * @returns What was read for it.
   */
  const readNodes = async (nodeIds: string[]): Promise<{ content: string; nodes_missing?: number; detail?: unknown; state: string }> => {
    const requested = [{ id: 'c1', node_ids: nodeIds }];
    const pending = read(requested);
    const reader = await readerFor(docName.canvasSpace(PID, canvas.id));
    serve(reader, canvasUpdate(['a', 'b', 'c']));
    const got = await pending;
    expectAnswerFor(requested, got);
    return got[0] as { content: string; nodes_missing?: number; detail?: unknown; state: string };
  };

  it('packs only the nodes asked for and counts the ones no longer there', async () => {
    const got = await readNodes(['a', 'c', 'gone-node']);
    const ids = (JSON.parse(got.content) as { nodes: Array<{ id: string }> }).nodes.map((n) => n.id).sort();

    expect(got.state).toBe('read');
    expect(ids).toEqual(['a', 'c']);
    expect(got.nodes_missing).toBe(1);
    expect(got.detail).toBeDefined();
  });

  it('is empty, every one missing, when none of the nodes asked for is there', async () => {
    const got = await readNodes(['x', 'y']);

    expect(got).toMatchObject({ state: 'read', content: '', nodes_missing: 2 });
  });

  it('says none is missing when every node asked for is there', async () => {
    const got = await readNodes(['b']);

    expect(got.nodes_missing).toBe(0);
  });
});

describe('a read the Agent made on its own (inner#2258)', () => {
  it('carries a read document\'s blocks beside its content, for a proposal to be checked against', async () => {
    const name = docName.documentSpace(PID, doc.id);
    const seed = await documentSeed('One\n\nTwo');
    holdSynced(name, seed.update);
    editors.set(name, { editor: seed.editor, undoManager: { doc: getDoc(name) } });

    const got = await read([{ id: 'd1' }]);

    expect((got[0] as { blocks?: unknown }).blocks).toEqual([
      { id: expect.any(String), type: 'paragraph', text: 'One', lossy: false, partial: false },
      { id: expect.any(String), type: 'paragraph', text: 'Two', lossy: false, partial: false },
    ]);
    expectAnswerFor([{ id: 'd1' }], got);
  });

  it('says how many blocks a whole document has, also when the read cut it short', async () => {
    const pending = read([{ id: 'd1' }], { limits: { spaceReadMaxChars: 20, spaceReadTimeoutMs: 5_000 } });
    serve(await readerFor(docName.documentSpace(PID, doc.id)), (await documentSeed('One\n\nTwo\n\nThree\n\nFour')).update);

    const got = (await pending) as Array<{ blocks?: unknown[]; blocks_total?: number }>;

    expect(got[0]!.blocks!.length).toBeLessThan(4);
    expect(got[0]!.blocks_total).toBe(4);
  });

  it('carries only the blocks of the range it read', async () => {
    const requested = [{ id: 'd1', blocks: { from: 2, to: 3 } }];
    const pending = read(requested);
    serve(await readerFor(docName.documentSpace(PID, doc.id)), (await documentSeed('One\n\nTwo\n\nThree\n\nFour')).update);

    const got = await pending;

    expect(((got[0] as { blocks?: Array<{ text: string }> }).blocks ?? []).map((b) => b.text)).toEqual(['Two', 'Three']);
  });

  it('holds everything one call read to one total, not each Space to it alone', async () => {
    const pending = read([{ id: 'd1' }, { id: 'd2' }], { limits: { spaceReadMaxChars: 30, spaceReadTimeoutMs: 5_000 } });
    serve(await readerFor(docName.documentSpace(PID, doc.id)), (await documentSeed('First paragraph here\n\nSecond paragraph here')).update);
    serve(await readerFor(docName.documentSpace(PID, doc2.id)), (await documentSeed('Another long paragraph\n\nAnd one more')).update);

    const got = (await pending) as Array<{ content: string }>;
    const total = got.reduce((sum, space) => sum + space.content.length, 0);

    expect(total).toBeGreaterThan(0);
    expect(total).toBeLessThanOrEqual(30);
  });

  it('sends a canvas packed after a document filled the length as empty, saying how long it was', async () => {
    const limits = { spaceReadMaxChars: 30, spaceReadTimeoutMs: 5_000 };
    const pending = read([{ id: 'd1' }, { id: 'c1' }], { limits });
    serve(await readerFor(docName.documentSpace(PID, doc.id)), (await documentSeed('First paragraph here\n\nSecond paragraph here')).update);
    serve(await readerFor(docName.canvasSpace(PID, canvas.id)), canvasUpdate(['a', 'b']));

    const got = (await pending) as Array<{ content: string; total_chars: number; blocks?: Array<{ text: string }> }>;
    // Counted the way the server holds a read to the length.
    const total = got.reduce((sum, space) => sum + Math.max(space.content.length, (space.blocks ?? []).reduce((n, b) => n + b.text.length, 0)), 0);

    expect(total).toBeLessThanOrEqual(30);
    expect(got[1]).toMatchObject({ state: 'read', content: '' });
    expect(got[1]!.total_chars).toBeGreaterThan(0);
  });
});

const { addEdge } = await import('@web/data/yjs/canvas-space');

describe('the read record a read canvas carries (inner#2039 design 5.1)', () => {
  /** A node of the read record, as the answer carries it. */
  type ReadNode = { id: string; partial?: boolean; cut?: string[]; text?: string } & Record<string, unknown>;

  /**
   * The state a canvas of text nodes with words, wired in order, encodes to.
   * @param bodies - Each node's id and words, earliest made first.
   * @returns The update.
   */
  function wordsUpdate(bodies: ReadonlyArray<readonly [string, string]>): Uint8Array {
    const seed = `seed-${Math.random().toString(36).slice(2)}`;
    bodies.forEach(([id, words], i) => {
      addNode(seed, 'src', {
        id,
        type: 'text',
        position: { x: 0, y: 0 },
        data: { name: `Node ${id}`, content: words, createdAt: i + 1, createdBy: 'u1', locked: false, attachments: [] },
      });
    });
    for (let i = 1; i < bodies.length; i += 1) {
      const source = bodies[i - 1]![0];
      const target = bodies[i]![0];
      addEdge(seed, 'src', { id: `${source}->${target}`, source, target });
    }
    return Y.encodeStateAsUpdate(getDoc(docName.canvasSpace(seed, 'src')));
  }

  /**
   * The read record of the one Space read, its nodes in id order.
   * @param got - What was read.
   * @returns The record.
   */
  function recordOf(got: Got): { spaceId: string; spaceName: string; nodes: ReadNode[]; edges: unknown[] } {
    const record = (got[0] as { canvas?: { spaceId: string; spaceName: string; nodes: ReadNode[]; edges: unknown[] } }).canvas;
    if (record === undefined) throw new Error('the read canvas carries no read record');
    return { ...record, nodes: [...record.nodes].sort((x, y) => (x.id < y.id ? -1 : 1)) };
  }

  it('carries each node\'s fields and the links between them beside the content the model reads', async () => {
    holdSynced(docName.canvasSpace(PID, canvas.id), wordsUpdate([['a', 'Alpha words'], ['b', 'Beta words']]));

    const got = await read([{ id: 'c1' }]);

    expect(recordOf(got)).toEqual({
      spaceId: 'c1',
      spaceName: 'Cast',
      nodes: [
        { id: 'a', type: 'text', name: 'Node a', locked: false, text: 'Alpha words', partial: false, cut: [] },
        { id: 'b', type: 'text', name: 'Node b', locked: false, text: 'Beta words', partial: false, cut: [] },
      ],
      edges: [{ source: 'a', target: 'b' }],
    });
    expect(spaceRequestAnswerSchema.safeParse({ toolCallId: 'call-1', spaces: got }).success).toBe(true);
  });

  it('carries only the nodes a part was read for, and no link to a node it did not read', async () => {
    holdSynced(docName.canvasSpace(PID, canvas.id), wordsUpdate([['a', 'Alpha words'], ['b', 'Beta words']]));

    const got = await read([{ id: 'c1', node_ids: ['a'] }]);

    expect(recordOf(got).nodes.map((n) => n.id)).toEqual(['a']);
    expect(recordOf(got).edges).toEqual([]);
  });

  it('carries no read record for a canvas it could not read', async () => {
    const pending = read([{ id: 'c1' }], { limits: { spaceReadMaxChars: 100_000, spaceReadTimeoutMs: 5_000 } });
    const reader = await readerFor(docName.canvasSpace(PID, canvas.id));
    reader.emit('authenticationFailed', { reason: 'Forbidden' });

    const got = await pending;

    expect(got[0]).toMatchObject({ state: 'gone' });
    expect(got[0]).not.toHaveProperty('canvas');
  });

  it('marks a node fitted to its name as partial and a node whose words were cut with the field cut, keeping both values whole', async () => {
    const alpha = `Alpha ${'a'.repeat(400)}`;
    const beta = `Beta ${'b'.repeat(400)}`;
    holdSynced(docName.canvasSpace(PID, canvas.id), wordsUpdate([['a', alpha], ['b', beta]]));
    // The length at which the earlier node goes by name only and the later one
    // keeps a cut text, found with the packing the read itself uses.
    const { readCanvas, fitCanvasContent } = await import('@web/pages/project/chat/space-context');
    const fitted = readCanvas(getDoc(docName.canvasSpace(PID, canvas.id)), canvas.id, CATALOG, () => null);
    let max = 0;
    for (let at = 1_500; at > 40; at -= 1) {
      const { detail } = fitCanvasContent(fitted, at, { id: canvas.id, name: canvas.name });
      if (detail.names_only === 1 && detail.texts_cut === 1) {
        max = at;
        break;
      }
    }
    expect(max).toBeGreaterThan(0);

    const got = await read([{ id: 'c1' }], { queryClient: warmClient(), limits: { spaceReadMaxChars: max, spaceReadTimeoutMs: 5_000 } });

    const sent = JSON.parse((got[0] as { content: string }).content) as { nodes: Array<Record<string, unknown>> };
    expect(Object.keys(sent.nodes.find((n) => n.id === 'a') ?? {}).sort()).toEqual(['id', 'name', 'type']);
    const [a, b] = recordOf(got).nodes;
    expect(a).toMatchObject({ id: 'a', partial: true, cut: [], text: alpha });
    expect(b).toMatchObject({ id: 'b', partial: false, cut: ['text'], text: beta });
  });

  it('marks nothing when the whole canvas fits', async () => {
    holdSynced(docName.canvasSpace(PID, canvas.id), wordsUpdate([['a', 'Alpha words'], ['b', 'Beta words']]));

    const got = await read([{ id: 'c1' }]);

    expect(recordOf(got).nodes.map((node) => [node.partial, node.cut])).toEqual([[false, []], [false, []]]);
  });
});
