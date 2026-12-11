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

import {
  AnnotationRpcResponseSchema,
  COLLAB_DOCUMENT_TOO_LARGE_REASON,
  idempotencyRetryDeadline,
  newId,
  parseDocName,
  t,
  type AnnotationRpcRequest,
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

/** What a write answers with: a sticky create's node, a thread create's thread. */
export type AnnotationWriteResult = { nodeId: string } | { threadId: string } | undefined;

/**
 * The request id one box sends under (inner#2291 design 4.7). A write that got no answer may have landed, so the same
 * write sent again keeps its id while collab remembers it; an answer, or other words, takes a new one.
 */
export class AnnotationResend {
  private sent: { write: string; id: string; pressedAt: number } | null = null;

  /**
   * The id a write goes out under.
   * @param write - The write.
   * @returns The id.
   */
  idFor(write: AnnotationWrite): string {
    const key = JSON.stringify(write);
    if (this.sent?.write !== key || Date.now() >= idempotencyRetryDeadline('annotation', this.sent.pressedAt)) {
      this.sent = { write: key, id: newId(), pressedAt: Date.now() };
    }
    return this.sent.id;
  }

  /** Collab answered for good: the next write takes a new id. */
  answered(): void {
    this.sent = null;
  }
}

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
 * @param request - The request id, or the {@link AnnotationResend} that picks it.
 * @returns What collab answered with.
 * @throws {AnnotationWriteRefused} When collab refused it.
 * @throws {AnnotationRpcUnanswered} When there is no connection or no answer.
 */
export async function sendAnnotationWrite(docName: string, write: AnnotationWrite, request: string | AnnotationResend = newId()): Promise<AnnotationWriteResult> {
  const parsed = parseDocName(docName);
  const provider = readDocProvider(docName) as RpcCapableProvider | null;
  if (parsed === null || parsed.kind === 'meta' || provider === null) {
    throw new AnnotationRpcUnanswered(`No connection for ${docName}`);
  }
  const id = typeof request === 'string' ? request : request.idFor(write);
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
  if (typeof request !== 'string') request.answered();
  if (response.data.ok) return response.data.result;
  const { code, message } = response.data.error;
  toast.warning(message === COLLAB_DOCUMENT_TOO_LARGE_REASON ? t('spaces.sizeCap.add') : t('spaces.document.comment.writeFailed'));
  throw new AnnotationWriteRefused(code, message);
}

/**
 * Send one annotation write the user is waiting on, saying any failure: a
 * refusal is announced as it arrives, a write that got no answer here.
 * @param docName - The Space document the write belongs to.
 * @param write - The request's type and payload.
 * @param request - The request id, or the {@link AnnotationResend} that picks it.
 * @returns What collab answered with, or null when it did not land.
 */
export async function trySendAnnotationWrite(docName: string, write: AnnotationWrite, request?: string | AnnotationResend): Promise<{ landed: true; result: AnnotationWriteResult } | null> {
  try {
    return { landed: true, result: await sendAnnotationWrite(docName, write, request) };
  } catch (err) {
    if (!(err instanceof AnnotationWriteRefused)) toast.error(t('spaces.document.comment.writeFailed'));
    return null;
  }
}
