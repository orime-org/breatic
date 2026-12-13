// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * `MINI_TOOL_GL` is an optional binding (execution design §13.5 GL container class row; restore DD, routes.ts `missingBinding`
 * row): a deployment that has not configured the GL image still knows the class, and answers its jobs 503 naming the
 * binding, rather than calling the class unknown (400 on submit, 404 on read) or crashing. The binding stays out of
 * `REQUIRED_SETTINGS`, so the Worker serves every other route without it.
 */

import { env, createExecutionContext } from "cloudflare:test";
import { describe, expect, it } from "vitest";

import worker from "@ingest/index.js";

const JOB = {
  jobId: "task:t1",
  containerClass: "MiniToolContainerGl",
  deadlineAt: Date.now() + 60_000,
  budgetMs: 7_200_000,
  op: "cut",
  params: { range: { start: 0, end: 1 } },
  input: { storageKey: "video/in.mp4" },
  outputs: [{ storageKey: "video/out.mp4", contentType: "video/mp4" }],
};

/**
 * Send one request to a Worker whose deployment binds no GL class.
 * @param path - The path.
 * @param init - The request.
 * @returns The response.
 */
async function callWithoutGl(path: string, init: RequestInit): Promise<Response> {
  const headers = new Headers(init.headers);
  headers.set("x-ingest-secret", env.INGEST_SHARED_SECRET);
  const withoutGl = { ...env, MINI_TOOL_GL: undefined } as unknown as typeof env;
  return worker.fetch(new Request(`https://ingest.example.com${path}`, { ...init, headers }), withoutGl, createExecutionContext());
}

describe("a deployment without the MINI_TOOL_GL binding", () => {
  it("answers a GL job's submit 503 naming the binding", async () => {
    const res = await callWithoutGl("/jobs", { method: "POST", body: JSON.stringify(JOB) });
    expect(res.status).toBe(503);
    expect(await res.text()).toContain("MINI_TOOL_GL");
  });

  it("answers a GL job's read 503 naming the binding", async () => {
    const res = await callWithoutGl("/jobs/MiniToolContainerGl/task%3At1", { method: "GET" });
    expect(res.status).toBe(503);
    expect(await res.text()).toContain("MINI_TOOL_GL");
  });

  it("still answers a class it never knew as unknown (control)", async () => {
    const res = await callWithoutGl("/jobs/MediaContainer/task%3At1", { method: "GET" });
    expect(res.status).toBe(404);
  });
});
