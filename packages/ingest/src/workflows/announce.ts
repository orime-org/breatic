// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Write one completion message into the outbox its waiter names (inner#2072 design
 * 4.1): a server process's own inbox for an inbox waiter, otherwise the shared
 * outbox the worker service pulls.
 */

import { completionOutboxName, type CompletionWaiter } from "@breatic/shared";
import { outboxNamed, type CompletionsEnv } from "@ingest/completions/routes.js";

/** One message to write. */
export interface Announcement {
  /** The outbox keeps one message per key while it stands. */
  dedupeKey: string;
  body: { waiter?: CompletionWaiter } & Record<string, unknown>;
  /** How long the outbox keeps it if nobody acknowledges it. */
  retentionMs?: number;
}

/**
 * Append a message to its outbox.
 * @param env - The bindings.
 * @param message - The message.
 * @returns Nothing, once it is stored.
 * @throws {Error} When the outbox cannot be reached; the caller's step retries.
 */
export async function announce(env: Pick<CompletionsEnv, "COMPLETIONS">, message: Announcement): Promise<void> {
  await outboxNamed(env, completionOutboxName(message.body.waiter)).append(
    message.dedupeKey,
    message.body,
    message.retentionMs,
  );
}
