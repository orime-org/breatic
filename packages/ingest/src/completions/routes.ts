// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * `POST /completions/pull` and `POST /completions/ack` (inner#2072 design 4.1):
 * our services lease completion messages from an outbox and settle the
 * leases. Both carry our shared secret; the bodies follow the Cloudflare
 * Queues pull consumer API.
 */

import {
  completionAckRequestSchema,
  completionPullRequestSchema,
} from "@shared/upload/completion.js";

import { stubNamed } from "@ingest/durable-stub.js";
import { fromOurBackend } from "@ingest/backend-secret.js";
import type { CompletionOutbox } from "@ingest/completions/completion-outbox.js";

/** The bindings these routes read. */
export interface CompletionsEnv {
  /** The completion outbox class, one instance per outbox name. */
  COMPLETIONS: DurableObjectNamespace<CompletionOutbox>;
  INGEST_SHARED_SECRET: string;
}

/**
 * The outbox a name addresses.
 * @param env - The bindings.
 * @param name - The outbox name.
 * @returns Its stub.
 */
export function outboxNamed(env: Pick<CompletionsEnv, "COMPLETIONS">, name: string): DurableObjectStub<CompletionOutbox> {
  return stubNamed(env.COMPLETIONS, name);
}

/**
 * Read a JSON body without throwing.
 * @param request - The request.
 * @returns The parsed body, or undefined when it is not JSON.
 */
async function jsonBody(request: Request): Promise<unknown> {
  try {
    return await request.json();
  } catch {
    return undefined;
  }
}

/**
 * Lease messages from one outbox.
 * @param request - Our service's request.
 * @param env - The bindings.
 * @returns 200 with the leased messages, 400 for a bad body, 401 without the secret.
 */
export async function pullCompletions(request: Request, env: CompletionsEnv): Promise<Response> {
  if (!fromOurBackend(request, env)) return new Response("Unauthorized", { status: 401 });
  const parsed = completionPullRequestSchema.safeParse(await jsonBody(request));
  if (!parsed.success) return new Response("Bad pull request", { status: 400 });
  const { outbox, batch_size, visibility_timeout_ms, wait_ms } = parsed.data;
  const messages = await outboxNamed(env, outbox).pull({
    batchSize: batch_size,
    visibilityTimeoutMs: visibility_timeout_ms,
    waitMs: wait_ms,
  });
  return Response.json({ messages });
}

/**
 * Acknowledge and retry leases on one outbox.
 * @param request - Our service's request.
 * @param env - The bindings.
 * @returns 200, 400 for a bad body, 401 without the secret.
 */
export async function ackCompletions(request: Request, env: CompletionsEnv): Promise<Response> {
  if (!fromOurBackend(request, env)) return new Response("Unauthorized", { status: 401 });
  const parsed = completionAckRequestSchema.safeParse(await jsonBody(request));
  if (!parsed.success) return new Response("Bad ack request", { status: 400 });
  const { outbox, acks, retries } = parsed.data;
  const stale = await outboxNamed(env, outbox).ack({ acks, retries });
  // A lease that expired and was handed out again is an ordinary race between
  // two pullers; the current holder settles the message.
  if (stale > 0) console.warn("completion_stale_lease", { outbox, stale });
  return Response.json({ ok: true });
}
