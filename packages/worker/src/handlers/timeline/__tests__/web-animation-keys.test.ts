// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * A web-animation execution carries its model keys sealed (#1532 design 4.8, acceptance item 15): the job the worker
 * service submits holds the candidates' keys as `sealedKeys`, sealed with `PROVIDER_KEY_SEAL_SECRET`, one entry per
 * candidate of the Messages plan whose key this process holds; the ingest Worker no longer reads `HARNESS_*`. When no
 * candidate has a key, `NoUpstreamAvailable` names the missing variables and the existing branch of the first pickup
 * settles the execution as `feature_disabled` and logs it.
 *
 * No real Redis / DB / ingest Worker: every dependency is a mock.
 */

import { vi, describe, it, expect, beforeEach } from "vitest";

const h = vi.hoisted(() => ({
  secret: "seal-secret-at-least-32-bytes-long-xxxxx",
  keys: new Map<string, string>(),
  findById: vi.fn(),
  transition: vi.fn(),
  recordSteps: vi.fn(),
  move: vi.fn(),
  messagesPlan: vi.fn(),
  readWebAnimationJob: vi.fn(),
  submitWebAnimationJob: vi.fn(),
  cancelWebAnimationJob: vi.fn(),
  error: vi.fn(),
}));

vi.mock("@breatic/core", () => {
  const getTimelineConfig = () => ({
    web_animation: {
      viewports: { "16:9": { width: 1920, height: 1080 }, "9:16": { width: 1080, height: 1920 }, "1:1": { width: 1080, height: 1080 } },
      model: "deepseek/deepseek-v4.1-flash-1017",
      max_tokens: 32_000,
      call_timeout_ms: 300_000,
      max_package_bytes: 5_000_000,
      font_set_version: 3,
    },
  });
  return {
    db: {},
    getMiniToolsConfig: vi.fn(() => ({})),
    getStorageAdapter: vi.fn(),
    getWorkerConfig: vi.fn(() => ({ lock_duration_ms: 30_000 })),
    getTimelineConfig,
    // As core: the deadline plus twice the job's own call limit plus the report grace.
    webAnimationEndsAt: (deadlineAt: number, callTimeoutMs: number): number => deadlineAt + 2 * callTimeoutMs + 10_000,
    ObjectMissing: class ObjectMissing extends Error {},
    ObjectTooLarge: class ObjectTooLarge extends Error {},
    timelineExecutionRepo: { findById: h.findById, transition: h.transition, recordSteps: h.recordSteps },
    env: { PROVIDER_KEY_SEAL_SECRET: h.secret },
    logger: { info: vi.fn(), warn: vi.fn(), error: h.error, debug: vi.fn() },
  };
});
vi.mock("@breatic/domain", async () => ({
  // The real wake-up time, driven by the config mock above.
  ...(await import("@domain/agent/completion-waits.js")),
  containerCostUsd: vi.fn(),
  createUsageRecorder: vi.fn(),
  creditLotService: {},
  handOffLookups: vi.fn(),
  provider: () => ({ llm: { messagesPlan: h.messagesPlan }, keyOf: (keyEnv: string) => h.keys.get(keyEnv) }),
  sumCreditsByOperationKeys: vi.fn(),
  timelineOperationKey: (executionId: string) => `timeline:${executionId}`,
  toChargeCredits: (credits: number) => credits,
  webAnimationSourceRepo: {},
}));
vi.mock("@worker/handlers/timeline/timeline-transition.js", () => ({ move: h.move }));
vi.mock("@worker/handlers/timeline/web-animation-ingest.js", () => ({
  readWebAnimationJob: h.readWebAnimationJob,
  submitWebAnimationJob: h.submitWebAnimationJob,
  cancelWebAnimationJob: h.cancelWebAnimationJob,
}));

import type { Job } from "bullmq";
import { openProviderKeys } from "@breatic/shared";
import { WebAnimationJobError } from "@breatic/shared/web-animation-job";

import { runTimelineExecution } from "@worker/handlers/timeline/web-animation-execution.js";

const SECRET = h.secret;
const NOW = 1_700_000_000_000;
const EXECUTION_ID = "0198f0c2-1a2b-7c3d-8e4f-5a6b7c8d9e0f";
const PLAN = {
  model: "deepseek/deepseek-v4.1-flash-1017",
  candidates: [
    { upstream: "openrouter", kind: "openrouter", baseUrl: "https://openrouter.ai/api", vendorModel: "deepseek/v4.1-flash", keyEnv: "OPENROUTER_API_KEY" },
    { upstream: "deepseek", kind: "anthropic", baseUrl: "https://api.deepseek.com/anthropic", vendorModel: "deepseek-v4.1-flash", keyEnv: "DEEPSEEK_API_KEY" },
  ],
};

/** A queued execution the user just created. */
const ROW = {
  id: EXECUTION_ID,
  projectId: "0198f0c2-1a2b-7c3d-8e4f-5a6b7c8d9e01",
  spaceId: "0198f0c2-1a2b-7c3d-8e4f-5a6b7c8d9e02",
  status: "queued",
  fence: 1,
  deadlineAt: new Date(NOW + 7_200_000).toISOString(),
  steps: [],
  input: { prompt: "A red square slides in", engine: "deepseek", aspect: "16:9", durationSeconds: 4, fps: { num: 24, den: 1 } },
};

/**
 * The execution's job as the timeline queue hands it over.
 * @returns The job.
 */
function jobOf(): Job {
  return { id: EXECUTION_ID, data: { executionId: EXECUTION_ID }, moveToDelayed: vi.fn() } as unknown as Job;
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(Date, "now").mockReturnValue(NOW);
  h.keys.clear();
  h.findById.mockResolvedValue(ROW);
  h.move.mockImplementation(async (row: Record<string, unknown>, event: { type: string }) => ({
    applied: true,
    row: { ...row, status: event.type === "claim" ? "running" : "failed" },
  }));
  h.recordSteps.mockResolvedValue(true);
  h.messagesPlan.mockReturnValue(PLAN);
  h.readWebAnimationJob.mockResolvedValue({ kind: "missing" });
  h.submitWebAnimationJob.mockRejectedValue(new WebAnimationJobError(503, "submit"));
});

describe("the keys a web-animation execution carries", () => {
  it("submits its job with the candidates' keys sealed, one entry per candidate whose key this process holds", async () => {
    h.keys.set("DEEPSEEK_API_KEY", "ds-key");

    await runTimelineExecution(jobOf(), "lock").catch(() => undefined);

    expect(h.submitWebAnimationJob).toHaveBeenCalledOnce();
    const [request] = h.submitWebAnimationJob.mock.calls[0]! as [{ sealedKeys?: string }];
    expect(typeof request.sealedKeys).toBe("string");
    expect(request.sealedKeys).not.toContain("ds-key");
    await expect(openProviderKeys(request.sealedKeys!, SECRET)).resolves.toEqual({
      ok: true,
      entries: [{ owner: "deployment", upstream: "deepseek", keyEnv: "DEEPSEEK_API_KEY", key: "ds-key" }],
    });
  });

  it("settles as feature_disabled, logging the missing variables, when no candidate has a key", async () => {
    await runTimelineExecution(jobOf(), "lock").catch(() => undefined);

    expect(h.submitWebAnimationJob).not.toHaveBeenCalled();
    expect(h.move).toHaveBeenCalledWith(expect.objectContaining({ id: EXECUTION_ID }), expect.objectContaining({ type: "failure", reason: "feature_disabled" }));
    expect(h.error).toHaveBeenCalledWith(
      expect.objectContaining({
        executionId: EXECUTION_ID,
        reasons: [
          { upstream: "openrouter", kind: "missing_key", envVar: "OPENROUTER_API_KEY" },
          { upstream: "deepseek", kind: "missing_key", envVar: "DEEPSEEK_API_KEY" },
        ],
      }),
      "timeline_model_not_configured",
    );
  });
});
