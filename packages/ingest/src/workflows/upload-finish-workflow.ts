// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The up_ instance: finishing a browser upload (inner#2072 design 4.6, F10).
 *
 * Our upload-finish task creates it through `POST /uploads/{uploadId}/complete`
 * and sleeps; the instance assembles, hashes and measures the object, and
 * writes the `upload_finished` message the worker service's pull loop
 * registers. A model run's inline output is finished here too, its messages
 * naming the generation job as their waiter (design 4.7). Everything after that first message (the deferred media read of
 * an avatar or a cover, the waveform of an audio object) is best effort: it
 * never changes the conclusion, so the instance always ends done once the
 * first message is written.
 */

import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep } from "cloudflare:workers";

import type { Env } from "@ingest/index.js";
import type { MessageBody } from "@ingest/workflows/steps.js";
import { cloudflareRunEnv } from "@ingest/platform/cloudflare/run-env.js";
import { runUploadFinish as runShared, type UploadFinishParams } from "@ingest/workflows/upload-finish.js";
// Refusals thrown here are the platform's own NonRetryableError.
import "@ingest/platform/cloudflare/workflow-errors.js";

export type { UploadFinishParams };

/**
 * Run an up_ instance on Cloudflare: the shared run over this Worker's
 * outboxes and Workflows.
 * @param env - The bindings.
 * @param event - The instance's params and id.
 * @param step - The step API.
 * @returns What the shared run returns.
 * @throws {Error} What the shared run throws.
 */
export function runUploadFinish(env: Env, event: Readonly<WorkflowEvent<UploadFinishParams>>, step: WorkflowStep): Promise<MessageBody> {
  return runShared(cloudflareRunEnv(env), event, step);
}

/** The up_ Workflow class wrangler binds as `UPLOAD_FINISH_WORKFLOW`. */
export class UploadFinishWorkflow extends WorkflowEntrypoint<Env, UploadFinishParams> {
  /**
   * Run one instance.
   * @param event - Its params and id.
   * @param step - The step API.
   * @returns The last message body.
   */
  async run(event: Readonly<WorkflowEvent<UploadFinishParams>>, step: WorkflowStep): Promise<MessageBody> {
    return runUploadFinish(this.env, event, step);
  }
}
