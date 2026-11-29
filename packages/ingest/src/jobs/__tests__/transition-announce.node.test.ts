// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The mini-tool job writes a completion message when it ends (inner#2072 design 4.5,
 * acceptance 1): `apply()` entering `done` or `failed`, the container stopping
 * on its own and the deadline each carry one more effect, `announce`. A start
 * the container refused writes none: the worker service already had the 503.
 */

import { describe, expect, it } from "vitest";

import { transition, type JobState } from "@ingest/jobs/transition.js";

/**
 * A job in the given phase.
 * @param phase - Which phase.
 * @param written - Main outputs already written.
 * @returns The state.
 */
function at(phase: JobState["phase"], written: string[] = []): JobState {
  return { phase, attemptId: "att-1", outputs: ["out/a.mp4"], written, startedAt: 1_000, endedAt: null, reason: null };
}

describe("mini-tool transitions that write a completion message", () => {
  it("announces a job that finished done", () => {
    expect(transition(at("running", ["out/a.mp4"]), { type: "reported", ok: true }, 9_000).effects).toContain("announce");
  });

  it("announces a job whose container reported a failure", () => {
    expect(transition(at("running"), { type: "reported", ok: false, reason: "no_audio_track" }, 9_000).effects).toContain(
      "announce",
    );
  });

  it("announces a running job whose container stopped on its own", () => {
    expect(transition(at("running"), { type: "stopped" }, 5_000).effects).toContain("announce");
  });

  it("announces a running job whose container is found gone", () => {
    expect(transition(at("running"), { type: "containerGone" }, 5_000).effects).toContain("announce");
  });

  it("announces a job that reached its deadline", () => {
    expect(transition(at("running"), { type: "expired", attemptId: "att-1" }, 5_000).effects).toContain("announce");
  });
});

describe("which mini-tool transitions write a completion message", () => {
  it("announces exactly the transitions that end a job, and not a refused start or progress", () => {
    const cases: [string, JobState, Parameters<typeof transition>[1]][] = [
      ["refused start", at("starting"), { type: "startFailed" }],
      ["accepted", at("starting"), { type: "accepted" }],
      ["output written", at("running"), { type: "written", key: "out/a.mp4" }],
      ["report after the end", at("done"), { type: "reported", ok: true }],
      ["finished done", at("running", ["out/a.mp4"]), { type: "reported", ok: true }],
      ["container stopped", at("running"), { type: "stopped" }],
    ];
    const announcing = cases
      .filter(([, state, event]) => transition(state, event, 9_000).effects.includes("announce"))
      .map(([name]) => name);
    expect(announcing).toEqual(["finished done", "container stopped"]);
  });
});
