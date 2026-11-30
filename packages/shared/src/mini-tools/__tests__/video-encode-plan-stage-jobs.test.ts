// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * inner#1306 test plan §97 item 2 (frames-split §5.4 上限/预算 rows; D11-2, D12-1): the frozen layout in shared
 * `video-encode-plan.ts` is the single input `plannedStageJobs` counts per stage, in execution order, zero-job
 * stages omitted. Admission compares the largest stage with `max_parallel_chunks`. Read from the mini-tools entry by name
 * so this compiles before the function exists. Layouts by tool (execution design §12.4, the DD's 「三种 layout 的类型直接表达设计的
 * 阶段」): remove-bg `{ preparation: FrameWindow[] }`, erase `{ preparation: FrameWindow; composite: FrameWindow[] }` (one
 * preparation job), expand `{ windows: number; composite: FrameWindow[] }` (no preparation).
 */
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import * as miniTools from "@shared/mini-tools/index.js";

type Window = { start: number; end: number };
type Stage = { stage: string; jobs: number };
const api = miniTools as unknown as { plannedStageJobs: (layout: unknown) => Stage[] };
const w = (start: number, end: number): Window => ({ start, end });
const max = (stages: Stage[]): number => Math.max(...stages.map((stage) => stage.jobs));

describe("stage job counts of a frozen layout (§97 D12-1)", () => {
  it("SJ01 frames/split: encode is batches plus every chunk, stitch one per chunked output", () => {
    const layout = { batches: [[0, 1], [2]], encodes: [{ outputIndex: 3, chunks: [w(0, 10), w(10, 20), w(20, 30)] }, { outputIndex: 4, chunks: [w(0, 5), w(5, 9)] }] };
    expect(api.plannedStageJobs(layout)).toEqual([{ stage: "encode", jobs: 7 }, { stage: "stitch", jobs: 2 }]);
  });

  it("SJ02 frames/split without chunked outputs has no stitch stage", () => {
    expect(api.plannedStageJobs({ batches: [[0, 1, 2]], encodes: [] })).toEqual([{ stage: "encode", jobs: 1 }]);
  });

  // frames-split §5.4 上限 row, execution design §12.4 阶段作业数 row: remove-bg is preparation and its stitch only.
  it("SJ03 remove-bg: prepare per chunk, and one prepare stitch only when the preparation is chunked", () => {
    expect(api.plannedStageJobs({ preparation: [w(0, 50)] })).toEqual([{ stage: "prepare", jobs: 1 }]);
    expect(api.plannedStageJobs({ preparation: [w(0, 50), w(50, 90)] })).toEqual([{ stage: "prepare", jobs: 2 }, { stage: "prepare_stitch", jobs: 1 }]);
  });

  // §5.4: erase prepares its range in one unchunked job, makes its mask (`bria_mask`), composites in chunks, stitches once.
  it("SJ04 erase: one prepare job, one mask job, model_composite per composite chunk, then one stitch", () => {
    expect(api.plannedStageJobs({ preparation: w(0, 60), composite: [w(0, 30), w(30, 60)] }))
      .toEqual([{ stage: "prepare", jobs: 1 }, { stage: "mask", jobs: 1 }, { stage: "model_composite", jobs: 2 }, { stage: "stitch", jobs: 1 }]);
  });

  // §5.4 and §12.4: expand has no preparation; its windows run one after another, each a stage of `model_window` and
  // `model_window_mask`, plus `frame_at` from the second window, so a window stage counts toward the parallel cap.
  it("SJ10 expand: each window its own stage of two jobs, three from the second window, then composite and stitch", () => {
    const stages = api.plannedStageJobs({ windows: 3, composite: [w(0, 40), w(40, 80)] });
    expect(stages).toEqual([
      { stage: "window", jobs: 2 }, { stage: "window", jobs: 3 }, { stage: "window", jobs: 3 },
      { stage: "model_composite", jobs: 2 }, { stage: "stitch", jobs: 1 },
    ]);
    expect(max(stages)).toBe(3);
    expect(api.plannedStageJobs({ windows: 1, composite: [w(0, 40)] }))
      .toEqual([{ stage: "window", jobs: 2 }, { stage: "model_composite", jobs: 1 }, { stage: "stitch", jobs: 1 }]);
  });

  it("SJ11 the stage jobs of an erase or expand layout sum to the jobs it plans (property)", () => {
    const chunks = fc.array(fc.nat(1000), { minLength: 1, maxLength: 6 }).map((starts) => starts.map((start) => w(start, start + 10)));
    fc.assert(fc.property(chunks, fc.integer({ min: 1, max: 30 }), (composite, windows) => {
      const erase = api.plannedStageJobs({ preparation: w(0, 10), composite });
      expect(erase.every((stage) => stage.jobs > 0)).toBe(true);
      expect(erase.reduce((sum, stage) => sum + stage.jobs, 0)).toBe(1 + 1 + composite.length + 1);
      const expand = api.plannedStageJobs({ windows, composite });
      expect(expand.filter((stage) => stage.stage === "window")).toHaveLength(windows);
      expect(expand.reduce((sum, stage) => sum + stage.jobs, 0)).toBe(2 * windows + (windows - 1) + composite.length + 1);
    }), { seed: 120604, numRuns: 100 });
  });

  it("SJ07 a split whose total jobs exceed a cap of four has a largest stage within it", () => {
    const stages = api.plannedStageJobs({ batches: [[0]], encodes: [{ outputIndex: 1, chunks: [w(0, 10), w(10, 20)] }, { outputIndex: 2, chunks: [w(0, 10)] }] });
    expect(stages).toEqual([{ stage: "encode", jobs: 4 }, { stage: "stitch", jobs: 2 }]);
    expect(stages.reduce((sum, stage) => sum + stage.jobs, 0)).toBeGreaterThan(4);
    expect(max(stages)).toBeLessThanOrEqual(4);
  });
});
