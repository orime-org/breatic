// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * A removal's returned link is a finished answer: pulling it into the output its grant opened starts no new upstream work,
 * so the pull is bounded by the plan's read end (`planReadUntil`), as the erase and expand model steps pull theirs
 * (`pullDerived` in model-steps.ts), and the grant it lands on is opened to last at least that long.
 *
 * The preparation (`advanceAttempts`), the recipes and the model step (`advanceGenerate`) are mocked; the mocked model step
 * runs the step's `beforeSend` and then its `land` with the upstream's link, as the real step does.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type * as coreModule from "@breatic/core";
import type * as domainModule from "@breatic/domain";
import type { AcceptedMiniToolExecution } from "@breatic/domain";
import { planReadUntil } from "@worker/handlers/mini-tool/advance-plan-job.js";
import type { GenerateStep } from "@worker/handlers/mini-tool/model-steps.js";

const h = vi.hoisted(() => ({
  list: vi.fn(), inline: vi.fn(), open: vi.fn(), transfer: vi.fn(), refusal: vi.fn(), attempts: vi.fn(), generate: vi.fn(),
  landed: vi.fn(), unlanded: vi.fn(),
}));
vi.mock("@breatic/core", async (original) => {
  const actual = await original<typeof coreModule>();
  return { ...actual, logger: { ...actual.logger, error: vi.fn(), warn: vi.fn(), info: vi.fn() },
    getStorageAdapter: async () => ({ publicUrl: (key: string) => `https://assets.test.invalid/${key}` }) };
});
vi.mock("@breatic/domain", async (original) => {
  const actual = await original<typeof domainModule>();
  return { ...actual, openContainerOutputs: h.open,
    backendUploadService: { ...actual.backendUploadService, transferUrlToGrant: h.transfer },
    ingestReportService: { ...actual.ingestReportService, ingestReportRefusal: h.refusal },
    upstreamStepRepo: { ...actual.upstreamStepRepo, listSteps: h.list, recordInline: h.inline } };
});
vi.mock("@worker/handlers/mini-tool/container-steps.js", async (original) => ({ ...await original<Record<string, unknown>>(), advanceAttempts: h.attempts }));
vi.mock("@worker/handlers/mini-tool/model-steps.js", async (original) => ({ ...await original<Record<string, unknown>>(),
  advanceGenerate: h.generate, recordLanded: h.landed, recordUnlanded: h.unlanded }));
vi.mock("@worker/handlers/video-presentation-recipes.js", async (original) => ({ ...await original<Record<string, unknown>>(),
  toolInputOf: () => ({ inputs: [] }), modelInputTarget: () => ({}), windowOf: () => ({}), audioRefOf: () => ({}) }));

import { runMiniToolModelTool } from "@worker/handlers/mini-tool/run-model-tools.js";

type Removal = Extract<AcceptedMiniToolExecution, { tool: "video.remove-bg" }>;

const TASK = "10000000-0000-4000-8000-000000000081";
const STEP = "20000000-0000-4000-8000-000000000081";
const USER = "30000000-0000-4000-8000-000000000081";
const LINK = "https://out.example/removed.webm";
// Far enough ahead that the reporting window, not the transport bound, decides the read end.
const DEADLINE = Date.now() + 3_600_000;
const GRANT = { storageKey: "video/out/REMOVE_BG.webm", contentType: "video/webm" };

/**
 * The accepted removal: one preparation chunk, then its one model call.
 * @returns The plan.
 */
function removal(): Removal {
  return {
    tool: "video.remove-bg", taskId: TASK, projectId: "40000000-0000-4000-8000-000000000081", sourceKey: "video/source.mp4",
    model: "bria-video-background-removal", route: { mode: "upstream", upstream: "wavespeed" }, body: {},
    presentations: { source: {} },
    preparation: { containerClass: "MiniToolContainerStd4", limits: { probeStdoutBytes: 1, analysisStdoutBytes: 1, stderrTailBytes: 1 },
      chunkRetries: 1, encode: { crf: 18, preset: "fast" }, chunks: [{ start: 0, end: 10 }] },
  } as unknown as Removal;
}

beforeEach(() => {
  vi.resetAllMocks();
  const output: Record<string, unknown> = {};
  h.list.mockImplementation(async () => [{ id: STEP, taskId: TASK, kind: "generate", output }]);
  h.inline.mockImplementation(async (_step: string, written: Record<string, unknown>) => { Object.assign(output, written); });
  h.open.mockResolvedValue([GRANT]);
  h.transfer.mockResolvedValue({ sha256: "a".repeat(64), sizeBytes: 1024, contentType: "video/webm" });
  h.refusal.mockReturnValue(null);
  h.attempts.mockResolvedValue({ key: "work/prepared.mp4" });
  h.landed.mockImplementation(async (_run: unknown, _planned: unknown, _step: string, object: string) => ({ key: object }));
  h.generate.mockImplementation(async (_run: unknown, planned: GenerateStep) => {
    await planned.beforeSend?.(STEP);
    return planned.land!(LINK, STEP);
  });
});

describe("a removal pulls its returned link until the plan's read end", () => {
  it("RM01 pulls the link with deadlineAt planReadUntil(deadline), into a grant opened to last at least that long", async () => {
    const pickup = await runMiniToolModelTool(removal(), USER, DEADLINE, null);
    expect(pickup.results.get(0)).toEqual({ status: "reported" });
    const readEnd = planReadUntil(DEADLINE);
    expect(h.transfer).toHaveBeenCalledExactlyOnceWith(LINK, expect.objectContaining({ storageKey: GRANT.storageKey, deadlineAt: readEnd }));
    expect(h.open).toHaveBeenCalledTimes(1);
    expect((h.open.mock.calls[0]![0] as { deadlineAt: number }).deadlineAt).toBeGreaterThanOrEqual(readEnd);
  });
});
