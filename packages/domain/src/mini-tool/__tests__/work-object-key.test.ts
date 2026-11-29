// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * inner#2048 execution design §12.4 中间对象 key row: a container step's work object a model reads ends in its file
 * extension (WaveSpeed's VACE reads the type from the link's end), so `workObjectKeyOf`, which the run's and the
 * analysis's ends use to register in-flight work objects for reclaim, names such a key as well as the bare one.
 */
import { describe, expect, it } from "vitest";
import { videoPresentationWorkKeyFor, type MiniToolPlanJobRequest } from "@breatic/shared";
import { workObjectKeyOf } from "@domain/mini-tool/execution.service.js";

const SOURCE = "video/2026-11-28/source.mp4";
const JOB = "00000000-0000-4000-8000-000000000001:window:0:a1";

/**
 * A job request with one output under a key; only the job id and the output keys are read.
 * @param storageKey - The output's key.
 * @returns The request.
 */
function requestWriting(storageKey: string): MiniToolPlanJobRequest {
  return { jobId: JOB, outputs: [{ outputIndex: 0, storageKey }] } as unknown as MiniToolPlanJobRequest;
}

describe("workObjectKeyOf names a work object under its file extension (§12.4 中间对象 key)", () => {
  const bare = videoPresentationWorkKeyFor(SOURCE, JOB);

  it.each([".mp4", ".png"])("WK01 names the work key ending in %s", (extension) => {
    expect(workObjectKeyOf(requestWriting(`${bare}${extension}`), SOURCE)).toBe(`${bare}${extension}`);
  });

  it("WK02 still names the bare work key", () => {
    expect(workObjectKeyOf(requestWriting(bare), SOURCE)).toBe(bare);
  });

  it("WK03 names nothing for a job that writes a run's output under its own key", () => {
    expect(workObjectKeyOf(requestWriting("video/2026-11-28/output.mp4"), SOURCE)).toBeNull();
    expect(workObjectKeyOf(requestWriting(`${bare}.mp4.extra`), SOURCE)).toBeNull();
  });
});
