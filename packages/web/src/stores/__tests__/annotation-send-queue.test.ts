// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The page's annotation send queue (inner#2291 design 7.1 and 4.7, A13): a box that stays open for the next note
 * hands each sent note here and is empty at once. The note waits here as `sending` until collab answers; it leaves the
 * queue when it lands (the document already holds the real one), and stays as `failed` when collab refuses it or
 * gives no answer, until the user retries or discards it. A retry resends under the first request id when nothing
 * final was heard, so collab runs it once, and under a new id after a refusal or once collab would have forgotten it.
 */

import { renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const rpc = vi.hoisted(() => ({ send: vi.fn() }));
vi.mock('@web/data/yjs/annotation-rpc-client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@web/data/yjs/annotation-rpc-client')>()),
  sendAnnotationWrite: rpc.send,
}));
const toast = vi.hoisted(() => ({ warning: vi.fn(), error: vi.fn(), info: vi.fn(), success: vi.fn() }));
vi.mock('@web/lib/toast', () => ({ toast }));
// The cases that answer through the real client read its connection here.
const connection = vi.hoisted(() => ({ provider: null as unknown }));
vi.mock('@web/data/yjs/collab-socket', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@web/data/yjs/collab-socket')>()),
  readDocProvider: () => connection.provider,
}));

import { canvasSpaceDocName } from '@breatic/shared';
import {
  AnnotationRpcUnanswered,
  AnnotationWriteRefused,
  type AnnotationWrite,
} from '@web/data/yjs/annotation-rpc-client';
import {
  annotationSendGroup,
  discardAnnotation,
  postAnnotation,
  resetAnnotationSendQueueForTests,
  retryAnnotation,
  useQueuedAnnotations,
} from '@web/stores/annotation-send-queue';
import { FakeRpcProvider } from '@web/data/yjs/__tests__/helpers/fake-rpc-provider';

const DOC = canvasSpaceDocName('11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222');
const STICKY = annotationSendGroup(DOC, 'sticky:n1');
const OTHER_STICKY = annotationSendGroup(DOC, 'sticky:n2');
const FAILED = 'Annotation failed';

/** One send the case answers by hand. */
interface Pending {
  readonly docName: string;
  readonly write: AnnotationWrite;
  readonly id: string;
  resolve: (result?: unknown) => void;
  reject: (err: unknown) => void;
}

let sends: Pending[] = [];

beforeEach(() => {
  sends = [];
  rpc.send.mockImplementation((docName: string, write: AnnotationWrite, id: string) =>
    new Promise((resolve, reject) => {
      sends.push({ docName, write, id, resolve, reject });
    }));
});

afterEach(() => {
  resetAnnotationSendQueueForTests();
  vi.useRealTimers();
  vi.clearAllMocks();
});

/**
 * A sticky reply.
 * @param body - Its words.
 * @returns The write.
 */
function reply(body: string): AnnotationWrite {
  return { type: 'annotation:sticky:reply', payload: { nodeId: 'n1', body } };
}

/**
 * Post a reply to the first sticky.
 * @param body - Its words.
 * @param onLanded - What runs once it lands.
 * @returns The entry's id.
 */
function post(body: string, onLanded?: (result: unknown) => void): string {
  return postAnnotation({ docName: DOC, group: STICKY, write: reply(body), text: body, failedMessage: FAILED, onLanded });
}

/**
 * Let the answer reach the queue.
 * @returns When it has.
 */
async function settle(): Promise<void> {
  await vi.waitFor(() => Promise.resolve());
  await Promise.resolve();
  await Promise.resolve();
}

/**
 * The statuses and words in a group, in order.
 * @param group - The group.
 * @returns What it shows.
 */
function shown(group: string = STICKY): Array<{ text: string; status: string }> {
  return renderHook(() => useQueuedAnnotations(group)).result.current.map((entry) => ({ text: entry.text, status: entry.status }));
}

describe('posting a note', () => {
  it('shows it as sending in its group and sends it once, under a request id', () => {
    post('agreed');
    expect(shown()).toEqual([{ text: 'agreed', status: 'sending' }]);
    expect(sends).toHaveLength(1);
    expect(sends[0]!.docName).toBe(DOC);
    expect(sends[0]!.write).toEqual(reply('agreed'));
    expect(typeof sends[0]!.id).toBe('string');
    expect(sends[0]!.id.length).toBeGreaterThan(0);
  });

  it('takes it out of the queue once it lands, and runs what follows landing once', async () => {
    const landed = vi.fn();
    post('agreed', landed);
    sends[0]!.resolve({ nodeId: 'n9' });
    await settle();
    expect(shown()).toEqual([]);
    expect(landed).toHaveBeenCalledTimes(1);
    expect(landed).toHaveBeenCalledWith({ nodeId: 'n9' });
  });

  it('marks it failed when collab refuses it, leaving the warning the refusal already gave', async () => {
    const landed = vi.fn();
    post('agreed', landed);
    sends[0]!.reject(new AnnotationWriteRefused('FORBIDDEN', 'locked'));
    await settle();
    expect(shown()).toEqual([{ text: 'agreed', status: 'failed' }]);
    expect(toast.error).not.toHaveBeenCalled();
    expect(landed).not.toHaveBeenCalled();
  });

  it('marks it failed and says so once when no answer comes back', async () => {
    post('agreed');
    sends[0]!.reject(new AnnotationRpcUnanswered('no answer'));
    await settle();
    expect(shown()).toEqual([{ text: 'agreed', status: 'failed' }]);
    expect(toast.error).toHaveBeenCalledTimes(1);
    expect(toast.error).toHaveBeenCalledWith(FAILED);
  });

  it('keeps each group\'s notes in the order they were sent, after one another', () => {
    post('one');
    postAnnotation({ docName: DOC, group: OTHER_STICKY, write: { type: 'annotation:sticky:reply', payload: { nodeId: 'n2', body: 'elsewhere' } }, text: 'elsewhere', failedMessage: FAILED });
    post('two');
    post('three');
    expect(shown().map((entry) => entry.text)).toEqual(['one', 'two', 'three']);
    expect(shown(OTHER_STICKY).map((entry) => entry.text)).toEqual(['elsewhere']);
  });

  it('lets a later note land while an earlier one has failed', async () => {
    post('one');
    post('two');
    sends[0]!.reject(new AnnotationRpcUnanswered('no answer'));
    sends[1]!.resolve();
    await settle();
    expect(shown()).toEqual([{ text: 'one', status: 'failed' }]);
  });
});

describe('retrying a failed note', () => {
  it('resends under the first request id after no answer, and runs what follows landing once', async () => {
    const landed = vi.fn();
    const entry = post('agreed', landed);
    sends[0]!.reject(new AnnotationRpcUnanswered('no answer'));
    await settle();
    retryAnnotation(entry);
    expect(shown()).toEqual([{ text: 'agreed', status: 'sending' }]);
    expect(sends).toHaveLength(2);
    expect(sends[1]!.id).toBe(sends[0]!.id);
    expect(sends[1]!.write).toEqual(reply('agreed'));
    sends[1]!.resolve();
    await settle();
    expect(shown()).toEqual([]);
    expect(landed).toHaveBeenCalledTimes(1);
  });

  it('resends under a new request id after collab refused it', async () => {
    const entry = post('agreed');
    sends[0]!.reject(new AnnotationWriteRefused('CONFLICT', 'full'));
    await settle();
    retryAnnotation(entry);
    expect(sends).toHaveLength(2);
    expect(sends[1]!.id).not.toBe(sends[0]!.id);
  });

  it('resends under a new request id once collab would have forgotten the first', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(1_000_000_000_000);
    const entry = post('agreed');
    sends[0]!.reject(new AnnotationRpcUnanswered('no answer'));
    await settle();
    // A day on: the annotation scope keeps an answer one day, and the page stops reusing an id before that.
    vi.setSystemTime(1_000_000_000_000 + 24 * 60 * 60 * 1000);
    retryAnnotation(entry);
    expect(sends).toHaveLength(2);
    expect(sends[1]!.id).not.toBe(sends[0]!.id);
  });

  it('keeps the new id for a later retry that got no answer', async () => {
    const entry = post('agreed');
    sends[0]!.reject(new AnnotationWriteRefused('CONFLICT', 'full'));
    await settle();
    retryAnnotation(entry);
    sends[1]!.reject(new AnnotationRpcUnanswered('no answer'));
    await settle();
    retryAnnotation(entry);
    expect(sends[2]!.id).toBe(sends[1]!.id);
  });
});

describe('discarding a failed note', () => {
  it('takes it out without asking, and sends nothing', async () => {
    const entry = post('agreed');
    sends[0]!.reject(new AnnotationRpcUnanswered('no answer'));
    await settle();
    discardAnnotation(entry);
    expect(shown()).toEqual([]);
    expect(sends).toHaveLength(1);
  });
});

// inner#2291 design 4.7 (user 2026-12-10, revised in review round 3): collab over its rate limit (BUSY) answered
// before the run-once claim and stored nothing under the id, so it has not answered for good and Retry keeps the id.
// INTERNAL from the run itself is stored under the id and replayed to a resend (collab's runOnce), so it is final, as
// resendWait in task-actions-in-flight.ts treats `Idempotency-Status: done`: Retry must be a new request. These cases
// send through the real client and answer on its connection, so the queue sees what the client makes of each code.
describe('a note collab could not take yet', () => {
  let provider: FakeRpcProvider;

  beforeEach(async () => {
    provider = new FakeRpcProvider();
    connection.provider = provider;
    const real = await vi.importActual<typeof import('@web/data/yjs/annotation-rpc-client')>('@web/data/yjs/annotation-rpc-client');
    rpc.send.mockImplementation(real.sendAnnotationWrite);
  });

  afterEach(() => {
    connection.provider = null;
  });

  it('after BUSY: failed with the queue\'s own message, and Retry resends under the same id', async () => {
    const entry = post('agreed');
    const first = await provider.waitForOnlyRequest();
    provider.answer(first, { ok: false, error: { code: 'BUSY', message: 'later' } });
    await vi.waitFor(() => expect(shown()).toEqual([{ text: 'agreed', status: 'failed' }]));
    expect(toast.warning).not.toHaveBeenCalled();
    expect(toast.error).toHaveBeenCalledTimes(1);
    expect(toast.error).toHaveBeenCalledWith(FAILED);

    retryAnnotation(entry);
    const resent = provider.annotationRequests();
    expect(resent).toHaveLength(2);
    expect(resent[1]!.id).toBe(first.id);
    provider.answer(resent[1]!, { ok: true });
    await vi.waitFor(() => expect(shown()).toEqual([]));
  });

  it('after INTERNAL: failed with the refusal\'s warning alone, and Retry is a new request that lands', async () => {
    const entry = post('agreed');
    const first = await provider.waitForOnlyRequest();
    const internal = { ok: false, error: { code: 'INTERNAL', message: 'failed' } } as const;
    provider.answer(first, internal);
    await vi.waitFor(() => expect(shown()).toEqual([{ text: 'agreed', status: 'failed' }]));
    expect(toast.warning).toHaveBeenCalledTimes(1);
    expect(toast.error).not.toHaveBeenCalled();

    retryAnnotation(entry);
    const resent = provider.annotationRequests();
    expect(resent).toHaveLength(2);
    // As real collab does: the stored INTERNAL is replayed for the first id, and only a new id runs the write again.
    provider.answer(resent[1]!, resent[1]!.id === first.id ? internal : { ok: true });
    await vi.waitFor(() => expect(shown()).toEqual([]));
    expect(resent[1]!.id).not.toBe(first.id);
  });

  it('after FORBIDDEN: failed with the refusal\'s warning alone, and Retry is a new request', async () => {
    const entry = post('agreed');
    const first = await provider.waitForOnlyRequest();
    provider.answer(first, { ok: false, error: { code: 'FORBIDDEN', message: 'no' } });
    await vi.waitFor(() => expect(shown()).toEqual([{ text: 'agreed', status: 'failed' }]));
    expect(toast.warning).toHaveBeenCalledTimes(1);
    expect(toast.error).not.toHaveBeenCalled();

    retryAnnotation(entry);
    const resent = provider.annotationRequests();
    expect(resent).toHaveLength(2);
    expect(resent[1]!.id).not.toBe(first.id);
  });
});
