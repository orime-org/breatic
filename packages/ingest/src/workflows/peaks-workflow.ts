// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The pk_ instance: reading an audio object's waveform (#1532 design 4.6).
 *
 * Every place on Cloudflare that finishes an audio object starts one. It
 * reads the peaks once and stores them beside the audio; nobody waits on it,
 * so it writes no message, and a browser that finds no peaks file treats the
 * waveform as not there yet.
 */

import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep } from "cloudflare:workers";

import { peaksKeyFor } from "@breatic/shared";
import type { Env } from "@ingest/index.js";
import { noteFailure } from "@ingest/error-monitoring.js";
import { readMediaAtEdge } from "@ingest/media-read.js";
import { peaksOutcome } from "@ingest/stored-finish.js";
import { STEP_RETRIES, untilDeadline } from "@ingest/workflows/steps.js";

/** The audio object to read. */
export interface PeaksParams {
  storageKey: string;
  contentType: string;
  /** The deadline the container read is held to. */
  deadlineAt: number;
}

/**
 * Run a pk_ instance.
 * @param env - The bindings.
 * @param event - The instance's params.
 * @param step - The step API.
 * @returns What became of the peaks.
 */
export async function runPeaks(
  env: Env,
  event: Readonly<WorkflowEvent<PeaksParams>>,
  step: WorkflowStep,
): Promise<string> {
  const { storageKey, contentType, deadlineAt } = event.payload;
  try {
    return await step.do("peaks", { retries: STEP_RETRIES, timeout: untilDeadline(deadlineAt) }, async () => {
      if ((await env.BUCKET.head(peaksKeyFor(storageKey))) !== null) return "existing";
      const read = await readMediaAtEdge(env, {
        storageKey,
        contentType,
        wantCover: false,
        wantPeaks: true,
        deadlineAt,
      });
      const outcome = await peaksOutcome(env, storageKey, false, read);
      if (outcome === "failed") throw new Error("peaks_read_failed");
      return outcome;
    });
  } catch (err) {
    noteFailure("ingest_peaks_failed", { storageKey, instanceId: event.instanceId }, err);
    return "failed";
  }
}

/** The pk_ Workflow class wrangler binds as `PEAKS_WORKFLOW`. */
export class PeaksWorkflow extends WorkflowEntrypoint<Env, PeaksParams> {
  /**
   * Run one instance.
   * @param event - Its params.
   * @param step - The step API.
   * @returns What became of the peaks.
   */
  async run(event: Readonly<WorkflowEvent<PeaksParams>>, step: WorkflowStep): Promise<string> {
    return runPeaks(this.env, event, step);
  }
}
