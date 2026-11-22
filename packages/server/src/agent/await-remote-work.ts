// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * How an Agent turn waits for work it started on the ingest Worker (#1532
 * design 4.4, 5.7 F6, 5.9 F8): a page or media read request, or a saved
 * link's ft_ instance. The turn waits on its process inbox for the work's
 * message; with none by the final check (`nextCheckAt`), it checks the work
 * itself once (`readRemoteWithRetries`), rechecking every `poll_interval`
 * while it runs, until the deadline. A stopped turn stops the work.
 */

import { logger } from "@breatic/core";
import { nextCheckAt, readRemoteWithRetries, type CompletionWait } from "@breatic/domain";
import {
  completionMessageSchema,
  readRequestFailure,
  ReadRequestRunning,
  type CompletionMessage,
} from "@breatic/shared";

/** The work has not ended yet. */
export const STILL_RUNNING = Symbol("still running");

/** What a message or a check found: the result, or that the work runs on. */
export type WorkAnswer<T> = T | typeof STILL_RUNNING;

/**
 * Wait for the work to end and answer its result.
 * @param opts - The work.
 * @param opts.wait - The wait registered before the work was started; closed when this returns.
 * @param opts.deadlineAt - The work's deadline, epoch ms.
 * @param opts.onMessage - Reads one of the work's messages.
 * @param opts.check - Checks the work itself.
 * @param opts.onStop - Stops the work when the turn stops.
 * @param opts.signal - The turn's stop signal.
 * @returns The result.
 * @throws {Error} What a message or a check threw, or, past the deadline, the last check's error.
 * @throws {unknown} The stop signal's reason, once the work is stopped.
 */
export async function awaitRemoteWork<T>(opts: {
  wait: CompletionWait;
  deadlineAt: number;
  onMessage: (message: CompletionMessage, raw: Record<string, unknown>) => Promise<WorkAnswer<T>>;
  check: () => Promise<WorkAnswer<T>>;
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
      const checked = await readRemoteWithRetries(opts.check);
      if (checked.ok && checked.value !== STILL_RUNNING) return checked.value;
      if (Date.now() >= deadlineAt) {
        throw checked.ok ? new Error("The work did not finish by its deadline.") : checked.err;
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
 * Wait for a read request: its message says how it ended, and its result is
 * read by request id.
 * @param opts - The request.
 * @param opts.wait - The wait registered before the request was started.
 * @param opts.deadlineAt - The request's deadline, epoch ms.
 * @param opts.read - Reads the result; throws `ReadRequestRunning` while the request runs.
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
  read: () => Promise<T>;
  cancel: () => Promise<void>;
  signal?: AbortSignal;
}): Promise<T> {
  return awaitRemoteWork<T>({
    wait: opts.wait,
    deadlineAt: opts.deadlineAt,
    onMessage: async (message) => {
      if (message.status === "progress") return STILL_RUNNING;
      if (message.status !== "done") throw readRequestFailure(message.reason);
      return opts.read();
    },
    check: async () => {
      try {
        return await opts.read();
      } catch (err) {
        if (err instanceof ReadRequestRunning) return STILL_RUNNING;
        throw err;
      }
    },
    onStop: opts.cancel,
    ...(opts.signal !== undefined && { signal: opts.signal }),
  });
}
