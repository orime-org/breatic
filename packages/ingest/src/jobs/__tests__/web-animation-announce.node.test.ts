// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The web-animation job writes a completion message on each change our worker
 * has to see (#1532 design 4.5, acceptance 2): a phase change, the container's
 * final report, the end of the call a stopping job was draining, the
 * deadline, a cancel and the container going away. Each of those transitions
 * carries one more effect, `announce`.
 */

import { describe, expect, it } from "vitest";

import type { WebAnimationJobRequest } from "@shared/upload/web-animation-job.js";
import {
  transitionWebAnimationJob,
  type WebAnimationJobEvent,
  type WebAnimationJobRecord,
} from "@ingest/jobs/web-animation-transition.js";

const T0 = 1_794_000_000_000;

const REQUEST: WebAnimationJobRequest = {
  containerClass: "WebAnimationContainer",
  jobId: "timeline:40000000-0000-4000-8000-000000000001",
  deadlineAt: T0 + 7_200_000,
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
  waiter: { queue: "timeline-execution", jobId: "timeline:40000000-0000-4000-8000-000000000001" },
  sealedKeys: "sealed-keys-test-blob",
};

const SHA = "a".repeat(64);

/**
 * Apply events in order from no record, each a millisecond after the last.
 * @param events - What happened.
 * @returns The record after them.
 */
function after(events: WebAnimationJobEvent[]): WebAnimationJobRecord {
  let record: WebAnimationJobRecord | null = null;
  events.forEach((event, i) => {
    record = transitionWebAnimationJob(record, event, T0 + 1 + i).record;
  });
  if (record === null) throw new Error("the events left no record");
  return record;
}

const running = (): WebAnimationJobRecord => after([{ type: "submit", request: REQUEST }]);

const withOpenCall = (): WebAnimationJobRecord =>
  after([{ type: "submit", request: REQUEST }, { type: "beginModelCall" }]);

const bothWritten: WebAnimationJobEvent[] = [
  { type: "written", key: REQUEST.packageKey, sha256: SHA, bytes: 10 },
  { type: "written", key: REQUEST.manifestKey, sha256: SHA, bytes: 10 },
];

/**
 * The effects of one more event.
 * @param record - The job.
 * @param event - What happened.
 * @returns The effects.
 */
function effectsOf(record: WebAnimationJobRecord, event: WebAnimationJobEvent): string[] {
  return transitionWebAnimationJob(record, event, T0 + 1_000).effects;
}

describe("web-animation transitions that write a completion message", () => {
  it("announces a change of phase", () => {
    expect(effectsOf(running(), { type: "progress", phase: "writing", steps: [] })).toContain("announce");
  });

  it("announces the container's final report", () => {
    const written = after([{ type: "submit", request: REQUEST }, ...bothWritten]);
    expect(effectsOf(written, { type: "finished", ok: true, failureReason: null, cpuUsec: 10 })).toContain("announce");
  });

  it("announces a failed final report", () => {
    expect(effectsOf(running(), { type: "finished", ok: false, failureReason: "boom", cpuUsec: null })).toContain("announce");
  });

  it("announces a cancel, whether it ends the job at once or first drains the open call", () => {
    expect(effectsOf(running(), { type: "cancel", deadlineAt: REQUEST.deadlineAt })).toContain("announce");
    expect(effectsOf(withOpenCall(), { type: "cancel", deadlineAt: REQUEST.deadlineAt })).toContain("announce");
  });

  it("announces the deadline, whether it ends the job at once or first drains the open call", () => {
    expect(effectsOf(running(), { type: "deadline" })).toContain("announce");
    expect(effectsOf(withOpenCall(), { type: "deadline" })).toContain("announce");
  });

  it("announces the end of the call a stopping job was draining, which ends the job", () => {
    const stopping = after([
      { type: "submit", request: REQUEST },
      { type: "beginModelCall" },
      { type: "cancel", deadlineAt: REQUEST.deadlineAt },
    ]);
    expect(stopping.state).toBe("stopping");
    const ended = transitionWebAnimationJob(
      stopping,
      { type: "endModelCall", seq: 1, outcome: "interrupted", upstream: "openrouter", tokens: null, cost: null },
      T0 + 1_000,
    );
    expect(ended.record?.state).toBe("cancelled");
    expect(ended.effects).toContain("announce");
  });

  it("announces the container going away", () => {
    expect(effectsOf(running(), { type: "containerGone" })).toContain("announce");
  });
});
