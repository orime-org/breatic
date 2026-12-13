// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * inner#2047 execution design §13.4 阶段计数 row (restore DD rows LipsyncExecutionLayout, plannedStageJobs persons branch;
 * restored SJ06, SJ09 and frame-grid-plan SC05): a lip-sync layout `{ preparation, persons, composite, tracking: { forward,
 * reverse } }` counts prepare, prepare stitch, tracking preparation and its stitch, one `track_join` and one `faces` per person,
 * a clip and a stem per person, the composite chunks and one stitch. It also carries `composite`, so it must not be counted as
 * an erase layout. Read from the mini-tools entry by name so this compiles before the layout exists.
 */
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import * as miniTools from "@shared/mini-tools/index.js";

type Window = { start: number; end: number };
type Stage = { stage: string; jobs: number };
const api = miniTools as unknown as { plannedStageJobs: (layout: unknown) => Stage[] };
const w = (start: number, end: number): Window => ({ start, end });

describe("lip-sync stage job counts (§13.4 阶段计数 row)", () => {
  it("SJ06 two people, one unchunked preparation and one composite chunk need at most four jobs at once", () => {
    const stages = api.plannedStageJobs({ preparation: [w(0, 90)], persons: 2, composite: [w(0, 90)], tracking: { forward: [], reverse: [] } });
    expect(stages).toEqual([{ stage: "prepare", jobs: 1 }, { stage: "track_join", jobs: 2 }, { stage: "faces", jobs: 2 }, { stage: "clip_stem", jobs: 4 }, { stage: "composite", jobs: 1 }, { stage: "stitch", jobs: 1 }]);
    expect(Math.max(...stages.map((stage) => stage.jobs))).toBe(4);
  });

  // Execution design §10.2: prepare:fwd and every reversed chunk of prepare:rev run at once, then the reversed chunks are stitched.
  it("SJ09 prepare:fwd and the reversed clip's chunks are one stage, their stitch the next", () => {
    const tracking = { forward: [w(30, 90)], reverse: [w(0, 11), w(11, 22), w(22, 31)] };
    expect(api.plannedStageJobs({ preparation: [w(0, 90)], persons: 1, composite: [w(0, 90)], tracking })).toEqual([
      { stage: "prepare", jobs: 1 }, { stage: "track_prepare", jobs: 4 }, { stage: "track_prepare_stitch", jobs: 1 }, { stage: "track_join", jobs: 1 },
      { stage: "faces", jobs: 1 }, { stage: "clip_stem", jobs: 2 }, { stage: "composite", jobs: 1 }, { stage: "stitch", jobs: 1 },
    ]);
    const single = api.plannedStageJobs({ preparation: [w(0, 90)], persons: 1, composite: [w(0, 90)], tracking: { forward: [], reverse: [w(0, 31)] } });
    expect(single).toContainEqual({ stage: "track_prepare", jobs: 1 });
    expect(single.map((stage) => stage.stage)).not.toContain("track_prepare_stitch");
  });

  it("SC05 a chunked preparation is stitched before tracking, and two people each join their own track", () => {
    const tracking = { forward: [w(30, 90)], reverse: [w(0, 11), w(11, 22), w(22, 31)] };
    expect(api.plannedStageJobs({ preparation: [w(0, 45), w(45, 90)], persons: 2, composite: [w(0, 45), w(45, 90)], tracking })).toEqual([
      { stage: "prepare", jobs: 2 }, { stage: "prepare_stitch", jobs: 1 }, { stage: "track_prepare", jobs: 4 }, { stage: "track_prepare_stitch", jobs: 1 },
      { stage: "track_join", jobs: 2 }, { stage: "faces", jobs: 2 }, { stage: "clip_stem", jobs: 4 }, { stage: "composite", jobs: 2 }, { stage: "stitch", jobs: 1 },
    ]);
  });

  // The quote and the parallel cap read these counts: every container job of the run is counted once.
  it("SJ12 the stage jobs of a lip-sync layout sum to the jobs it plans (property)", () => {
    const windows = (min: number): fc.Arbitrary<Window[]> => fc.array(fc.nat(1000), { minLength: min, maxLength: 6 }).map((starts) => starts.map((start) => w(start, start + 10)));
    fc.assert(fc.property(windows(1), fc.integer({ min: 1, max: 2 }), windows(1), windows(0), windows(0), (preparation, persons, composite, forward, reverse) => {
      const stages = api.plannedStageJobs({ preparation, persons, composite, tracking: { forward, reverse } });
      const planned = preparation.length + (preparation.length > 1 ? 1 : 0) + forward.length + reverse.length + (reverse.length > 1 ? 1 : 0)
        + persons * 4 + composite.length + 1;
      expect(stages.reduce((sum, stage) => sum + stage.jobs, 0)).toBe(planned);
      expect(stages.map((stage) => stage.stage)).not.toContain("mask");
    }));
  });
});
