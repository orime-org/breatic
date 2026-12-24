// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The public tree's Cloudflare entry (inner#2181 design 4.1 and 4.15.1, the
 * ingest row; private-repo split test spec PS-22). Layer `unit`, in workerd.
 *
 * With other clouds left to their own editions, the Worker's
 * entry `src/index.ts` keeps today's twelve required settings in today's
 * order, answers 500 naming whichever one is empty, and hands `route()` a
 * store, an outbox and background tasks built by `src/platform/cloudflare/`.
 * The list is read off the 500 the Worker gives when every setting is
 * missing: that answer names them all, in the list's own order.
 */

import { createExecutionContext, waitOnExecutionContext, env } from "cloudflare:test";
import { describe, it, expect, vi } from "vitest";
import * as cloudflareObjectStoreModule from "@ingest/platform/cloudflare/object-store.js";
import * as cloudflareOutboxModule from "@ingest/platform/cloudflare/outbox.js";
import * as cloudflareBackgroundTasksModule from "@ingest/platform/cloudflare/background-tasks.js";
import * as routeModule from "@ingest/route.js";
import worker from "@ingest/index.js";

vi.mock("@ingest/route.js", async (importOriginal) => {
  const actual = await importOriginal<typeof routeModule>();
  return { ...actual, route: vi.fn(actual.route) };
});
vi.mock("@ingest/platform/cloudflare/object-store.js", async (importOriginal) => {
  const actual = await importOriginal<typeof cloudflareObjectStoreModule>();
  return { ...actual, cloudflareObjectStore: vi.fn(actual.cloudflareObjectStore) };
});
vi.mock("@ingest/platform/cloudflare/outbox.js", async (importOriginal) => {
  const actual = await importOriginal<typeof cloudflareOutboxModule>();
  return { ...actual, cloudflareOutbox: vi.fn(actual.cloudflareOutbox) };
});
vi.mock("@ingest/platform/cloudflare/background-tasks.js", async (importOriginal) => {
  const actual = await importOriginal<typeof cloudflareBackgroundTasksModule>();
  return { ...actual, cloudflareBackgroundTasks: vi.fn(actual.cloudflareBackgroundTasks) };
});

/** main's `REQUIRED_SETTINGS` in `index.ts`, in its order. */
const REQUIRED_SETTINGS = [
  "INGEST_SHARED_SECRET",
  "ALLOWED_ORIGINS",
  "BUCKET",
  "MEDIA",
  "MINI_TOOL_STD1",
  "MINI_TOOL_STD4",
  "LONG_MEDIA",
  "WEB_READER",
  "COMPLETIONS",
  "UPLOAD_FINISH_WORKFLOW",
  "FETCH_WORKFLOW",
  "PEAKS_WORKFLOW",
  "MEDIA_MEASURE_WORKFLOW",
] as const;

/**
 * Send `GET /workflows/x` to the Worker with the given environment.
 * @param bindings - The environment the Worker is handed.
 * @returns The answer.
 */
async function ask(bindings: Record<string, unknown>): Promise<Response> {
  const ctx = createExecutionContext();
  const response = await worker.fetch(
    new Request("https://ingest.example.com/workflows/x"),
    bindings as unknown as typeof env,
    ctx,
  );
  await waitOnExecutionContext(ctx);
  return response;
}

describe("PS-22 the public Cloudflare entry keeps main's required settings and hands route() the Cloudflare platform", () => {
  it("PS-22 requires exactly main's twelve settings, in main's order", async () => {
    const bare: Record<string, unknown> = { ...env };
    for (const name of REQUIRED_SETTINGS) delete bare[name];

    const response = await ask(bare);

    expect(response.status).toBe(500);
    await expect(response.text()).resolves.toContain(`This Worker is missing configuration: ${REQUIRED_SETTINGS.join(", ")}.`);
  });

  it.each(REQUIRED_SETTINGS.map((name) => [name]))("PS-22 answers 500 naming %s when only it is empty", async (name) => {
    const response = await ask({ ...env, [name]: "" });

    expect(response.status).toBe(500);
    await expect(response.text()).resolves.toContain(name);
  });

  it("PS-22 hands route() the store, outbox and tasks src/platform/cloudflare/ builds", async () => {
    vi.mocked(routeModule.route).mockClear();
    vi.mocked(cloudflareObjectStoreModule.cloudflareObjectStore).mockClear();
    vi.mocked(cloudflareOutboxModule.cloudflareOutbox).mockClear();
    vi.mocked(cloudflareBackgroundTasksModule.cloudflareBackgroundTasks).mockClear();

    await ask({ ...env });

    const route = vi.mocked(routeModule.route);
    expect(route).toHaveBeenCalledTimes(1);
    const platform = route.mock.calls[0]![1];
    const store = vi.mocked(cloudflareObjectStoreModule.cloudflareObjectStore).mock.results;
    const outbox = vi.mocked(cloudflareOutboxModule.cloudflareOutbox).mock.results;
    const tasks = vi.mocked(cloudflareBackgroundTasksModule.cloudflareBackgroundTasks).mock.results;
    expect(store).toHaveLength(1);
    expect(outbox).toHaveLength(1);
    expect(tasks).toHaveLength(1);
    expect(platform.store).toBe(store[0]!.value);
    expect(platform.outbox).toBe(outbox[0]!.value);
    expect(platform.tasks).toBe(tasks[0]!.value);
  });
});
