// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Who a completion message is for (inner#2072 design 4.1): a queue job, or a wait
 * inside one server process. Every job submitted to the ingest Worker names
 * one, and its source carries it back on the message. Kept apart from the
 * message schema so the job request schemas, which the `space-content` entry
 * also reaches, import nothing else.
 */

import { z } from "zod";

/** The outbox the worker service pulls, shared by every worker process. */
export const SHARED_COMPLETION_OUTBOX = "completions";

/** The prefix of a server process's own inbox. */
export const SERVER_INBOX_PREFIX = `${SHARED_COMPLETION_OUTBOX}:server:`;

/** A queue job waiting on the message: it is promoted when the message comes. */
const queueWaiterSchema = z.strictObject({
  queue: z.string().min(1).max(100),
  jobId: z.string().min(1).max(500),
});

/**
 * A wait inside one server process: `inbox` is the process id, which names
 * the inbox Durable Object the message goes to, so it must be a uuid.
 */
const inboxWaiterSchema = z.strictObject({
  inbox: z.uuid(),
  key: z.string().min(1).max(500),
});

/** Who a message is for, as the submitter named it and the source carried it back. */
export const completionWaiterSchema = z.union([queueWaiterSchema, inboxWaiterSchema]);

/** Who a message is for. */
export type CompletionWaiter = z.infer<typeof completionWaiterSchema>;

/**
 * The outbox a message goes to: a server process's own inbox for an inbox
 * waiter, otherwise the shared outbox the worker service pulls.
 * @param waiter - The waiter the message carries, if any.
 * @returns The outbox name.
 */
export function completionOutboxName(waiter: CompletionWaiter | undefined): string {
  return waiter !== undefined && "inbox" in waiter ? `${SERVER_INBOX_PREFIX}${waiter.inbox}` : SHARED_COMPLETION_OUTBOX;
}
