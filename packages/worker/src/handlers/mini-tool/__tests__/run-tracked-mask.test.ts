// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The tracked mask analysis after its first final failure (inner#2048 execution design §12.4 "首个失败之后"; frames-split
 * §7.19): each pickup reads every container job and model ticket already opened (`open` false) before it opens anything
 * (`open` true), as `runMiniToolVideoTool` does; once one side has failed for good nothing new opens, so a failed forward
 * SAM3 track sends no reverse track, and a failed forward preparation opens neither the reverse preparation nor any track.
 * The analysis then ends with the failed step's `{ code, message, step }` (§12.3 code table).
 *
 * The range [0, 48) tracked from anchor 24 has both clips: forward [24, 48) and reverse [0, 24]. The container steps
 * (`advanceClip`), the model steps (`advanceGenerate`) and the join job are mocked: a mock answers `UNOPENED` for work that
 * no row holds yet when `open` is false, as the real steps do.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type * as coreModule from "@breatic/core";
import { getMiniToolsConfig } from "@breatic/core";
import type * as domainModule from "@breatic/domain";
import { gradeFailure } from "@breatic/domain";
import type { miniToolAnalysisService } from "@breatic/domain";
import { miniToolAnalysisRecordSchema } from "@breatic/shared/mini-tools";
import { UNOPENED, planReportingEnd } from "@worker/handlers/mini-tool/advance-plan-job.js";
import { resumeAtFor } from "@worker/handlers/final-check.js";
import type { TrackedMaskFailed } from "@worker/handlers/mini-tool/model-steps.js";
import { StillRunning } from "@worker/handlers/still-running.js";
import { FROZEN_PRESENTATION } from "./frozen-presentation.js";

const h = vi.hoisted(() => ({ clip: vi.fn(), generate: vi.fn(), join: vi.fn(), list: vi.fn() }));
vi.mock("@breatic/core", async (original) => {
  const actual = await original<typeof coreModule>();
  return { ...actual, getStorageAdapter: async () => ({ publicUrl: (key: string) => `https://assets.test.invalid/${key}` }) };
});
vi.mock("@breatic/domain", async (original) => {
  const actual = await original<typeof domainModule>();
  return { ...actual, upstreamStepRepo: { ...actual.upstreamStepRepo, listSteps: h.list } };
});
vi.mock("@worker/handlers/mini-tool/model-steps.js", async (original) => ({ ...await original<Record<string, unknown>>(), advanceGenerate: h.generate }));
vi.mock("@worker/handlers/mini-tool/container-steps.js", async (original) => ({ ...await original<Record<string, unknown>>(), advanceClip: h.clip }));
vi.mock("@worker/handlers/mini-tool/run-container-analysis.js", async (original) => ({ ...await original<Record<string, unknown>>(), advanceAnalysisJob: h.join }));

import { runMiniToolTrackedMaskAnalysis } from "@worker/handlers/mini-tool/run-tracked-mask.js";

const TASK = "10000000-0000-4000-8000-000000000051";
const DEADLINE = Date.now() + 3_600_000;
const FORWARD_READY = { key: "work/prepare-fwd" };
const REVERSE_READY = { key: "work/prepare-rev" };

/** A clip step as the runner hands it to `advanceClip`. */
interface Clip { order: "forward" | "reverse" }
/** A model step as the runner hands it to `advanceGenerate`; the forward track is item 0, the reverse item 1. */
interface Track { itemIndex: number }

/**
 * The accepted tracked mask analysis on the frozen 96-frame version.
 * @returns The execution.
 * @throws {Error} When the fixture is invalid.
 */
function execution(): miniToolAnalysisService.MiniToolAnalysisExecution {
  const binding = { assetId: "40000000-0000-4000-8000-000000000051", contentHash: "b".repeat(64), canonicalURL: "https://assets.test.invalid/original.mp4",
    kind: "video", mediaInfo: { width: 320, height: 180, duration: 3.84, mimeType: "video/mp4" } };
  const analysisInput = { schemaVersion: 1, kind: "tracked_mask", sourceURL: binding.canonicalURL,
    profile: { id: "sam3-video-rle", version: "1", weightsHash: null, params: {} }, anchor: { frameIndex: 24 }, range: { start: 0, end: 48 },
    region: { box: { x: 0.1, y: 0.1, width: 0.2, height: 0.3 }, points: [] }, trackingPrompt: "the dog" };
  const record = miniToolAnalysisRecordSchema.parse({ schemaVersion: 1, draftId: "20000000-0000-4000-8000-000000000051",
    revision: "30000000-0000-4000-8000-000000000051", analysisRunId: TASK, acceptedAt: "2026-11-27T01:02:03.123456Z", kind: "tracked_mask",
    inputFingerprint: "a".repeat(64), binding, analysisInput, status: "running", result: null, error: null, usage: [], artifactUnavailable: false });
  return { record,
    context: { taskId: TASK, userId: "50000000-0000-4000-8000-000000000051", projectId: "60000000-0000-4000-8000-000000000051",
      spaceId: "70000000-0000-4000-8000-000000000051", hostNodeId: "80000000-0000-4000-8000-000000000051" },
    params: { sourceKey: "original/source.mp4", requestFingerprint: "c".repeat(64), credits: 0, analysis: {
      schemaVersion: 1, analysisRunId: TASK, projectId: "60000000-0000-4000-8000-000000000051", spaceId: "70000000-0000-4000-8000-000000000051",
      hostNodeId: "80000000-0000-4000-8000-000000000051", draftId: record.draftId, revision: record.revision, kind: "tracked_mask",
      source: { nodeId: "80000000-0000-4000-8000-000000000051", canonicalURL: binding.canonicalURL, mediaInfo: binding.mediaInfo },
      binding: record.binding, analysisInput: record.analysisInput, inputFingerprint: record.inputFingerprint, ...FROZEN_PRESENTATION, chargeTo: "user",
      route: { mode: "upstream", upstream: "wavespeed" },
    } } } as unknown as miniToolAnalysisService.MiniToolAnalysisExecution;
}

/**
 * The calls one mock received with `open` true for the given side.
 * @param mock - `advanceClip` or `advanceGenerate`.
 * @param side - Which side's calls to keep.
 * @returns The calls.
 */
function opened(mock: ReturnType<typeof vi.fn>, side: (planned: unknown) => boolean): unknown[][] {
  return mock.mock.calls.filter((call) => side(call[1]) && call.at(-1) === true);
}
const forwardClip = (planned: unknown): boolean => (planned as Clip).order === "forward";
const reverseClip = (planned: unknown): boolean => (planned as Clip).order === "reverse";
const reverseTrack = (planned: unknown): boolean => (planned as Track).itemIndex === 1;

beforeEach(() => {
  vi.resetAllMocks();
  h.list.mockResolvedValue([]);
});

describe("a tracked mask pickup reads before it opens (execution design §12.4; frames-split §7.19)", () => {
  it("TR01 a forward track that failed for good sends no reverse track and ends the analysis with the track's failure", async () => {
    h.clip.mockImplementation(async (_run: unknown, planned: Clip) => (planned.order === "forward" ? FORWARD_READY : REVERSE_READY));
    h.generate.mockImplementation(async (_run: unknown, planned: Track, _user: string, _deadline: number, open: boolean) => {
      if (planned.itemIndex === 0) return { failed: "model_rejected", message: "tracking_rejected" };
      return open ? { key: "rle/rev" } : UNOPENED;
    });
    const thrown = await runMiniToolTrackedMaskAnalysis(execution(), DEADLINE).catch((error: unknown) => error);
    expect((thrown as { failure?: unknown }).failure).toEqual({ code: "model_rejected", message: "tracking_rejected", step: "track" });
    expect(opened(h.generate, reverseTrack)).toEqual([]);
    expect(h.join).not.toHaveBeenCalled();
  });

  it("TR11 a forward track or preparation refused as it opens leaves the reverse one unopened (inner#2177)", async () => {
    h.clip.mockImplementation(async (_run: unknown, planned: Clip) => (planned.order === "forward" ? FORWARD_READY : REVERSE_READY));
    h.generate.mockImplementation(async (_run: unknown, planned: Track, _user: string, _deadline: number, open: boolean) => {
      if (!open) return UNOPENED;
      return planned.itemIndex === 0 ? { failed: "model_rejected", message: "tracking_rejected" } : { key: "rle/rev" };
    });
    await runMiniToolTrackedMaskAnalysis(execution(), DEADLINE).catch(() => undefined);
    expect(opened(h.generate, reverseTrack)).toEqual([]);

    h.clip.mockImplementation(async (_run: unknown, planned: Clip, _deadline: number, open: boolean) => {
      if (!open) return UNOPENED;
      return planned.order === "forward" ? { failed: "tool_failed" } : REVERSE_READY;
    });
    await runMiniToolTrackedMaskAnalysis(execution(), DEADLINE).catch(() => undefined);
    expect(opened(h.clip, reverseClip)).toEqual([]);
  });

  it("TR02 a forward preparation that failed for good opens neither the reverse preparation nor any track", async () => {
    h.clip.mockImplementation(async (_run: unknown, planned: Clip, _deadline: number, open: boolean) => {
      if (planned.order === "forward") return { failed: "tool_failed" };
      return open ? REVERSE_READY : UNOPENED;
    });
    h.generate.mockImplementation(async (_run: unknown, _planned: Track, _user: string, _deadline: number, open: boolean) => (open ? { key: "rle" } : UNOPENED));
    const thrown = await runMiniToolTrackedMaskAnalysis(execution(), DEADLINE).catch((error: unknown) => error);
    expect((thrown as { failure?: unknown }).failure).toEqual({ code: "failed", message: "tool_failed", step: "prepare" });
    expect(opened(h.clip, reverseClip)).toEqual([]);
    expect(opened(h.generate, () => true)).toEqual([]);
    expect(h.join).not.toHaveBeenCalled();
  });

  it("TR10 marks a track's failure as told by its model step, and leaves a preparation's to be told (inner#2417)", async () => {
    h.clip.mockImplementation(async (_run: unknown, planned: Clip) => (planned.order === "forward" ? FORWARD_READY : REVERSE_READY));
    h.generate.mockResolvedValue({ failed: "failed", message: "tool_failed" });
    const track: unknown = await runMiniToolTrackedMaskAnalysis(execution(), DEADLINE).catch((e: unknown) => e);
    expect([(track as TrackedMaskFailed).failure.step, gradeFailure(track).level]).toEqual(["track", "warn"]);
    h.clip.mockResolvedValue({ failed: "tool_failed" });
    const prepare: unknown = await runMiniToolTrackedMaskAnalysis(execution(), DEADLINE).catch((e: unknown) => e);
    expect([(prepare as TrackedMaskFailed).failure.step, gradeFailure(prepare).level]).toEqual(["prepare", "error"]);
  });

  it("TR03 an empty selection the join found ends the analysis with tracking_empty", async () => {
    const { ContainerJobFailed } = await import("@worker/handlers/container/run-container-job.js");
    h.clip.mockImplementation(async (_run: unknown, planned: Clip) => (planned.order === "forward" ? FORWARD_READY : REVERSE_READY));
    h.generate.mockImplementation(async (_run: unknown, planned: Track) => ({ key: planned.itemIndex === 0 ? "rle/fwd" : "rle/rev" }));
    h.join.mockRejectedValue(new ContainerJobFailed("empty_foreground"));
    const thrown = await runMiniToolTrackedMaskAnalysis(execution(), DEADLINE).catch((error: unknown) => error);
    expect((thrown as { failure?: unknown }).failure).toEqual({ code: "empty_foreground", message: "tracking_empty", step: "join" });
  });

  it("TR04 with nothing failed, every side is read first and the unopened work opens in the second pass", async () => {
    h.clip.mockImplementation(async (_run: unknown, planned: Clip) => (planned.order === "forward" ? FORWARD_READY : REVERSE_READY));
    h.generate.mockImplementation(async (_run: unknown, planned: Track, _user: string, _deadline: number, open: boolean) => {
      if (planned.itemIndex === 0) return { key: "rle/fwd" };
      return open ? { key: "rle/rev" } : UNOPENED;
    });
    h.join.mockRejectedValue(new Error("stop at the join"));
    await expect(runMiniToolTrackedMaskAnalysis(execution(), DEADLINE)).rejects.toThrow("stop at the join");
    const reverse = h.generate.mock.calls.filter((call) => reverseTrack(call[1])).map((call) => call.at(-1));
    expect(reverse).toEqual([false, true]);
    // The forward preparation is only ever read in the first pass before anything opens.
    expect(h.clip.mock.calls.filter((call) => forwardClip(call[1]))[0]?.at(-1)).toBe(false);
  });
});

describe("the tracker's route is the one frozen at admission (§12.4)", () => {
  it("TR05 sends every SAM3 track on the analysis's frozen route, not the configured upstream read at pickup", async () => {
    const frozen = { mode: "upstream", upstream: "frozen-upstream" } as const;
    expect(getMiniToolsConfig().model_upstream).not.toBe(frozen.upstream);
    const accepted = execution();
    Reflect.set(accepted.params.analysis, "route", frozen);
    h.clip.mockImplementation(async (_run: unknown, planned: Clip) => (planned.order === "forward" ? FORWARD_READY : REVERSE_READY));
    h.generate.mockImplementation(async (_run: unknown, planned: Track) => ({ key: planned.itemIndex === 0 ? "rle/fwd" : "rle/rev" }));
    h.join.mockRejectedValue(new Error("stop at the join"));
    await expect(runMiniToolTrackedMaskAnalysis(accepted, DEADLINE)).rejects.toThrow("stop at the join");
    const routes = h.generate.mock.calls.map((call) => (call[1] as { route: unknown }).route);
    expect(routes.length).toBeGreaterThan(0);
    for (const route of routes) expect(route).toEqual(frozen);
  });
});

// inner#2048 (ingest completion design 4.15 "一次取件睡到哪"; execution design §12.4 等待 row): no SAM3 call opens while
// either side's preparation still runs, so a container job and a SAM3 call never run side by side; a pickup sleeps to the
// earliest wait on the upstream side (a running SAM3 call's next question), and with none to the final check, where the
// ingest-side waits (a preparation job, a hand-over ft_) are read; their completion messages wake the analysis earlier.
describe("when a tracked mask pickup comes back (ingest completion design 4.15)", () => {
  /** The final check of the analysis's reporting window. */
  const finalCheck = (): number => resumeAtFor(planReportingEnd(DEADLINE), Date.now());

  it("TR06 opens no SAM3 call while one side's preparation still runs, even for the side already prepared", async () => {
    h.clip.mockImplementation(async (_run: unknown, planned: Clip) => {
      if (planned.order === "forward") throw new StillRunning(finalCheck());
      return REVERSE_READY;
    });
    h.generate.mockResolvedValue({ key: "rle" });
    const thrown = await runMiniToolTrackedMaskAnalysis(execution(), DEADLINE).catch((error: unknown) => error);
    expect(h.generate).not.toHaveBeenCalled();
    expect(thrown).toBeInstanceOf(StillRunning);
    expect((thrown as StillRunning).resumeAt).toBe(finalCheck());
    expect(h.join).not.toHaveBeenCalled();
  });

  it("TR07 opens both SAM3 calls once both preparations ended", async () => {
    h.clip.mockImplementation(async (_run: unknown, planned: Clip) => (planned.order === "forward" ? FORWARD_READY : REVERSE_READY));
    h.generate.mockImplementation(async (_run: unknown, _planned: Track, _user: string, _deadline: number, open: boolean) => {
      if (!open) return UNOPENED;
      throw new StillRunning(Date.now() + 3000);
    });
    await runMiniToolTrackedMaskAnalysis(execution(), DEADLINE).catch(() => undefined);
    const openedSides = opened(h.generate, () => true).map((call) => (call[1] as Track).itemIndex).sort();
    expect(openedSides).toEqual([0, 1]);
  });

  it("TR08 sleeps to the earliest upstream wait when one SAM3 call runs at the upstream and the other waits on its ft_", async () => {
    h.clip.mockImplementation(async (_run: unknown, planned: Clip) => (planned.order === "forward" ? FORWARD_READY : REVERSE_READY));
    const askAgainAt = Date.now() + 3000;
    h.generate.mockImplementation(async (_run: unknown, planned: Track) => {
      throw new StillRunning(planned.itemIndex === 0 ? askAgainAt : finalCheck());
    });
    const thrown = await runMiniToolTrackedMaskAnalysis(execution(), DEADLINE).catch((error: unknown) => error);
    expect(thrown).toBeInstanceOf(StillRunning);
    expect((thrown as StillRunning).resumeAt).toBe(askAgainAt);
  });

  it("TR09 sleeps to the final check when no wait is on the upstream side", async () => {
    h.clip.mockImplementation(async (_run: unknown, planned: Clip) => (planned.order === "forward" ? FORWARD_READY : REVERSE_READY));
    h.generate.mockImplementation(async (_run: unknown, planned: Track) => {
      if (planned.itemIndex === 0) return { key: "rle/fwd" };
      throw new StillRunning(finalCheck());
    });
    const thrown = await runMiniToolTrackedMaskAnalysis(execution(), DEADLINE).catch((error: unknown) => error);
    expect(thrown).toBeInstanceOf(StillRunning);
    expect((thrown as StillRunning).resumeAt).toBe(finalCheck());
    expect(h.join).not.toHaveBeenCalled();
  });
});
