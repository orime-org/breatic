// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Writing “My Agent “X” has finished” (inner#2413 design 3.4 steps 4 and 5, 3.8, 1.5).
 *
 * For each assignment the check found finished, the page writes the user's reply on the annotation through the
 * annotation send queue, marked `assignment: { messageId, kind: 'finished' }` under a fresh request id. The assigner
 * may be anywhere by then, so a Space document that is not open is connected for the write (`acquireDocProvider`) and
 * let go once it is over (`releaseDocProvider`), as `place-on-canvas.ts` does. A thread that is resolved by then is
 * skipped; a locked or deleted sticky or node is skipped too; neither says anything. One page writes one assignment's
 * reply once, however often the check finds it.
 *
 * Exported name: `writeFinishedReply({ projectId, conversationId, knownAs, messageId, chip })` in
 * `@web/features/annotation-assign/finished-reply`, resolving once the reply landed, failed or was skipped; the Agent
 * is named as the page holds it at that moment, or by `knownAs` (its title when the history was read) once the
 * project was left. Locale key assumed: `annotation.assign.finishedReply` (ICU `{name}`).
 *
 * The collab connection is faked at `@web/data/yjs/collab-socket`: the provider answers each annotation request the
 * way collab does for the document as seeded here (a locked sticky is refused CONFLICT, a missing one NOT_FOUND).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import { renderHook } from '@testing-library/react';

type Listener = (data: { payload: string }) => void;
type Verdict = { ok: true; result?: unknown } | { ok: false; error: { code: string; message: string } };

const h = vi.hoisted(() => ({
  open: new Set<string>(),
  acquired: [] as Array<{ name: string; doc: unknown }>,
  released: [] as Array<{ name: string; doc: unknown }>,
  sent: [] as Array<{ name: string; request: { id: string; type: string; payload: Record<string, unknown> } }>,
  listeners: new Map<string, Set<(data: { payload: string }) => void>>(),
  /** When set, answers wait here until a case lets them go. */
  hold: false,
  held: [] as Array<() => void>,
  judge: (_name: string, _request: { type: string; payload: Record<string, unknown> }): Verdict => ({ ok: true }),
  /** What is known of every connection; a case that starts before the first sync changes it. */
  facts: { hasEverSynced: true, authFailure: null as string | null, sessionEnded: false },
  synced: new Set<() => void>(),
  changed: new Set<() => void>(),
  notices: vi.fn(),
}));
vi.mock('@web/data/api/annotation-notices', () => ({ annotationNoticesApi: { send: h.notices } }));

vi.mock('@web/data/yjs/collab-socket', async (importOriginal) => {
  /**
   * The fake provider of one document.
   * @param name - The document.
   * @returns The provider.
   */
  const provider = (name: string): unknown => ({
    synced: true,
    isSynced: true,
    on: (event: string, cb: Listener) => {
      if (event === 'synced') h.synced.add(cb as unknown as () => void);
      if (event !== 'stateless') return;
      const set = h.listeners.get(name) ?? new Set<Listener>();
      set.add(cb);
      h.listeners.set(name, set);
    },
    off: (event: string, cb: Listener) => {
      if (event === 'synced') h.synced.delete(cb as unknown as () => void);
      if (event === 'stateless') h.listeners.get(name)?.delete(cb);
    },
    sendStateless: (json: string) => {
      const request = JSON.parse(json) as { id: string; type: string; payload: Record<string, unknown> };
      h.sent.push({ name, request });
      const verdict = h.judge(name, request);
      const reply = (): void => {
        for (const cb of [...(h.listeners.get(name) ?? [])]) cb({ payload: JSON.stringify({ id: request.id, ...verdict }) });
      };
      if (h.hold) h.held.push(reply);
      else setTimeout(reply, 0);
    },
  });
  return {
    ...(await importOriginal<typeof import('@web/data/yjs/collab-socket')>()),
    readDocProvider: (name: string) => (h.open.has(name) ? provider(name) : null),
    acquireDocProvider: (name: string, doc: unknown) => {
      h.acquired.push({ name, doc });
      h.open.add(name);
      return provider(name);
    },
    releaseDocProvider: (name: string, doc: unknown) => {
      h.released.push({ name, doc });
      h.open.delete(name);
    },
    readDocFacts: () => ({ ...h.facts }),
    subscribeDocProvider: (_name: string, cb: () => void) => {
      h.changed.add(cb);
      return () => void h.changed.delete(cb);
    },
    hasDocUnsyncedEdits: () => 'confirmed',
    subscribeProjectSync: () => () => undefined,
  };
});

import {
  CANVAS_NODES_KEY,
  MEDIA_ANNOTATION_THREADS_KEY,
  bodyFromMentionText,
  canvasSpaceDocName,
  documentCommentThreads,
  documentSpaceDocName,
  setLocale,
  t,
  type ChatAttachedChip,
} from '@breatic/shared';
import { docName, getDoc, _resetForTests } from '@web/data/yjs/manager';
import { toast } from '@web/lib/toast';
import { annotationSendGroup, resetAnnotationSendQueueForTests, retryAnnotation, stickyReplies, useQueuedAnnotations, type QueuedAnnotation } from '@web/stores/annotation-send-queue';
import { useConversationRuntime } from '@web/stores/conversation-runtime';
import { writeFinishedReply } from '@web/features/annotation-assign/finished-reply';

const PROJECT = '11111111-1111-4111-8111-111111111111';
const CANVAS_SPACE = '22222222-2222-4222-8222-222222222201';
const DOC_SPACE = '22222222-2222-4222-8222-222222222202';
const CANVAS = canvasSpaceDocName(PROJECT, CANVAS_SPACE);
const DOCUMENT = documentSpaceDocName(PROJECT, DOC_SPACE);
const AGENT = 'c1';
const ANN = '33333333-3333-4333-8333-333333333333';

/**
 * An assignment's chip.
 * @param spaceId - Its Space.
 * @param target - Where the annotation is.
 * @returns The chip.
 */
function chipFor(spaceId: string, target: Record<string, unknown>): ChatAttachedChip {
  return {
    id: `annotation-${String(target.threadId ?? target.nodeId)}`,
    type: 'annotation',
    name: 'make it warmer',
    data_snapshot: { spaceId, spaceName: 'Board', target, assigned: true, comments: [] },
  } as unknown as ChatAttachedChip;
}

const STICKY = chipFor(CANVAS_SPACE, { surface: 'canvas-sticky', nodeId: 'n1' });
const LOCKED_STICKY = chipFor(CANVAS_SPACE, { surface: 'canvas-sticky', nodeId: 'n-locked' });
const GONE_STICKY = chipFor(CANVAS_SPACE, { surface: 'canvas-sticky', nodeId: 'n-gone' });
const MEDIA = chipFor(CANVAS_SPACE, { surface: 'canvas-media', nodeId: 'n2', threadId: 't-media' });
const LOCKED_MEDIA = chipFor(CANVAS_SPACE, { surface: 'canvas-media', nodeId: 'n3', threadId: 't-locked-media' });
const DOC = chipFor(DOC_SPACE, { surface: 'document', threadId: 't-doc' });
const RESOLVED_DOC = chipFor(DOC_SPACE, { surface: 'document', threadId: 't-resolved' });
const RESOLVED_MEDIA = chipFor(CANVAS_SPACE, { surface: 'canvas-media', nodeId: 'n2', threadId: 't-resolved-media' });

/**
 * One thread, in the shape the thread stores read.
 * @param threads - The thread map.
 * @param id - Its id.
 * @param resolved - Whether it is resolved.
 */
function seedThread(threads: Y.Map<unknown>, id: string, resolved: boolean): void {
  const thread = new Y.Map<unknown>();
  threads.set(id, thread);
  thread.set('id', id);
  thread.set('createdAt', 1000);
  thread.set('updatedAt', 1000);
  const comments = new Y.Array<Y.Map<unknown>>();
  thread.set('comments', comments);
  const c = new Y.Map<unknown>();
  comments.push([c]);
  c.set('id', `${id}-c1`);
  c.set('userId', ANN);
  c.set('createdAt', 1000);
  c.set('updatedAt', 1000);
  c.set('body', bodyFromMentionText('make it warmer'));
  thread.set('resolved', resolved);
  thread.set('metadata', { mediaAnchor: { media: 'https://a/i.png', time: null, frame: null, pin: null, marks: [] } });
}

/**
 * One canvas node holding a data map.
 * @param nodes - The nodes map.
 * @param id - Its id.
 * @param type - Its type.
 * @param locked - Whether it is locked.
 * @returns Its data map.
 */
function seedNode(nodes: Y.Map<Y.Map<unknown>>, id: string, type: string, locked: boolean): Y.Map<unknown> {
  const node = new Y.Map<unknown>();
  nodes.set(id, node);
  node.set('id', id);
  node.set('type', type);
  node.set('position', { x: 0, y: 0 });
  const data = new Y.Map<unknown>();
  node.set('data', data);
  data.set('locked', locked);
  data.set('createdBy', ANN);
  data.set('content', type === 'annotation' ? 'make it warmer' : 'https://a/i.png');
  if (type === 'annotation') data.set('replies', new Y.Array());
  return data;
}

/** Seed both Space documents as the page would hold them once synced. */
function seed(): void {
  const nodes = getDoc(CANVAS).getMap<Y.Map<unknown>>(CANVAS_NODES_KEY);
  seedNode(nodes, 'n1', 'annotation', false);
  seedNode(nodes, 'n-locked', 'annotation', true);
  for (const [id, locked, threadIds] of [['n2', false, [['t-media', false], ['t-resolved-media', true]]], ['n3', true, [['t-locked-media', false]]]] as const) {
    const data = seedNode(nodes, id, 'image', locked);
    const threads = new Y.Map<unknown>();
    data.set(MEDIA_ANNOTATION_THREADS_KEY, threads);
    for (const [threadId, resolved] of threadIds) seedThread(threads, threadId, resolved);
  }
  const threads = documentCommentThreads(getDoc(DOCUMENT));
  seedThread(threads, 't-doc', false);
  seedThread(threads, 't-resolved', true);
}

/**
 * Answer a request the way collab does for the seeded documents.
 * @param name - The document.
 * @param request - The request.
 * @param request.type - Its type.
 * @param request.payload - Its payload.
 * @returns The verdict.
 */
function collabJudge(name: string, request: { type: string; payload: Record<string, unknown> }): Verdict {
  if (name !== CANVAS) return { ok: true };
  const nodeId = String(request.payload.nodeId ?? (request.payload.target as { nodeId?: string } | undefined)?.nodeId);
  const data = getDoc(CANVAS).getMap<Y.Map<unknown>>(CANVAS_NODES_KEY).get(nodeId)?.get('data') as Y.Map<unknown> | undefined;
  if (data === undefined) return { ok: false, error: { code: 'NOT_FOUND', message: 'No such sticky' } };
  if (data.get('locked') === true) return { ok: false, error: { code: 'CONFLICT', message: 'The node is locked' } };
  return { ok: true };
}

/**
 * Name the Agent.
 * @param title - Its name, or null.
 */
function nameAgent(title: string | null): void {
  useConversationRuntime.setState((s) => ({
    conversations: { ...s.conversations, [AGENT]: { ...(s.conversations[AGENT] ?? {}), projectId: PROJECT, title } },
    listByProject: { ...s.listByProject, [PROJECT]: [{ id: AGENT, title } as never] },
  }));
}

/**
 * Write one assignment's finished reply.
 * @param messageId - The assignment's message.
 * @param chip - Its annotation.
 * @returns When it is over.
 */
function finish(messageId: string, chip: ChatAttachedChip): Promise<unknown> {
  return writeFinishedReply({ projectId: PROJECT, conversationId: AGENT, knownAs: 'Scout as read', messageId, chip });
}

/** Messages are fresh per case, since one page remembers what it wrote. */
let n = 0;
const fresh = (): string => `m-${String((n += 1))}`;

let warn: ReturnType<typeof vi.spyOn>;
let fail: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  h.open.clear();
  h.acquired.length = 0;
  h.released.length = 0;
  h.sent.length = 0;
  h.listeners.clear();
  h.hold = false;
  h.held.length = 0;
  h.judge = collabJudge;
  h.facts = { hasEverSynced: true, authFailure: null, sessionEnded: false };
  h.synced.clear();
  h.changed.clear();
  h.notices.mockReset().mockResolvedValue(undefined);
  seed();
  nameAgent('Scout');
  warn = vi.spyOn(toast, 'warning');
  fail = vi.spyOn(toast, 'error');
});

afterEach(() => {
  resetAnnotationSendQueueForTests();
  _resetForTests();
  setLocale('en');
  vi.restoreAllMocks();
});

describe('writeFinishedReply — the reply', () => {
  it('writes it on a sticky, marked finished with the message id, under a request id of its own', async () => {
    const messageId = fresh();
    await finish(messageId, STICKY);
    await vi.waitFor(() => expect(h.sent).toHaveLength(1));
    const [{ name, request }] = h.sent as [{ name: string; request: { id: string; type: string; payload: Record<string, unknown> } }];
    expect(name).toBe(CANVAS);
    expect(request.type).toBe('annotation:sticky:reply');
    expect(request.payload).toEqual({ spaceId: CANVAS_SPACE, nodeId: 'n1', body: 'My Agent “Scout” has finished', assignment: { messageId, kind: 'finished' } });
    expect(request.id).not.toContain(messageId);
  });

  it('writes it on a Document thread and on a media thread as a comment', async () => {
    const one = fresh();
    const two = fresh();
    await finish(one, DOC);
    await finish(two, MEDIA);
    await vi.waitFor(() => expect(h.sent).toHaveLength(2));
    expect(h.sent[0]).toMatchObject({
      name: DOCUMENT,
      request: { type: 'annotation:comment:add', payload: { target: { surface: 'document' }, threadId: 't-doc', body: bodyFromMentionText('My Agent “Scout” has finished'), assignment: { messageId: one, kind: 'finished' } } },
    });
    expect(h.sent[1]).toMatchObject({
      name: CANVAS,
      request: { type: 'annotation:comment:add', payload: { target: { surface: 'canvas-media', nodeId: 'n2' }, threadId: 't-media', assignment: { messageId: two, kind: 'finished' } } },
    });
  });

  it('writes in the user\'s language, naming the Agent as it is called now, or "未命名 Agent"', async () => {
    setLocale('zh-CN');
    nameAgent('Colour Critic');
    await finish(fresh(), STICKY);
    nameAgent(null);
    await finish(fresh(), STICKY);
    await vi.waitFor(() => expect(h.sent).toHaveLength(2));
    expect(h.sent.map((s) => s.request.payload.body)).toEqual(['我的智能体「Colour Critic」已处理完毕', '我的智能体「未命名智能体」已处理完毕']);
    expect(h.sent[0].request.payload.body).toBe(t('annotation.assign.finishedReply', { name: 'Colour Critic' }));
  });

  it('calls an Agent with no name "Untitled Agent" in English', async () => {
    nameAgent(null);
    await finish(fresh(), STICKY);
    await vi.waitFor(() => expect(h.sent).toHaveLength(1));
    expect(h.sent[0].request.payload.body).toBe('My Agent “Untitled Agent” has finished');
  });

  it.each([
    ['in Arabic', 'ar', 'Scout 2.'],
    ['in Arabic, one that reads as the sentence does', 'ar', 'المساعد 2'],
    ['that reads the other way in English', 'en', 'المساعد 2'],
  ])('keeps the Agent\'s title in one piece %s (inner#2466)', async (_where, locale, title) => {
    setLocale(locale);
    nameAgent(title);
    await finish(fresh(), STICKY);
    expect(h.sent.map((s) => s.request.payload.body)).toEqual([t('annotation.assign.finishedReply', { name: `\u2068${title}\u2069` })]);
  });

  it('writes one assignment once on this page, however often it is found finished', async () => {
    const messageId = fresh();
    await finish(messageId, STICKY);
    await finish(messageId, STICKY);
    await vi.waitFor(() => expect(h.sent).toHaveLength(1));
    await new Promise((r) => setTimeout(r, 10));
    expect(h.sent).toHaveLength(1);
    expect(h.acquired.length).toBeLessThanOrEqual(1);
  });
});

describe('writeFinishedReply — a Space that is not open', () => {
  it('connects its document for the write and lets it go once the reply landed', async () => {
    await finish(fresh(), DOC);
    await vi.waitFor(() => expect(h.released).toHaveLength(1));
    expect(h.acquired).toEqual([{ name: DOCUMENT, doc: getDoc(DOCUMENT) }]);
    expect(h.released).toEqual([{ name: DOCUMENT, doc: h.acquired[0].doc }]);
    expect(h.sent).toHaveLength(1);
  });

  it('holds the document until collab answered', async () => {
    h.hold = true;
    const done = finish(fresh(), STICKY);
    await vi.waitFor(() => expect(h.sent).toHaveLength(1));
    await new Promise((r) => setTimeout(r, 10));
    expect(h.released).toEqual([]);
    h.hold = false;
    h.held.splice(0).forEach((reply) => reply());
    await done;
    await vi.waitFor(() => expect(h.released).toHaveLength(1));
  });
});

describe('writeFinishedReply — what is skipped without a word (design 3.8)', () => {
  for (const [label, chip] of [['a resolved Document thread', RESOLVED_DOC], ['a resolved media thread', RESOLVED_MEDIA]] as const) {
    it(`sends nothing for ${label}`, async () => {
      await finish(fresh(), chip);
      await new Promise((r) => setTimeout(r, 10));
      expect(h.sent).toEqual([]);
      expect(warn).not.toHaveBeenCalled();
      expect(fail).not.toHaveBeenCalled();
      expect(h.released).toHaveLength(h.acquired.length);
    });
  }

  for (const [label, chip] of [['a locked sticky', LOCKED_STICKY], ['a deleted sticky', GONE_STICKY], ['a thread on a locked node', LOCKED_MEDIA]] as const) {
    it(`writes nothing and says nothing for ${label}, and lets the document go`, async () => {
      const messageId = fresh();
      await finish(messageId, chip);
      await new Promise((r) => setTimeout(r, 10));
      // Whether the page saw it first or collab refused it, nothing landed and nothing was said.
      expect(warn).not.toHaveBeenCalled();
      expect(fail).not.toHaveBeenCalled();
      expect(h.released).toHaveLength(h.acquired.length);
      // Done with on this page: found finished again, it is not sent again.
      const before = h.sent.length;
      await finish(messageId, chip);
      await new Promise((r) => setTimeout(r, 10));
      expect(h.sent).toHaveLength(before);
    });
  }
});

/** Let what a step started settle. */
const settle = (): Promise<void> => new Promise((r) => setTimeout(r, 10));

/**
 * The notes the queue holds for the open sticky.
 * @returns Them.
 */
const queuedAnnotations = (): readonly QueuedAnnotation[] => renderHook(() => useQueuedAnnotations(annotationSendGroup(CANVAS, stickyReplies('n1')))).result.current;

/** The data map of a seeded node. */
const dataOf = (nodeId: string): Y.Map<unknown> => getDoc(CANVAS).getMap<Y.Map<unknown>>(CANVAS_NODES_KEY).get(nodeId)!.get('data') as Y.Map<unknown>;

describe('writeFinishedReply — a Space that has not synced yet', () => {
  it('waits for the document to arrive, then writes', async () => {
    h.facts = { ...h.facts, hasEverSynced: false };
    _resetForTests();
    const done = finish(fresh(), DOC);
    await settle();
    expect(h.sent).toEqual([]);
    seed();
    h.facts = { ...h.facts, hasEverSynced: true };
    [...h.synced].forEach((tell) => tell());
    await done;
    expect(h.sent).toHaveLength(1);
    expect(h.released).toHaveLength(1);
  });

  it('sends nothing and lets the document go when its connection is refused', async () => {
    h.facts = { ...h.facts, hasEverSynced: false };
    const done = finish(fresh(), DOC);
    await settle();
    h.facts = { ...h.facts, authFailure: 'forbidden' };
    [...h.changed].forEach((tell) => tell());
    await done;
    expect(h.sent).toEqual([]);
    expect(fail).not.toHaveBeenCalled();
    expect(h.released).toHaveLength(1);
  });
});

describe('writeFinishedReply — its notices', () => {
  it('tells who wrote in the thread once the reply landed', async () => {
    await finish(fresh(), STICKY);
    expect(h.notices).toHaveBeenCalledExactlyOnceWith(PROJECT, expect.objectContaining({ replies: [ANN], mentions: [], excerpt: 'My Agent “Scout” has finished' }));
  });

  it('sends neither the reply nor a notice when the annotation already records it, as after a reload', async () => {
    const [one, two] = [fresh(), fresh()];
    dataOf('n1').set('agentReplies', [`${one}:finished`]);
    const thread = documentCommentThreads(getDoc(DOCUMENT)).get('t-doc') as Y.Map<unknown>;
    thread.set('metadata', { agentReplies: [`${two}:finished`] });
    await finish(one, STICKY);
    await finish(two, DOC);
    await settle();
    expect(h.sent).toEqual([]);
    expect(h.notices).not.toHaveBeenCalled();
    expect(h.released).toHaveLength(h.acquired.length);
  });

  it('sends no notice when collab says another page wrote it first', async () => {
    h.judge = () => ({ ok: true, result: { alreadyWritten: true } });
    await finish(fresh(), STICKY);
    expect(h.sent).toHaveLength(1);
    expect(h.notices).not.toHaveBeenCalled();
    expect(h.released).toHaveLength(1);
  });
});

describe('writeFinishedReply — the project was left meanwhile', () => {
  it('names the Agent as its history named it, and the Space as the assignment did', async () => {
    useConversationRuntime.setState({ conversations: {}, listByProject: {} });
    await finish(fresh(), STICKY);
    expect(h.sent[0].request.payload.body).toBe('My Agent “Scout as read” has finished');
    expect(h.notices).toHaveBeenCalledExactlyOnceWith(PROJECT, expect.objectContaining({ space: { id: CANVAS_SPACE, name: 'Board', type: 'canvas' } }));
  });
});

describe('writeFinishedReply — the Space a notice names', () => {
  it('names the Space as the page knows it now, over the name it had when assigned', async () => {
    const space = new Y.Map<unknown>();
    getDoc(docName.projectMeta(PROJECT)).getMap<Y.Map<unknown>>('spaces').set(CANVAS_SPACE, space);
    space.set('id', CANVAS_SPACE);
    space.set('name', 'Renamed');
    await finish(fresh(), STICKY);
    expect(h.notices).toHaveBeenCalledExactlyOnceWith(PROJECT, expect.objectContaining({ space: { id: CANVAS_SPACE, name: 'Renamed', type: 'canvas' } }));
  });
});

describe('writeFinishedReply — a write that does not land', () => {
  it('goes without a word when collab turns it away, and lets the document go', async () => {
    h.judge = () => ({ ok: false, error: { code: 'CONFLICT', message: 'The node is locked' } });
    await finish(fresh(), STICKY);
    expect(h.sent).toHaveLength(1);
    expect(warn).not.toHaveBeenCalled();
    expect(fail).not.toHaveBeenCalled();
    expect(queuedAnnotations()).toEqual([]);
    expect(h.released).toHaveLength(1);
  });

  it('lets the document go once, also when the kept note is sent again and lands', async () => {
    h.judge = () => ({ ok: false, error: { code: 'IN_PROGRESS', message: 'This request is still running' } });
    await finish(fresh(), STICKY);
    expect(h.released).toHaveLength(1);
    const [note] = queuedAnnotations();
    expect(note.status).toBe('failed');
    h.judge = collabJudge;
    h.open.add(CANVAS);
    retryAnnotation(note.id);
    await vi.waitFor(() => expect(queuedAnnotations()).toEqual([]));
    expect(h.released).toHaveLength(1);
  });
});

describe('writeFinishedReply — one message carrying two annotations', () => {
  it('writes on both', async () => {
    const messageId = fresh();
    await finish(messageId, STICKY);
    await finish(messageId, DOC);
    expect(h.sent.map((s) => s.name)).toEqual([CANVAS, DOCUMENT]);
  });
});
