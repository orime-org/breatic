// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The one completion inbox a server process runs (inner#2072 design 4.2, 5.6).
 *
 * The process has a single inbox, named once at start-up; every Agent turn in
 * the process registers its waits on it. It pulls and acknowledges through the
 * ingest Worker's keyed `/completions/pull` and `/completions/ack` routes with
 * the shared secret, does not start when no ingest Worker is configured
 * (`INGEST_BASE_URL` empty), and `/healthz` shows its last pull success and
 * last error under `completion_pull` without turning the status unhealthy.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import type * as CoreModule from "@breatic/core";
import type * as SharedModule from "@breatic/shared";
import type * as CompletionInboxModule from "@server/modules/completion-inbox/completion-inbox.js";

const h = vi.hoisted(() => ({
  env: { INGEST_BASE_URL: "https://ingest.test", INGEST_SHARED_SECRET: "shared-secret" },
  pull: vi.fn(async () => ({ messages: [] as unknown[] })),
  ack: vi.fn(async () => undefined),
}));

vi.mock("@breatic/core", async (importOriginal) => ({
  ...(await importOriginal<typeof CoreModule>()),
  env: h.env,
  logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));
vi.mock("@breatic/shared", async (importOriginal) => ({
  ...(await importOriginal<typeof SharedModule>()),
  pullCompletionsAtIngest: h.pull,
  ackCompletionsAtIngest: h.ack,
}));

/**
 * Load the module afresh, so its process-wide inbox is new.
 * @returns The module.
 */
async function freshModule(): Promise<typeof CompletionInboxModule> {
  vi.resetModules();
  return import("@server/modules/completion-inbox/completion-inbox.js");
}

beforeEach(() => {
  h.env.INGEST_BASE_URL = "https://ingest.test";
  h.pull.mockClear();
  h.ack.mockClear();
});

describe("getCompletionInbox", () => {
  it("answers the same inbox to every caller in the process", async () => {
    const { getCompletionInbox } = await freshModule();

    expect(getCompletionInbox()).toBe(getCompletionInbox());
  });

  it("pulls its own outbox through the ingest Worker with the shared secret", async () => {
    const { getCompletionInbox } = await freshModule();
    const inbox = getCompletionInbox();

    await inbox.pullOnce();

    expect(h.pull).toHaveBeenCalledTimes(1);
    const call = h.pull.mock.calls[0] as unknown[];
    expect(call[0]).toBe("https://ingest.test");
    expect(call[1]).toBe("shared-secret");
    expect(call[2]).toMatchObject({ outbox: `completions:server:${inbox.inboxId}` });
  });

  it("acknowledges through the ingest Worker with the shared secret", async () => {
    const { getCompletionInbox } = await freshModule();
    const inbox = getCompletionInbox();
    h.pull.mockResolvedValueOnce({
      messages: [{ lease_id: "lease-1", id: "m1", timestamp_ms: 1, attempts: 1, body: { kind: "page_read", waiter: { inbox: inbox.inboxId, key: "nobody" }, objectId: "r", source: "s", status: "done" } }],
    });

    await inbox.pullOnce();

    expect(h.ack).toHaveBeenCalledTimes(1);
    const call = h.ack.mock.calls[0] as unknown[];
    expect(call[0]).toBe("https://ingest.test");
    expect(call[1]).toBe("shared-secret");
    expect(call[2]).toMatchObject({ outbox: `completions:server:${inbox.inboxId}`, acks: [{ lease_id: "lease-1" }] });
  });

  it("does not pull when no ingest Worker is configured", async () => {
    h.env.INGEST_BASE_URL = "";
    const { getCompletionInbox } = await freshModule();
    const inbox = getCompletionInbox();

    inbox.start();
    await new Promise((resolve) => setTimeout(resolve, 20));
    await inbox.stop();

    expect(h.pull).not.toHaveBeenCalled();
  });
});

describe("serverHealthInfo", () => {
  it("reports the inbox's pull status under completion_pull", async () => {
    const { getCompletionInbox } = await freshModule();
    const { serverHealthInfo } = await import("@server/health-checks.js");
    await getCompletionInbox().pullOnce();

    expect(serverHealthInfo()).toEqual({ completion_pull: getCompletionInbox().info() });
    expect(serverHealthInfo().completion_pull).toMatchObject({ last_error: null, last_success_at: expect.any(Number) });
  });
});
