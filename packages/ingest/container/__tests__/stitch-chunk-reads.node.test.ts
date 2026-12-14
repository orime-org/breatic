// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * A mini tool stitch reads its chunks from storage (inner#2181 design 4.7.5,
 * DD H12; test spec SC-01, SC-05, SC-08). Layer `unit`, no FFmpeg.
 *
 * `servedInputs` (`container/plan-run.ts`), the list of inputs a recipe reads
 * through the loopback reader, is exported for SC-01: it includes a stitch's
 * chunks, which the concat demuxer reads by address, so none is downloaded.
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";

import { editEncode } from "@ingest/container/edit-command.js";
import { servedInputs } from "@ingest/container/plan-run.js";
import type { MiniToolPlanRecipe } from "@shared/upload/mini-tool-plan-types.js";

const CHUNKS = ["10000000-0000-4000-8000-000000000002", "10000000-0000-4000-8000-000000000003", "10000000-0000-4000-8000-000000000004"];
const GRID = { fps: { numerator: 30, denominator: 1 }, gridStart: { numerator: 0, denominator: 1 }, frameCount: 180, realFrameCount: 180 };
const SETTINGS = { crf: 15, preset: "medium", proresProfile: "4444" };
const FPS = { numerator: 30, denominator: 1 };

describe("SC-01: the stitch's chunks are read in place", () => {
  it.each(["edit_h264_intra_8bit_420", "edit_prores"])("an edit stitch of three chunks (%s) reads every chunk through the loopback reader", (profile) => {
    const recipe = {
      kind: "stitch",
      chunks: CHUNKS.map((inputId, at) => ({ inputId, frames: { start: at * 60, end: (at + 1) * 60 } })),
      grid: GRID,
      edit: { profile },
    } as unknown as MiniToolPlanRecipe;
    expect([...servedInputs(recipe)].sort()).toEqual([...CHUNKS].sort());
  });
});

describe("SC-05: ProRes edit chunks are written with their index first", () => {
  it("the ProRes tier muxes MOV with +faststart", () => {
    const { muxer } = editEncode("edit_prores", SETTINGS, FPS);
    expect(muxer).toEqual(expect.arrayContaining(["-f", "mov"]));
    expect(muxer[muxer.indexOf("-movflags") + 1]).toBe("+faststart");
    expect(muxer.indexOf("-movflags")).toBeGreaterThanOrEqual(0);
  });

  it("the H.264 tier's encoder and muxer are today's", () => {
    expect(editEncode("edit_h264_intra_8bit_420", SETTINGS, FPS)).toEqual({
      video: [
        "-c:v", "libx264", "-preset", "medium", "-crf", "15", "-g", "1", "-bf", "0", "-pix_fmt", "yuv420p",
        "-fps_mode", "passthrough", "-enc_time_base:v", "1/30", "-bsf:v", "setts=duration=1",
      ],
      muxer: ["-movflags", "+faststart", "-f", "mp4"],
    });
  });
});

describe("SC-08: the edit file's cap", () => {
  it("config/mini-tools.yaml keeps max_edit_bytes at 16,000,000,000", () => {
    const config = parse(readFileSync(join(__dirname, "../../../../config/mini-tools.yaml"), "utf8")) as { presentation: { max_edit_bytes: number } };
    expect(config.presentation.max_edit_bytes).toBe(16_000_000_000);
  });
});
