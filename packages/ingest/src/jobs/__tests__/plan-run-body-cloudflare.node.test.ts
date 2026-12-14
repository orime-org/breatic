// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The run body a Cloudflare mini-tool container is handed stays as today
 * (inner#2181 design 4.7.3 "Cloudflare 的请求体不变"; test spec CF-02, a guard
 * that passes on today's code).
 *
 * Another platform's runner may turn a run body's addresses into presigned
 * reads and part-write targets; on Cloudflare every input is one `http://r2.local/<key>?attempt=<attemptId>`,
 * every output one write address of the same form, the report goes to
 * `http://jobs.local/report?attempt=<attemptId>`, and no part-write field
 * appears. The container base is the same stand-in `plan-container.node.test.ts`
 * uses: no image runs.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MiniToolPlanJobRequest } from "@breatic/shared";
import type * as announcerModule from "@ingest/completions/source-announcer.js";
import { MiniToolContainerStd1, type MiniToolEnv } from "@ingest/jobs/mini-tool-container.js";

const runtime = vi.hoisted(() => ({ sent: [] as Request[] }));

// The container modules load the Workflows step helpers, which import the workerd-only `cloudflare:workflows`.
vi.mock("cloudflare:workflows", () => ({ NonRetryableError: class NonRetryableError extends Error {} }));
vi.mock("@ingest/completions/source-announcer.js", async (importOriginal) => ({
  ...(await importOriginal<typeof announcerModule>()),
  announceChange: vi.fn(async () => true),
}));
vi.mock("@cloudflare/containers", () => ({
  Container: class {
    constructor(readonly ctx: unknown, readonly env: unknown) {}
    async start(): Promise<void> {
      (this.ctx as { container: { running: boolean } }).container.running = true;
    }
    async destroy(): Promise<void> {}
    async setOutboundByHosts(): Promise<void> {}
    async schedule(): Promise<void> {}
    deleteSchedules(): void {}
    async containerFetch(request: Request): Promise<Response> {
      runtime.sent.push(request);
      return new Response(null, { status: 202 });
    }
  },
}));

const NOW = 1_700_000_000_000;
const FRAME = {
  kind: "frame",
  grid: { fps: { numerator: 25, denominator: 1 }, gridStart: { numerator: 0, denominator: 1 }, frameCount: 50, realFrameCount: 50 },
  source: { kind: "original", keyframes: { earliestKeyframeTime: 0, maxKeyframeInterval: 1, allKeyframes: false } },
  frameIndex: 30,
  target: { width: 32, height: 18, colorMatrix: "bt709", toneMap: "none", pngBitDepth: 8, alpha: "none" },
} as const;
const PLAN: MiniToolPlanJobRequest = {
  limits: { probeStdoutBytes: 1048576, analysisStdoutBytes: 1048576, stderrTailBytes: 8192 },
  schemaVersion: 2, jobId: "plan-cf02", containerClass: "MiniToolContainerStd1", deadlineAt: NOW + 7_200_000, waiter: { queue: "tasks", jobId: "plan-run" },
  inputs: [{ inputId: "20000000-0000-4000-8000-000000000001", storageKey: "fixtures/source-a.mp4" }],
  outputs: [
    { outputIndex: 0, storageKey: "results/T/o00.png", contentType: "image/png", coverKey: "results/T/o00.cover.png", recipe: { ...FRAME, inputId: "20000000-0000-4000-8000-000000000001" } },
  ],
} as unknown as MiniToolPlanJobRequest;

/**
 * A planned job's object over in-memory storage.
 * @returns It.
 */
function owner(): MiniToolContainerStd1 {
  const storage = new Map<string, unknown>();
  const ctx = {
    id: { toString: () => "cf02-object" }, container: { running: false },
    storage: {
      get: async (key: string) => storage.get(key),
      put: async (key: string, value: unknown) => void storage.set(key, value),
      delete: async (key: string) => storage.delete(key),
      transaction: async (callback: (transaction: unknown) => Promise<unknown>) =>
        callback({ get: async (key: string) => storage.get(key), put: async (key: string, value: unknown) => void storage.set(key, value) }),
    },
  };
  return new MiniToolContainerStd1(ctx as unknown as ConstructorParameters<typeof MiniToolContainerStd1>[0], {} as MiniToolEnv);
}

beforeEach(() => {
  vi.spyOn(Date, "now").mockReturnValue(NOW);
  runtime.sent.length = 0;
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("CF-02: the Cloudflare planned run body", () => {
  it("hands each input and output one r2.local address bound to the attempt, and the report one jobs.local address", async () => {
    await owner().submit(PLAN);
    const sent = await runtime.sent[0]!.json<{
      attemptId: string;
      inputs: Record<string, unknown>[];
      outputs: Record<string, unknown>[];
      reportUrl: string;
    }>();
    const attempt = encodeURIComponent(sent.attemptId);
    expect(sent.inputs).toEqual([{ inputId: PLAN.inputs[0]!.inputId, url: `http://r2.local/fixtures/source-a.mp4?attempt=${attempt}` }]);
    expect(sent.outputs).toHaveLength(1);
    expect(Object.keys(sent.outputs[0]!).sort()).toEqual(["contentType", "coverUrl", "key", "outputIndex", "recipe", "url"]);
    expect(sent.outputs[0]).toMatchObject({
      url: `http://r2.local/results/T/o00.png?attempt=${attempt}`,
      coverUrl: `http://r2.local/results/T/o00.cover.png?attempt=${attempt}`,
    });
    expect(sent.reportUrl).toBe(`http://jobs.local/report?attempt=${attempt}`);
    expect(JSON.stringify(sent)).not.toMatch(/"parts"|partSize|\/attempts\//);
  });
});
