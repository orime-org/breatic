// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The completion outboxes on Cloudflare (inner#2181 design 4.5): one
 * `CompletionOutbox` Durable Object per outbox name, reached through a stub
 * with the platform's resends off (`durable-stub.ts`).
 */

import type { LeasedCompletion } from "@shared/upload/completion.js";

import { stubNamed } from "@ingest/durable-stub.js";
import type { CompletionOutbox } from "@ingest/completions/completion-outbox.js";
import type { Outbox, OutboxAcks, OutboxLease } from "@ingest/platform/types.js";

/** The binding the outboxes live in. */
export interface OutboxEnv {
  /** The completion outbox class, one instance per outbox name. */
  COMPLETIONS: DurableObjectNamespace<CompletionOutbox>;
}

/**
 * The outboxes over the `COMPLETIONS` binding.
 * @param env - The bindings.
 * @returns The outboxes.
 */
export function cloudflareOutbox(env: OutboxEnv): Outbox {
  return {
    async append(outbox: string, dedupeKey: string, body: unknown, retentionMs?: number): Promise<void> {
      await stubNamed(env.COMPLETIONS, outbox).append(dedupeKey, body, retentionMs);
    },
    async pull(outbox: string, lease: OutboxLease): Promise<LeasedCompletion[]> {
      return stubNamed(env.COMPLETIONS, outbox).pull(lease);
    },
    async ack(outbox: string, request: OutboxAcks): Promise<number> {
      return stubNamed(env.COMPLETIONS, outbox).ack(request);
    },
  };
}
