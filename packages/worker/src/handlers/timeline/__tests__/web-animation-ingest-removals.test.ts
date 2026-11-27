// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * What leaves the worker's web-animation ingest client with inner#2072 (design 4.8, 4.11).
 *
 * The ingest Worker no longer holds model keys (`HARNESS_*` is gone; keys travel sealed with the job), so it never
 * answers `501 not_configured` and the worker has no `unconfigured` answer to read: a 501 is the feature being off.
 * `cancelWebAnimationJob` moved to `@breatic/domain`, where the server's `cancel()` calls it directly.
 */

import { vi, describe, it, expect } from "vitest";
import type * as sharedModule from "@breatic/shared";

const h = vi.hoisted(() => ({ httpRequest: vi.fn() }));

vi.mock("@breatic/core", () => ({ env: { INGEST_BASE_URL: "http://ingest.test", INGEST_SHARED_SECRET: "s" } }));
vi.mock("@breatic/shared", async (importOriginal) => ({
  ...(await importOriginal<typeof sharedModule>()),
  httpRequest: h.httpRequest,
}));
vi.mock("@breatic/domain", async () => ({
  sendWebAnimationJobCall: (await import("@domain/timeline/web-animation-ask.js")).sendWebAnimationJobCall,
}));

const ingest = await import("@worker/handlers/timeline/web-animation-ingest.js");

describe("the web-animation ingest client after inner#2072", () => {
  it("reads a 501 naming missing Worker keys as the feature being off, with no unconfigured answer", async () => {
    h.httpRequest.mockResolvedValueOnce(
      new Response(JSON.stringify({ error: "not_configured", model: "m", envVars: ["OPENROUTER_API_KEY"] }), { status: 501 }),
    );

    const answer = await ingest.creationJobs.read("timeline:e1", Date.now() + 60_000);

    expect(answer).toEqual({ kind: "disabled" });
  });

  it("no longer carries the cancel call, which lives in @breatic/domain", () => {
    expect(ingest).not.toHaveProperty("cancelWebAnimationJob");
  });
});
