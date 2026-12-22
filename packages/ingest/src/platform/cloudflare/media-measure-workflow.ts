// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The md_ instance on Cloudflare: the shared run (`workflows/media-measure.ts`)
 * as a Workflow class (inner#2379).
 */

import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep } from "cloudflare:workers";

import type { Env } from "@ingest/index.js";
import { cloudflareRunEnv } from "@ingest/platform/cloudflare/run-env.js";
import { runMediaMeasure as runShared, type MediaMeasureParams } from "@ingest/workflows/media-measure.js";

export type { MediaMeasureParams };

/**
 * Run an md_ instance on Cloudflare: the shared run over this Worker's
 * outboxes and Workflows.
 * @param env - The bindings.
 * @param event - The instance's params and id.
 * @param step - The step API.
 * @returns What the shared run returns.
 * @throws {Error} What the shared run throws.
 */
export function runMediaMeasure(env: Env, event: Readonly<WorkflowEvent<MediaMeasureParams>>, step: WorkflowStep): Promise<string> {
  return runShared(cloudflareRunEnv(env), event, step);
}

/** The md_ Workflow class wrangler binds as `MEDIA_MEASURE_WORKFLOW`. */
export class MediaMeasureWorkflow extends WorkflowEntrypoint<Env, MediaMeasureParams> {
  /**
   * Run one instance.
   * @param event - Its params.
   * @param step - The step API.
   * @returns Whether the media was read.
   * @throws {Error} When the message cannot be written.
   */
  async run(event: Readonly<WorkflowEvent<MediaMeasureParams>>, step: WorkflowStep): Promise<string> {
    return runMediaMeasure(this.env, event, step);
  }
}
