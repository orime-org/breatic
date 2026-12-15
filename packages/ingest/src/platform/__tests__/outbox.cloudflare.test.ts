// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The `Outbox` contract on the Cloudflare branch (inner#2181 design 4.2, 4.5;
 * test spec section 4, layer `mf`): `Outbox.append` from
 * `platform/cloudflare/`, and the Worker's own `POST /completions/pull` and
 * `/completions/ack` over the `CompletionOutbox` Durable Object.
 *
 * The clock is frozen with vitest's fake `Date`, which the objects see: they
 * run in the test's isolate. Timers stay real, so a held pull still waits.
 * The pool keeps Durable Object storage across cases, so each case uses its
 * own inbox, and other files write the shared outbox: its counts are read as
 * "includes this case's messages".
 */

import { createExecutionContext, env, runDurableObjectAlarm } from "cloudflare:test";
import { afterEach, expect, vi } from "vitest";

import type { LeasedCompletion } from "@shared/upload/completion.js";
import { SHARED_COMPLETION_OUTBOX } from "@shared/upload/completion-waiter.js";
import worker from "@ingest/index.js";
import { cloudflareOutbox } from "@ingest/platform/cloudflare/outbox.js";
import { outboxContract, type OutboxHarness } from "./contracts/outbox-contract.js";

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

/**
 * Send one request to the Worker with our secret.
 * @param path - The path.
 * @param payload - The JSON body.
 * @returns The response.
 */
async function call(path: string, payload: unknown): Promise<Response> {
  return worker.fetch(
    new Request(`https://ingest.example.com${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-ingest-secret": env.INGEST_SHARED_SECRET },
      body: JSON.stringify(payload),
    }),
    env,
    createExecutionContext(),
  );
}

outboxContract("Cloudflare (CompletionOutbox)", async (): Promise<OutboxHarness> => {
  const warned = vi.spyOn(console, "warn");
  const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
  const outboxes = cloudflareOutbox(env);
  return {
    append: (outbox, dedupeKey, body, retentionMs) => outboxes.append(outbox, dedupeKey, body, retentionMs),
    async pull(outbox, lease) {
      const res = await call("/completions/pull", {
        outbox,
        batch_size: lease.batchSize,
        visibility_timeout_ms: lease.visibilityTimeoutMs,
        wait_ms: lease.waitMs,
      });
      expect(res.status).toBe(200);
      return (await res.json<{ messages: LeasedCompletion[] }>()).messages;
    },
    async ack(outbox, acks, retries = []) {
      const before = warned.mock.calls.length;
      const res = await call("/completions/ack", { outbox, acks: acks.map((lease_id) => ({ lease_id })), retries });
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ ok: true });
      const stale = warned.mock.calls
        .slice(before)
        .filter(([label]) => label === "completion_stale_lease")
        .map(([, ctx]) => (ctx as { stale: number }).stale);
      return stale.reduce((sum, n) => sum + n, 0);
    },
    async setNow(epochMs) {
      if (epochMs === null) {
        vi.useRealTimers();
        return;
      }
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(epochMs);
    },
    now: async () => Date.now(),
    async sweep(outbox) {
      const namespace = env.COMPLETIONS;
      await runDurableObjectAlarm(namespace.get(namespace.idFromName(outbox)));
    },
    expiredReports: () =>
      logged.mock.calls
        .filter(([label]) => label === "ingest_completion_expired_unacked")
        .map(([, ctx]) => ctx as ReturnType<OutboxHarness["expiredReports"]>[number]),
    sharedOutbox: SHARED_COMPLETION_OUTBOX,
    sharedOutboxIsExclusive: false,
    timesHeldPulls: false,
  };
});
