// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * How an Agent turn waits for work it started on the ingest Worker (#1532
 * design 4.4, 5.7 F6, 5.9 F8): a page or media read request, or a saved
 * link's ft_ instance. The turn waits on its process inbox for the work's
 * message; with none by the final check (`nextCheckAt`), it reads the work
 * itself (`readRemoteWithRetries`: only a read that fails is tried again) and
 * decides on what it read, rechecking every `poll_interval` while it runs,
 * until the deadline. An ending the read finds, success or failure, ends the
 * wait at once. A stopped turn stops the work.
 */

import { logger } from "@breatic/core";
import { nextCheckAt, readRemoteWithRetries, type CompletionWait, type CompletionWaits } from "@breatic/domain";
import {
  completionMessageSchema,
  readRequestFailure,
  ReadRequestRunning,
  type CompletionMessage,
  type ReadRequestRecord,
} from "@breatic/shared";

/** The work has not ended yet. */
export const STILL_RUNNING = Symbol("still running");

/** What a message or a check found: the result, or that the work runs on. */
export type WorkAnswer<T> = T | typeof STILL_RUNNING;

/**
 * Register a wait and start the work under its waiter; a start that fails
 * closes the wait again.
 * @param waits - The process inbox.
 * @param key - A key unique to this call.
 * @param start - Starts the work, naming the waiter.
 * @returns The wait and what the start answered.
 * @throws {unknown} What the start threw.
 */
export async function startWaiting<S>(
  waits: CompletionWaits,
  key: string,
  start: (waiter: CompletionWait["waiter"]) => Promise<S>,
): Promise<{ wait: CompletionWait; started: S }> {
  const wait = waits.register(key);
  try {
    return { wait, started: await start(wait.waiter) };
  } catch (err) {
    wait.close();
    throw err;
  }
}

/**
 * Wait for the work to end and answer its result.
 * @param opts - The work.
 * @param opts.wait - The wait registered before the work was started; closed when this returns.
 * @param opts.deadlineAt - The work's deadline, epoch ms.
 * @param opts.onMessage - Reads one of the work's messages.
 * @param opts.read - Reads where the work stands; a read that throws is tried again.
 * @param opts.decide - Decides on what the read found; what it throws ends the wait.
 * @param opts.onStop - Stops the work when the turn stops.
 * @param opts.signal - The turn's stop signal.
 * @returns The result.
 * @throws {Error} What a message or a decision threw, or, past the deadline, the last read's error.
 * @throws {unknown} The stop signal's reason, once the work is stopped.
 */
export async function awaitRemoteWork<T, R>(opts: {
  wait: CompletionWait;
  deadlineAt: number;
  onMessage: (message: CompletionMessage, raw: Record<string, unknown>) => Promise<WorkAnswer<T>>;
  read: () => Promise<R>;
  decide: (read: R) => Promise<WorkAnswer<T>>;
  onStop: () => Promise<void>;
  signal?: AbortSignal;
}): Promise<T> {
  const { wait, deadlineAt, signal } = opts;
  const startedAt = Date.now();
  try {
    while (true) {
      const body = await wait.next(nextCheckAt(Date.now(), { startedAt, deadlineAt }), signal);
      if (body !== null && body !== undefined) {
        const message = completionMessageSchema.safeParse(body);
        if (!message.success) continue;
        const answer = await opts.onMessage(message.data, body as Record<string, unknown>);
        if (answer !== STILL_RUNNING) return answer;
        continue;
      }
      const read = await readRemoteWithRetries(opts.read);
      if (read.ok) {
        const answer = await opts.decide(read.value);
        if (answer !== STILL_RUNNING) return answer;
      }
      if (Date.now() >= deadlineAt) {
        throw read.ok ? new Error("The work did not finish by its deadline.") : read.err;
      }
    }
  } catch (err) {
    if (signal?.aborted === true) {
      // The turn stopped; work whose stop fails ends at its own deadline.
      await opts.onStop().catch((stopErr: unknown) => {
        logger.warn({ err: stopErr }, "remote_work_stop_failed");
      });
    }
    throw err;
  } finally {
    wait.close();
  }
}

/**
 * Wait for a read request: its message says how it ended, and its record is
 * read by request id.
 * @param opts - The request.
 * @param opts.wait - The wait registered before the request was started.
 * @param opts.deadlineAt - The request's deadline, epoch ms.
 * @param opts.read - Reads the request's record.
 * @param opts.resultOf - The result a record holds; throws `ReadRequestRunning`
 *   while the request runs, and the request's failure once it failed.
 * @param opts.cancel - Cancels the request.
 * @param opts.signal - The turn's stop signal.
 * @returns The result.
 * @throws {UploadHttpError} When the request failed or was cancelled.
 * @throws {Error} When the deadline passed first.
 * @throws {unknown} The stop signal's reason, once the request is cancelled.
 */
export function awaitReadRequest<T>(opts: {
  wait: CompletionWait;
  deadlineAt: number;
  read: () => Promise<ReadRequestRecord>;
  resultOf: (record: ReadRequestRecord) => T;
  cancel: () => Promise<void>;
  signal?: AbortSignal;
}): Promise<T> {
  return awaitRemoteWork<T, ReadRequestRecord>({
    wait: opts.wait,
    deadlineAt: opts.deadlineAt,
    onMessage: async (message) => {
      if (message.status === "progress") return STILL_RUNNING;
      if (message.status !== "done") throw readRequestFailure(message.reason);
      return opts.resultOf(await opts.read());
    },
    read: opts.read,
    decide: async (record) => {
      try {
        return opts.resultOf(record);
      } catch (err) {
        if (err instanceof ReadRequestRunning) return STILL_RUNNING;
        throw err;
      }
    },
    onStop: opts.cancel,
    ...(opts.signal !== undefined && { signal: opts.signal }),
  });
}
