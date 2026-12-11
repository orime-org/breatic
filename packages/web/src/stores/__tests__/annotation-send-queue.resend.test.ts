// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The request id a failed note is sent again under (inner#2291 design 4.7), through the real client: no answer does
 * not mean not written, so it keeps the id of the first press for as long as collab remembers it, whatever the later
 * presses come to.
 */

import { renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const connection = vi.hoisted(() => ({ provider: null as unknown }));
vi.mock('@web/data/yjs/collab-socket', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@web/data/yjs/collab-socket')>()),
  readDocProvider: () => connection.provider,
}));
vi.mock('@web/lib/toast', () => ({ toast: { warning: vi.fn(), error: vi.fn(), info: vi.fn(), success: vi.fn() } }));

import { canvasSpaceDocName, idempotencyRetryDeadline } from '@breatic/shared';
import { FakeRpcProvider } from '@web/data/yjs/__tests__/helpers/fake-rpc-provider';
import { annotationSendGroup, postAnnotation, resetAnnotationSendQueueForTests, retryAnnotation, useQueuedAnnotations } from '@web/stores/annotation-send-queue';

const DOC = canvasSpaceDocName('11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222');
const GROUP = annotationSendGroup(DOC, 'sticky:n1');
/** How long a write waits for its answer. */
const ANSWER_TIMEOUT_MS = 30_000;

let provider: FakeRpcProvider;

/**
 * Post a reply.
 * @returns Its id in the queue.
 */
function post(): string {
  return postAnnotation({ docName: DOC, group: GROUP, write: { type: 'annotation:sticky:reply', payload: { nodeId: 'n1', body: 'agreed' } }, text: 'agreed', failedMessage: 'Annotation failed' });
}

/** Let the wait for an answer run out. */
async function noAnswer(): Promise<void> {
  await vi.advanceTimersByTimeAsync(ANSWER_TIMEOUT_MS);
  expect(statuses()).toEqual(['failed']);
}

/**
 * The statuses of the notes waiting.
 * @returns Them, in order.
 */
const statuses = (): string[] => renderHook(() => useQueuedAnnotations(GROUP)).result.current.map((entry) => entry.status);

/**
 * The id each request sent so far went out under.
 * @returns The ids, in order.
 */
const ids = (): string[] => provider.annotationRequests().map((request) => request.id);

beforeEach(() => {
  vi.useFakeTimers();
  provider = new FakeRpcProvider();
  connection.provider = provider;
});

afterEach(() => {
  resetAnnotationSendQueueForTests();
  connection.provider = null;
});

describe('sending a note again that got no answer', () => {
  it('keeps its request id through a press made with no connection', async () => {
    const note = post();
    await noAnswer();
    connection.provider = null;
    retryAnnotation(note);
    await vi.advanceTimersByTimeAsync(0);
    expect(statuses()).toEqual(['failed']);
    connection.provider = provider;
    retryAnnotation(note);
    expect(ids()).toHaveLength(2);
    expect(ids()[1]).toBe(ids()[0]);
  });

  it('keeps it until collab would forget it, counted from the first press, and takes a new one from then on', async () => {
    const deadline = idempotencyRetryDeadline('annotation', Date.now());
    const note = post();
    await noAnswer();
    vi.setSystemTime(deadline - 1);
    retryAnnotation(note);
    await noAnswer();
    retryAnnotation(note);
    expect(ids()).toHaveLength(3);
    expect(ids()[1]).toBe(ids()[0]);
    expect(ids()[2]).not.toBe(ids()[0]);
  });
});
