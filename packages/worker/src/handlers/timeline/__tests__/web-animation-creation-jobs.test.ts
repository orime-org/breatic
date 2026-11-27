// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * How the worker reads the creation container's job routes (inner#2072 design 4.8): a report, no such job (404), the feature
 * being off (501), or a refusal that throws with its status; a submit the user cancelled first answers 410, read as
 * that cancel's report. The Worker is stood in for at `sendWebAnimationJobCall`.
 */

import { vi, describe, it, expect, beforeEach } from "vitest";
import { WebAnimationJobError, type WebAnimationJobRequest } from "@breatic/shared/web-animation-job";

const h = vi.hoisted(() => ({ send: vi.fn() }));

vi.mock("@breatic/core", () => ({ env: { INGEST_BASE_URL: "http://ingest.test", INGEST_SHARED_SECRET: "s" } }));
vi.mock("@breatic/domain", () => ({ sendWebAnimationJobCall: h.send }));

const { creationJobs } = await import("@worker/handlers/timeline/web-animation-ingest.js");

const ENDS_AT = Date.now() + 60_000;
// The routes forward the request as given; only its job id matters here.
const request = { jobId: "timeline:e1" } as WebAnimationJobRequest;
const report = { state: "running", phase: "writing", steps: [], calls: [], container: null, outputs: [], failureReason: null };

beforeEach(() => {
  h.send.mockReset();
});

describe("creationJobs", () => {
  it("reads 404 as no such job and 501 as the feature being off", async () => {
    h.send.mockResolvedValueOnce(new Response(null, { status: 404 }));
    expect(await creationJobs.read("timeline:e1", ENDS_AT)).toEqual({ kind: "missing" });
    h.send.mockResolvedValueOnce(new Response(null, { status: 501 }));
    expect(await creationJobs.read("timeline:e1", ENDS_AT)).toEqual({ kind: "disabled" });
  });

  it("reads a job's report from its own route", async () => {
    h.send.mockResolvedValueOnce(new Response(JSON.stringify(report), { status: 200 }));
    expect(await creationJobs.read("timeline:e1", ENDS_AT)).toEqual({ kind: "report", report });
    expect(h.send).toHaveBeenCalledWith("http://ingest.test/jobs/WebAnimationContainer/timeline%3Ae1", { method: "GET" }, ENDS_AT);
  });

  // The transport already sent the call three times; a container that still could not start fails the run.
  it("throws on 503, carrying the status, like any other refusal", async () => {
    h.send.mockResolvedValueOnce(new Response(null, { status: 503 }));
    const err: unknown = await creationJobs.submit(request, ENDS_AT).catch((thrown: unknown) => thrown);
    expect(err).toBeInstanceOf(WebAnimationJobError);
    expect((err as WebAnimationJobError).status).toBe(503);
  });

  it("throws on a report this side cannot read", async () => {
    h.send.mockResolvedValueOnce(new Response(JSON.stringify({ state: "bored" }), { status: 200 }));
    const err: unknown = await creationJobs.read("timeline:e1", ENDS_AT).catch((thrown: unknown) => thrown);
    expect(err).toBeInstanceOf(WebAnimationJobError);
    expect((err as WebAnimationJobError).status).toBe(200);
  });

  it("reads a 410 on submit as the report of a job cancelled before any submit", async () => {
    h.send.mockResolvedValueOnce(new Response(null, { status: 410 }));
    expect(await creationJobs.submit(request, ENDS_AT)).toEqual({
      kind: "report",
      report: { state: "cancelled_before_submit", phase: null, steps: [], calls: [], container: null, outputs: [], failureReason: null },
    });
    expect(h.send).toHaveBeenCalledWith("http://ingest.test/jobs", { method: "POST", body: JSON.stringify({ jobId: "timeline:e1" }) }, ENDS_AT);
  });
});
