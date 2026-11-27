// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The pk_ instance: reading an audio object's waveform (inner#2072 design 4.6, F10).
 *
 * Every place on Cloudflare that finishes an audio object starts one. It
 * reads the peaks once and stores them beside the audio, then writes a
 * `peaks_ready` message nobody waits on; the worker service's pull loop tells
 * every Project using the audio, so a page drawing it reads the peaks again.
 * A read that still fails after its tries writes nothing.
 */

import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep } from "cloudflare:workers";

import { peaksKeyFor } from "@breatic/shared";
import type { Env } from "@ingest/index.js";
import { noteFailure } from "@ingest/error-monitoring.js";
import { readMediaAtEdge } from "@ingest/media-read.js";
import { peaksOutcome } from "@ingest/stored-finish.js";
import { announceStep, deadlineStep, STEP_RETRIES, untilDeadline } from "@ingest/workflows/steps.js";

/** The audio object to read. */
export interface PeaksParams {
  storageKey: string;
  contentType: string;
  /**
   * The task budget (`default_budget_ms`, inner#1367). No task row stands
   * behind the read, so it is held to its own start plus this, not to the
   * deadline of whoever started it.
   */
  budgetMs: number;
}

/**
 * Run a pk_ instance.
 * @param env - The bindings.
 * @param event - The instance's params.
 * @param step - The step API.
 * @returns What became of the peaks.
 * @throws {Error} When the message still cannot be written after its tries,
 *   so the instance errors (F10).
 */
export async function runPeaks(
  env: Env,
  event: Readonly<WorkflowEvent<PeaksParams>>,
  step: WorkflowStep,
): Promise<string> {
  const { storageKey, contentType, budgetMs } = event.payload;
  const deadlineAt = await deadlineStep(step, "deadline", budgetMs);
  let outcome: string;
  try {
    outcome = await step.do("peaks", { retries: STEP_RETRIES, timeout: untilDeadline(deadlineAt) }, async () => {
      if ((await env.BUCKET.head(peaksKeyFor(storageKey))) !== null) return "existing";
      const read = await readMediaAtEdge(env, {
        storageKey,
        contentType,
        wantCover: false,
        wantPeaks: true,
        deadlineAt,
      });
      const settled = await peaksOutcome(env, storageKey, false, read);
      if (settled === "failed") throw new Error("peaks_read_failed");
      return settled;
    });
  } catch (err) {
    noteFailure("ingest_peaks_failed", { storageKey, instanceId: event.instanceId }, err);
    return "failed";
  }
  // Audio with no sound leaves no peaks file, so there is nothing to draw.
  if (outcome === "none") return outcome;
  await announceStep(step, env, {
    instanceId: event.instanceId,
    body: { kind: "peaks_ready", objectId: storageKey, source: event.instanceId, status: "done" },
  });
  return outcome;
}

/** The pk_ Workflow class wrangler binds as `PEAKS_WORKFLOW`. */
export class PeaksWorkflow extends WorkflowEntrypoint<Env, PeaksParams> {
  /**
   * Run one instance.
   * @param event - Its params.
   * @param step - The step API.
   * @returns What became of the peaks.
   * @throws {Error} When the message cannot be written.
   */
  async run(event: Readonly<WorkflowEvent<PeaksParams>>, step: WorkflowStep): Promise<string> {
    return runPeaks(this.env, event, step);
  }
}
