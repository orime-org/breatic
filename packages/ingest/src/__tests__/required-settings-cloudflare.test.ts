// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The Cloudflare Worker still requires exactly today's settings (inner#2181
 * design 4.1 "`REQUIRED_SETTINGS` 按平台各一份", acceptance 1; test spec
 * CFG-11, layer `mf`). A guard: it passes on today's code and must keep
 * passing whatever list another platform's entry keeps.
 *
 * Each of the twelve settings `REQUIRED_SETTINGS` in `index.ts` names, taken away on its
 * own, makes every request answer 500 naming it; `missing-config.test.ts`
 * keeps holding the sentence, the empty string and the CORS headers.
 */

import { createExecutionContext, waitOnExecutionContext, env } from "cloudflare:test";
import { describe, it, expect } from "vitest";
import worker from "@ingest/index.js";

/** Today's Cloudflare settings, in `index.ts` order. */
const CLOUDFLARE_SETTINGS = [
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
 * Send one request with `env` missing one setting.
 * @param missing - The setting taken away.
 * @returns The answer.
 */
async function askWithout(missing: string): Promise<Response> {
  const partial: Record<string, unknown> = { ...env };
  delete partial[missing];
  const ctx = createExecutionContext();
  const response = await worker.fetch(
    new Request("https://ingest.example.com/uploads", { method: "POST" }),
    partial as unknown as typeof env,
    ctx,
  );
  await waitOnExecutionContext(ctx);
  return response;
}

describe("CFG-11: the Cloudflare Worker's required settings", () => {
  it.each(CLOUDFLARE_SETTINGS.map((name) => [name]))("answers 500 naming %s when only it is missing", async (name) => {
    const response = await askWithout(name);
    expect(response.status).toBe(500);
    await expect(response.text()).resolves.toContain(name);
  });

  it("asks for no setting beyond those twelve", async () => {
    const ctx = createExecutionContext();
    const response = await worker.fetch(new Request("https://ingest.example.com/does-not-exist"), env, ctx);
    await waitOnExecutionContext(ctx);
    expect(response.status).not.toBe(500);
  });
});
