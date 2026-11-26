// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * What #1532 adds to and removes from the Worker's configuration and routes
 * (design 4.8, 4.11).
 *
 * The completion outbox binding (`COMPLETIONS`) and the seal secret
 * (`PROVIDER_KEY_SEAL_SECRET`) are required settings: a deployment without
 * one answers 500 naming it, like every other required setting. `POST
 * /read-pages`, the synchronous page read, is deleted: the Agent's page reads
 * go through per-request routes whose results come back as completion
 * messages.
 */

import { createExecutionContext, waitOnExecutionContext, env } from "cloudflare:test";
import { describe, expect, it } from "vitest";

import worker from "@ingest/index.js";

/**
 * Send one request with `env` missing the named settings.
 * @param missing - Settings to leave out.
 * @returns The response.
 */
async function askWithout(...missing: string[]): Promise<Response> {
  const partial: Record<string, unknown> = { ...env };
  for (const key of missing) delete partial[key];
  const ctx = createExecutionContext();
  const response = await worker.fetch(
    new Request("https://ingest.example.com/uploads", { method: "POST" }),
    partial as unknown as typeof env,
    ctx,
  );
  await waitOnExecutionContext(ctx);
  return response;
}

describe("the completion settings", () => {
  it("names a missing completion outbox binding", async () => {
    const response = await askWithout("COMPLETIONS");
    expect(response.status).toBe(500);
    await expect(response.text()).resolves.toContain("COMPLETIONS");
  });

  it("names a missing seal secret", async () => {
    const response = await askWithout("PROVIDER_KEY_SEAL_SECRET");
    expect(response.status).toBe(500);
    await expect(response.text()).resolves.toContain("PROVIDER_KEY_SEAL_SECRET");
  });
});

describe("POST /read-pages", () => {
  it("is gone", async () => {
    const response = await worker.fetch(
      new Request("https://ingest.example.com/read-pages", {
        method: "POST",
        headers: { "x-ingest-secret": env.INGEST_SHARED_SECRET },
        body: JSON.stringify({ urls: ["https://example.com/"], deadlineAt: Date.now() + 60_000 }),
      }),
      env,
      createExecutionContext(),
    );
    expect(response.status).toBe(404);
  });
});
