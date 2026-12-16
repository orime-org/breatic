// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Annotation writes, sent to collab (inner#2291).
 *
 * Every role's annotations and comments are written by collab on the sender's
 * behalf: the page sends one request on the Space document's own connection
 * and waits for its answer, the way `space-rpc-client.ts` sends Space
 * commands on the meta document. The change itself reaches this page as an
 * ordinary document update, so nothing here writes the document.
 */

import { checkStaleRelease } from '@web/data/deployment/stale-release';
import {
  AnnotationRpcResponseSchema,
  COLLAB_DOCUMENT_TOO_LARGE_REASON,
  newId,
  parseDocName,
  t,
  type AnnotationRpcRequest,
  type AnnotationRpcResponse,
} from '@breatic/shared';
import { readDocProvider } from '@web/data/yjs/collab-socket';
import type { RpcCapableProvider } from '@web/data/yjs/space-rpc-client';
import { toast } from '@web/lib/toast';

/** How long a write waits for collab's answer before it counts as not delivered. */
const ANSWER_TIMEOUT_MS = 30_000;

/** Collab refused the write, and the user has been told why. */
export class AnnotationWriteRefused extends Error {
  /**
   * Make the refusal.
   * @param code - Collab's error code.
   * @param message - Collab's reason.
   */
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'AnnotationWriteRefused';
  }
}

/** The write got no answer: the connection is down or collab is not there. */
export class AnnotationRpcUnanswered extends Error {
  /**
   * Make the error.
   * @param message - What was not answered.
   */
  constructor(message: string) {
    super(message);
    this.name = 'AnnotationRpcUnanswered';
  }
}

/** A request without its id and Space, which the sender adds. */
export type AnnotationWrite = AnnotationRpcRequest extends infer R
  ? R extends AnnotationRpcRequest ? { type: R['type']; payload: Omit<R['payload'], 'spaceId'> } : never
  : never;

/**
 * What a write answers with: a sticky create's node, a thread create's thread, or that an assignment reply was on its
 * annotation already (inner#2413).
 */
export type AnnotationWriteResult = Extract<AnnotationRpcResponse, { ok: true }>['result'];

/** Answers that leave open whether the write landed. */
const OUTCOME_UNKNOWN: ReadonlySet<string> = new Set(['IN_PROGRESS', 'BUSY']);

/**
 * Send one annotation write on a Space document's connection and wait for collab's answer.
 *
 * A refusal is announced here, as a warning naming the reason, and rejects with
 * {@link AnnotationWriteRefused}; a write that gets no answer rejects with
 * {@link AnnotationRpcUnanswered} and leaves telling the user to the caller.
 * @param docName - The Space document the write belongs to.
 * @param write - The request's type and payload; `spaceId` is taken from `docName`.
 * @param id - The request id; a write sent again under its id runs once (inner#2291 design 4.7).
 * @param options - How it is sent.
 * @param options.announceRefusal - Whether a refusal is announced; a write the user did not press (an Agent's
 *   finished reply, inner#2413) is turned away in silence.
 * @returns What collab answered with.
 * @throws {AnnotationWriteRefused} When collab refused it.
 * @throws {AnnotationRpcUnanswered} When there is no connection or no answer.
 */
export async function sendAnnotationWrite(
  docName: string,
  write: AnnotationWrite,
  id: string = newId(),
  { announceRefusal = true }: { announceRefusal?: boolean } = {},
): Promise<AnnotationWriteResult> {
  const parsed = parseDocName(docName);
  const provider = readDocProvider(docName) as RpcCapableProvider | null;
  if (parsed === null || parsed.kind === 'meta' || provider === null) {
    throw new AnnotationRpcUnanswered(`No connection for ${docName}`);
  }
  const answer = await new Promise<unknown>((resolve, reject) => {
    /**
     * Take this request's answer and stop listening.
     * @param data - One stateless message.
     * @param data.payload - Its text.
     */
    const onMessage = (data: { payload: string }): void => {
      let json: unknown;
      try {
        json = JSON.parse(data.payload);
      } catch {
        return;
      }
      if (typeof json !== 'object' || json === null || (json as { id?: unknown }).id !== id) return;
      cleanup();
      resolve(json);
    };
    const timer = setTimeout(() => {
      cleanup();
      reject(new AnnotationRpcUnanswered(`No answer to ${write.type} (id=${id})`));
    }, ANSWER_TIMEOUT_MS);
    /** Stop waiting. */
    const cleanup = (): void => {
      clearTimeout(timer);
      provider.off('stateless', onMessage);
    };
    provider.on('stateless', onMessage);
    provider.sendStateless(JSON.stringify({ id, type: write.type, payload: { spaceId: parsed.spaceId, ...write.payload } }));
  });
  const response = AnnotationRpcResponseSchema.safeParse(answer);
  if (!response.success) throw new AnnotationRpcUnanswered(`Unreadable answer to ${write.type}`);
  // Only answers collab never keeps under the id leave the outcome open: still running, or throttled before the id
  // was looked up. Every other answer, an INTERNAL from the run included, is kept and replayed for the id, so it is
  // final and a retry takes a new id (inner#2291 design 4.7), as `resendWait` in task-actions-in-flight.ts treats
  // `Idempotency-Status: done`.
  if (!response.data.ok && OUTCOME_UNKNOWN.has(response.data.error.code)) {
    throw new AnnotationRpcUnanswered(`${write.type} (id=${id}) answered ${response.data.error.code}`);
  }
  if (response.data.ok) return response.data.result;
  const { code, message, reason } = response.data.error;
  // A page from an older release offers the update instead of a write failure (inner#2384).
  if (await checkStaleRelease(reason)) throw new AnnotationWriteRefused(code, message);
  if (announceRefusal) toast.warning(message === COLLAB_DOCUMENT_TOO_LARGE_REASON ? t('spaces.sizeCap.add') : t('spaces.document.comment.writeFailed'));
  throw new AnnotationWriteRefused(code, message);
}

/**
 * Send one annotation write the user is waiting on, saying any failure: a
 * refusal is announced as it arrives, a write that got no answer here.
 * @param docName - The Space document the write belongs to.
 * @param write - The request's type and payload.
 */
export async function trySendAnnotationWrite(docName: string, write: AnnotationWrite): Promise<void> {
  try {
    await sendAnnotationWrite(docName, write);
  } catch (err) {
    if (!(err instanceof AnnotationWriteRefused)) toast.error(t('spaces.document.comment.writeFailed'));
  }
}
