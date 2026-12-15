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

import type { Env } from "@ingest/index.js";
import { cloudflareRunEnv } from "@ingest/platform/cloudflare/run-env.js";
import { runPeaks as runShared, type PeaksParams } from "@ingest/workflows/peaks.js";

export type { PeaksParams };

/**
 * Run a pk_ instance on Cloudflare: the shared run over this Worker's
 * outboxes and Workflows.
 * @param env - The bindings.
 * @param event - The instance's params and id.
 * @param step - The step API.
 * @returns What the shared run returns.
 * @throws {Error} What the shared run throws.
 */
export function runPeaks(env: Env, event: Readonly<WorkflowEvent<PeaksParams>>, step: WorkflowStep): Promise<string> {
  return runShared(cloudflareRunEnv(env), event, step);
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
