// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The worker ↔ ingest contract for web-animation jobs (inner#1711 design §3.7): one shape on both sides, so the
 * request, the cancel body and the report cannot drift apart.
 */

import { describe, expect, it } from "vitest";
import { ACCOUNT_KEY_FAILURE_REASONS } from "../../types/task-failure.js";

import {
  JOB_KEY_FAILURE_REASONS, WEB_ANIMATION_CONTAINER_CLASS, webAnimationJobCancelSchema,
  webAnimationJobReportSchema, webAnimationJobRequestSchema,
} from "../web-animation-job.js";

const request = {
  containerClass: "WebAnimationContainer" as const,
  jobId: "timeline:40000000-0000-4000-8000-000000000001",
  deadlineAt: 1794040000000,
  prompt: "A red square slides from left to right",
  viewport: { width: 1920, height: 1080 },
  fps: { num: 24, den: 1 },
  durationFrames: 96,
  packageKey: "web-animation/p/40000000-0000-4000-8000-000000000001/index.html",
  manifestKey: "web-animation/p/40000000-0000-4000-8000-000000000001/manifest.json",
  fontSetVersion: 1,
  maxPackageBytes: 5_000_000,
  maxTokens: 32_000,
  callTimeoutMs: 300_000,
  model: "deepseek/deepseek-v4.1-flash-1017",
  waiter: { queue: "timeline", jobId: "40000000-0000-4000-8000-000000000001" },
  messagesPlan: {
    model: "deepseek/deepseek-v4.1-flash-1017",
    candidates: [
      { upstream: "openrouter", kind: "openrouter", baseUrl: "https://openrouter.ai/api/v1", vendorModel: "deepseek/deepseek-v4.1-flash-1017", keyEnv: "OPENROUTER_API_KEY" },
      { upstream: "deepseek", kind: "deepseek", baseUrl: "https://api.deepseek.com/anthropic", vendorModel: "deepseek-v4.1-flash", keyEnv: "DEEPSEEK_API_KEY", prices: [{ input: 0.27, output: 1.1 }] },
    ],
  },
};

const call = {
  seq: 1,
  upstream: "openrouter",
  messageId: "gen-123",
  tokens: { input: 11785, output: 202, reasoning: 148, cacheRead: 0 },
  cost: { state: "known", usd: 0.0037779, source: "reported" },
  outcome: "completed" as const,
};

/** A call as a Worker deployed before the plan reports it. */
const legacyCall = {
  seq: 1,
  generationId: "gen-123",
  tokens: { input: 11785, output: 202, reasoning: 148, cacheRead: 0 },
  costUsd: 0.0037779,
  outcome: "completed" as const,
};

describe("webAnimationJobReportSchema: the upstream a failure names (inner#1953)", () => {
  const failed = { state: "failed", phase: null, steps: [], calls: [], container: null, outputs: [], failureReason: "account_key_missing" };

  it("carries the upstream a refused key read named, and reads a report without one", () => {
    expect(webAnimationJobReportSchema.parse({ ...failed, failureUpstream: "openrouter" }).failureUpstream).toBe("openrouter");
    expect(webAnimationJobReportSchema.parse(failed).failureUpstream).toBeUndefined();
    expect(webAnimationJobReportSchema.parse({ ...failed, failureUpstream: null }).failureUpstream).toBeNull();
  });

  it("carries why the upstream refused the payer's own key, and refuses a reason it does not know", () => {
    const keyFailed = { ...failed, failureReason: "account_key_failed", failureUpstream: "openrouter" };
    expect(webAnimationJobReportSchema.parse({ ...keyFailed, failureKeyReason: "no_balance" }).failureKeyReason).toBe("no_balance");
    expect(webAnimationJobReportSchema.parse(keyFailed).failureKeyReason).toBeUndefined();
    expect(webAnimationJobReportSchema.safeParse({ ...keyFailed, failureKeyReason: "bored" }).success).toBe(false);
  });

  it("keeps a plan made on the payer's own keys marked as such, so the relay never reads it as ours", () => {
    const plan = { ...request.messagesPlan, keysOwner: "account" };
    expect(webAnimationJobRequestSchema.parse({ ...request, messagesPlan: plan }).messagesPlan).toMatchObject({ keysOwner: "account" });
  });
});

describe("webAnimationJobRequestSchema", () => {
  it("accepts the request the worker builds", () => {
    expect(webAnimationJobRequestSchema.parse(request)).toEqual(request);
  });

  it("names the container class the job routes dispatch on", () => {
    expect(WEB_ANIMATION_CONTAINER_CLASS).toBe("WebAnimationContainer");
    expect(webAnimationJobRequestSchema.safeParse({ ...request, containerClass: "MiniToolContainerStd1" }).success).toBe(false);
  });

  it("carries no spend ceiling: a run is bounded by its deadline and one model call at a time", () => {
    expect(webAnimationJobRequestSchema.parse({ ...request, costCeilingUsd: 0.5 })).toEqual(request);
  });

  it("requires every limit the ingest Worker cannot read from yaml", () => {
    for (const field of ["maxPackageBytes", "maxTokens", "callTimeoutMs", "fontSetVersion", "model"] as const) {
      const { [field]: _dropped, ...rest } = request;
      expect(webAnimationJobRequestSchema.safeParse(rest).success, field).toBe(false);
    }
  });

  it("requires the waiter its messages wake (inner#2072)", () => {
    const { waiter: _dropped, ...rest } = request;
    expect(webAnimationJobRequestSchema.safeParse(rest).success).toBe(false);
  });

  it("carries the keys of its model calls only sealed (inner#1953)", () => {
    const sealed = "eyJhbGciOiJSU0EtT0FFUC0yNTYiLCJlbmMiOiJBMjU2R0NNIn0.a.b.c.d";
    expect(webAnimationJobRequestSchema.parse({ ...request, sealedKeys: sealed }).sealedKeys).toBe(sealed);
    expect(webAnimationJobRequestSchema.parse(request).sealedKeys).toBeUndefined();
    expect(webAnimationJobRequestSchema.safeParse({ ...request, sealedKeys: "" }).success).toBe(false);
  });

  it("carries the plan of where its model calls go", () => {
    const { messagesPlan } = webAnimationJobRequestSchema.parse(request);
    expect(messagesPlan).toEqual(request.messagesPlan);
  });

  it("reads a request without a plan, which a backend deployed before the plan submitted", () => {
    const { messagesPlan: _plan, ...legacy } = request;
    expect(webAnimationJobRequestSchema.parse(legacy).messagesPlan).toBeUndefined();
  });

  it("reads a direct upstream's prices back with their keys sorted at every depth, as jsonb returns them in another order", () => {
    const shuffled = { output: 1.1, input: 0.27, off_peak: { holidays: [], factor: 0.5, peak_utc: [{ to: "16:30", from: "00:30", days: [1] }] } };
    const plan = { ...request.messagesPlan, candidates: [{ ...request.messagesPlan.candidates[1]!, prices: [shuffled] }] };
    const [entry] = webAnimationJobRequestSchema.parse({ ...request, messagesPlan: plan }).messagesPlan!.candidates[0]!.prices!;
    expect(JSON.stringify(entry)).toBe(JSON.stringify({
      input: 0.27, off_peak: { factor: 0.5, holidays: [], peak_utc: [{ days: [1], from: "00:30", to: "16:30" }] }, output: 1.1,
    }));
  });

  it("keeps a candidate's top-up fee, which the relay rates that upstream's charges with", () => {
    const plan = { ...request.messagesPlan, candidates: [{ ...request.messagesPlan.candidates[0]!, fee: 0.055 }] };
    expect(webAnimationJobRequestSchema.parse({ ...request, messagesPlan: plan }).messagesPlan!.candidates[0]!.fee).toBe(0.055);
  });

  it("refuses a negative top-up fee", () => {
    const plan = { ...request.messagesPlan, candidates: [{ ...request.messagesPlan.candidates[0]!, fee: -0.1 }] };
    expect(webAnimationJobRequestSchema.safeParse({ ...request, messagesPlan: plan }).success).toBe(false);
  });

  it("reads a gateway candidate's routing back with its keys sorted, so a resubmit sends the same bytes (inner#2217)", () => {
    const provider = { sort: "price", ignore: ["open-inference"], quantizations: ["fp8", "unknown"] };
    const plan = { ...request.messagesPlan, candidates: [{ ...request.messagesPlan.candidates[1]!, provider }] };
    const read = webAnimationJobRequestSchema.parse({ ...request, messagesPlan: plan }).messagesPlan!.candidates[0]!.provider;
    expect(JSON.stringify(read)).toBe(JSON.stringify({ ignore: ["open-inference"], quantizations: ["fp8", "unknown"], sort: "price" }));
  });

  it("refuses a plan with no candidate or a candidate missing its key variable", () => {
    expect(webAnimationJobRequestSchema.safeParse({ ...request, messagesPlan: { ...request.messagesPlan, candidates: [] } }).success).toBe(false);
    const { keyEnv: _key, ...keyless } = request.messagesPlan.candidates[0]!;
    expect(webAnimationJobRequestSchema.safeParse({ ...request, messagesPlan: { ...request.messagesPlan, candidates: [keyless] } }).success).toBe(false);
  });

  it("keeps package and manifest under the private web-animation prefix", () => {
    expect(webAnimationJobRequestSchema.safeParse({ ...request, packageKey: "assets/x/index.html" }).success).toBe(false);
    expect(webAnimationJobRequestSchema.safeParse({ ...request, manifestKey: "transfer/x/manifest.json" }).success).toBe(false);
  });
});

describe("webAnimationJobCancelSchema", () => {
  it("carries the deadline a pre-submit cancel marker lives until", () => {
    expect(webAnimationJobCancelSchema.parse({ deadlineAt: 1794040000000 })).toEqual({ deadlineAt: 1794040000000 });
    expect(webAnimationJobCancelSchema.safeParse({}).success).toBe(false);
  });
});

describe("webAnimationJobReportSchema", () => {
  const report = {
    state: "done" as const,
    phase: "saving" as const,
    steps: [],
    calls: [call],
    container: { wallMs: 42_000, cpuUsec: 9_000_000 },
    outputs: [{ key: request.packageKey, sha256: "a".repeat(64), bytes: 553 }],
    failureReason: null,
  };

  it("accepts a terminal report with its calls and outputs", () => {
    expect(webAnimationJobReportSchema.parse(report)).toEqual(report);
  });

  it("knows every job state, the drain and pre-submit cancel included", () => {
    for (const state of ["running", "stopping", "done", "failed", "cancelled", "expired", "cancelled_before_submit"]) {
      expect(webAnimationJobReportSchema.safeParse({ ...report, state }).success, state).toBe(true);
    }
  });

  it("records how each call ended", () => {
    for (const outcome of ["completed", "upstream_error", "interrupted", "cut_off"]) {
      expect(webAnimationJobReportSchema.safeParse({ ...report, calls: [{ ...call, outcome }] }).success, outcome).toBe(true);
    }
    expect(webAnimationJobReportSchema.safeParse({ ...report, calls: [{ ...call, outcome: "lost" }] }).success).toBe(false);
  });

  it("lets a call no upstream served carry no upstream, id or cost", () => {
    const refused = { seq: 2, upstream: null, messageId: null, tokens: null, cost: null, outcome: "upstream_error" as const };
    expect(webAnimationJobReportSchema.parse({ ...report, calls: [refused] }).calls).toEqual([refused]);
  });

  it("passes a call's cost through as the relay gave it, for the worker to read", () => {
    const pending = { ...call, cost: { state: "pending", lookup: { upstream: "openrouter", generationId: "gen-123" } } };
    expect(webAnimationJobReportSchema.parse({ ...report, calls: [pending] }).calls).toEqual([pending]);
  });

  it("reads a call a Worker deployed before the plan reported without the dollar figure it sent instead of a cost", () => {
    const { generationId: _id, costUsd: _usd, ...rest } = legacyCall;
    expect(webAnimationJobReportSchema.parse({ ...report, calls: [legacyCall] }).calls).toEqual([rest]);
  });
});

describe("the key failure reasons a job report names (inner#1953)", () => {
  it("are the main entry's own, written apart only to keep them out of the chunk the Timeline schemas share", () => {
    expect(JOB_KEY_FAILURE_REASONS).toEqual(ACCOUNT_KEY_FAILURE_REASONS);
  });
});
