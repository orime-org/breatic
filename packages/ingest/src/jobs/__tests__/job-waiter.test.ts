// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Container job submissions carry their waiter (inner#2072 design 4.1, 4.5, 4.8;
 * acceptance 1, 2, 15).
 *
 * Every submission names who waits for its completion message, `{queue,
 * jobId}` for our worker's jobs, and the job object writes its messages to
 * that waiter; a submission without one is refused. A web-animation job object
 * is handed its waiter with the job (`web-animation-routes.test.ts`).
 *
 * The pool has no container runtime, so each namespace is a stand-in that
 * records what the route handed the job object.
 */

import { env, createExecutionContext } from "cloudflare:test";
import { describe, expect, it, vi } from "vitest";

import worker from "@ingest/index.js";

const WAITER = { queue: "tasks", jobId: "1234" };

const MINI_TOOL_JOB = {
  jobId: "task:t1",
  containerClass: "MiniToolContainerStd1",
  deadlineAt: Date.now() + 60_000,
  budgetMs: 7_200_000,
  op: "cut",
  params: { range: { start: 0, end: 1 } },
  input: { storageKey: "video/in.mp4" },
  outputs: [{ storageKey: "video/out.mp4", contentType: "video/mp4" }],
};

const WEB_ANIMATION_JOB = {
  containerClass: "WebAnimationContainer",
  jobId: "timeline:40000000-0000-4000-8000-000000000001",
  deadlineAt: Date.now() + 7_200_000,
  prompt: "A red square slides from left to right",
  viewport: { width: 1920, height: 1080 },
  fps: { num: 24, den: 1 },
  durationFrames: 96,
  packageKey: "web-animation/p1/40000000-0000-4000-8000-000000000001/index.html",
  manifestKey: "web-animation/p1/40000000-0000-4000-8000-000000000001/manifest.json",
  fontSetVersion: 1,
  maxPackageBytes: 5_000_000,
  maxTokens: 32_000,
  callTimeoutMs: 300_000,
  model: "deepseek/deepseek-v4.1-flash-1017",
  messagesPlan: {
    model: "deepseek/deepseek-v4.1-flash-1017",
    candidates: [
      {
        upstream: "openrouter",
        kind: "openrouter",
        baseUrl: "https://openrouter.ai/api/v1",
        vendorModel: "deepseek/deepseek-v4.1-flash-1017",
        keyEnv: "OPENROUTER_API_KEY",
      },
    ],
  },
};

const RENDER_JOB = {
  containerClass: "WebAnimationRenderContainer",
  jobId: "timeline:50000000-0000-4000-8000-000000000001",
  deadlineAt: Date.now() + 7_200_000,
  packageKey: "web-animation/p1/40000000-0000-4000-8000-000000000001/index.html",
  fontSetVersion: 1,
  width: 1080,
  height: 1920,
  fps: { num: 24, den: 1 },
  durationFrames: 144,
  quality: "standard",
  videoKey: "generated/2026/11/15/v.mp4",
  coverKey: "generated/2026/11/15/v_cover.png",
};

/** An export's own timeline job, named by its execution id (inner#2072 design 4.8). */
const TIMELINE_WAITER = { queue: "timeline", jobId: "50000000-0000-4000-8000-000000000001" };

const SEALED = "c2VhbGVkLWtleXMtc3RhbmQtaW4";

/**
 * A namespace whose one object records what it was asked to submit.
 * @param answer - What the object's submit answers.
 * @returns The namespace and the recorder.
 */
function standIn(answer: unknown) {
  const submit = vi.fn(async (_job: unknown) => answer);
  const namespace = {
    idFromName: vi.fn((name: string) => ({ name })),
    idFromString: vi.fn((id: string) => ({ id })),
    get: vi.fn(() => ({ submit, report: vi.fn(), cancel: vi.fn() })),
  };
  return { namespace, submit };
}

/**
 * Submit one job to the Worker with our secret.
 * @param bindings - The env to run against.
 * @param body - The job.
 * @returns The response.
 */
async function submitJob(bindings: Record<string, unknown>, body: unknown): Promise<Response> {
  return worker.fetch(
    new Request("https://ingest.example.com/jobs", {
      method: "POST",
      headers: { "x-ingest-secret": env.INGEST_SHARED_SECRET },
      body: JSON.stringify(body),
    }),
    bindings as unknown as typeof env,
    createExecutionContext(),
  );
}

describe("POST /jobs for a mini-tool job", () => {
  it("refuses a job that names no waiter, before the job object is reached", async () => {
    const { namespace, submit } = standIn({ state: "running" });
    const res = await submitJob({ ...env, MINI_TOOL_STD1: namespace }, MINI_TOOL_JOB);

    expect(res.status).toBe(400);
    expect(submit).not.toHaveBeenCalled();
  });

  it("hands the job object the waiter it names", async () => {
    const { namespace, submit } = standIn({ state: "running" });
    const res = await submitJob({ ...env, MINI_TOOL_STD1: namespace }, { ...MINI_TOOL_JOB, waiter: WAITER });

    expect(res.status).toBe(200);
    expect(submit).toHaveBeenCalledWith(expect.objectContaining({ waiter: WAITER }));
  });
});

describe("POST /jobs for a web-animation job", () => {
  const running = { kind: "report", report: { state: "running", phase: null, steps: [], calls: [], container: null, outputs: [], failureReason: null } };

  it("refuses a job that names no waiter, before the job object is reached", async () => {
    const { namespace, submit } = standIn(running);
    const res = await submitJob(
      { ...env, WEB_ANIMATION: namespace },
      { ...WEB_ANIMATION_JOB, sealedKeys: SEALED },
    );

    expect(res.status).toBe(400);
    expect(submit).not.toHaveBeenCalled();
  });
});

describe("POST /jobs for a web-animation render job", () => {
  const running = { kind: "report", report: { state: "running", phase: null, progress: null, container: null, video: null, failureReason: null } };

  it("refuses a render job that names no waiter, before the job object is reached", async () => {
    const { namespace, submit } = standIn(running);
    const res = await submitJob({ ...env, WEB_ANIMATION_RENDER: namespace }, RENDER_JOB);

    expect(res.status).toBe(400);
    expect(submit).not.toHaveBeenCalled();
  });

  it("hands the job object the waiter it names", async () => {
    const { namespace, submit } = standIn(running);
    const res = await submitJob({ ...env, WEB_ANIMATION_RENDER: namespace }, { ...RENDER_JOB, waiter: TIMELINE_WAITER });

    expect(res.status, await res.clone().text()).toBe(200);
    expect(submit).toHaveBeenCalledWith(expect.objectContaining({ waiter: TIMELINE_WAITER }));
  });
});
