// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * A Durable Object reports through Sentry (inner#2072).
 *
 * A Durable Object's methods and alarm run outside the fetch handler that
 * `Sentry.withSentry` wraps, so `noteFailure` inside one finds no Sentry
 * client and its report goes nowhere unless the class the Worker exports is
 * itself instrumented. The case constructs the exported `CompletionOutbox`
 * on the shared outbox's real state with the monitoring settings, runs its
 * alarm over an expired message, and reads what the SDK posted.
 *
 * Its own file: the SDK keeps a client per isolate once any request has run
 * under the monitoring settings, and such a client would report for an
 * uninstrumented class as well.
 */

import { env, runInDurableObject } from "cloudflare:test";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";

import * as entry from "@ingest/index.js";
import { SHARED_COMPLETION_OUTBOX } from "@shared/upload/completion-waiter.js";
import { MONITORED, catchEnvelopes, sentEvents } from "../../__tests__/helpers/reported-events.js";
import { stubFetch } from "../../__tests__/helpers/fetch-stub.js";

/** The outbox as the case drives it. */
interface OutboxAlarm {
  alarm(): Promise<void>;
}

beforeAll(() => {
  stubFetch();
});

let consoleError: MockInstance<typeof console.error>;

beforeEach(() => {
  consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
  catchEnvelopes();
});

afterEach(() => {
  consoleError.mockRestore();
});

describe("the exported CompletionOutbox", () => {
  it("sends the shared outbox's expired-message report to Sentry from its alarm", async () => {
    const namespace = (env as unknown as { COMPLETIONS: DurableObjectNamespace }).COMPLETIONS;
    const stub = namespace.get(namespace.idFromName(SHARED_COMPLETION_OUTBOX));
    const run = crypto.randomUUID();

    await runInDurableObject(stub, async (_instance, state) => {
      const Outbox = entry.CompletionOutbox as unknown as new (ctx: DurableObjectState, bound: unknown) => OutboxAlarm;
      const outbox = new Outbox(state, { ...env, ...MONITORED });
      state.storage.sql.exec(
        "INSERT INTO messages (dedupe_key, body, created_at, expires_at) VALUES (?, ?, ?, ?)",
        `src-${run}:1`,
        JSON.stringify({ kind: "mini_tool", objectId: `task:${run}` }),
        Date.now() - 1_000,
        Date.now() - 1,
      );
      await outbox.alarm();
    });

    await vi.waitFor(
      () => {
        expect(sentEvents().map((event) => event.tags?.label)).toContain("ingest_completion_expired_unacked");
      },
      { timeout: 5_000 },
    );
  });
});
